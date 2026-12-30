import { randomBytes } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import * as path from 'node:path';

import type {
  AnonymizationRuleConfig,
  AnonymizationTemplateRule,
  AnonymizeCoverageObject,
  AnonymizePreviewObject,
  AnonymizePreviewValue,
  AuditObjectCounts,
  AutomaticMaskingPlan,
  BackupObjectHeld,
  BackupSummary,
  DataOpsAct,
  DataOpsAnonymizationRule,
  DataOpsAutomationObject,
  DataOpsAutomationRefusal,
  DataOpsWriteAccord,
  ForgeTargetAutomation,
  ListedAnonymizationTemplate,
  LocalCopiesFound,
  MaskingDuplicatesWritten,
  MaskingHistoryObject,
  MaskingResumeObject,
  MutedAutomation,
  ReadAs,
  SlicePlan,
} from '@sandforge/shared';
import {
  recordWriteHeaders,
  sanitizeSoqlObjectName,
  guardTierOf,
  BACKUP_MAX_RECORDS_PER_OBJECT,
  MAX_SLICES_PER_SET,
  SLICE_REFUSAL,
  orgDisplayName,
  historyHoldsValues,
} from '@sandforge/shared';
import type {
  HandlerDeps,
  DomainHandler,
  InboundRequest,
  OperationFailureContext,
} from './HandlerTypes.js';
import {
  buildResponse,
  sendNotification,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  sendHandlerError,
  PRODUCTION_GUARD_MISSING,
  GUARD_REFUSAL,
  guardBlockedError,
  guardRefusalCode,
} from './HandlerTypes.js';
import type { Connection, QueryOptions, QueryResult } from 'jsforce';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { articleReads } from '../../core/common/articleReads.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import {
  AUTO_PERSONAL_TEMPLATE,
  automaticObjectsOf,
  defaultAutomaticObjects,
  isAutomaticTemplate,
} from '../../modules/dataops/automaticTemplate.js';
import { IDENTITY_REQUESTS } from '../../core/precheck/orgKindLive.js';
import { readOnce } from '../../core/connection/readOnce.js';
import {
  RequestBoundError,
  RequestTally,
  tallied,
  tallyInForce,
} from '../../core/connection/requestTally.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import { orgSession } from '../../modules/dataops/RecordRemoval.js';
import { AutomaticMaskingPlans, MASKING_RULES_CHANGED } from './automaticMaskingPlans.js';
import { RUN_CANCELLED } from '../../modules/forge/forgeAudit.js';
import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  LIVE_ROWS,
  archivedAmong,
  archivedReadOf,
  archivedRowsOf,
  countArchived,
  liveRowsOf,
  maskedRowsOf,
  rowsById,
  throughArchive,
} from '../../modules/dataops/archivedActivities.js';
import { queryAll } from '../../core/common/soqlQueryHelper.js';
import {
  oneStampOf,
  readOtherColumns,
  readOtherColumnsAtOneStamp,
  wideStatement,
} from '../../core/common/wideRead.js';
import {
  CRUD_FLS_DENIED,
  CrudFlsGuard,
  crudFlsDenials,
  type CrudFlsDenial,
} from '../../core/metadata/CrudFlsGuard.js';
import type { ObjectDescribe } from '../../core/metadata/describeTypes.js';
import { READ_AS_REQUESTS, readAsNoted, readAsReader } from '../../core/metadata/readAs.js';
import { DmlOperationTracker } from '../../core/common/DmlOperationTracker.js';
import {
  validatePayload,
  dataOpsBackupPayloadSchema,
  dataOpsBackupListPayloadSchema,
  dataOpsBackupObjectsPayloadSchema,
  dataOpsBackupExportPayloadSchema,
  dataOpsBackupDeletePayloadSchema,
  dataOpsCopiesPayloadSchema,
  dataOpsRollbackPayloadSchema,
  dataOpsAnonymizePayloadSchema,
  dataOpsAutomationPayloadSchema,
  dataOpsAnonymizeCoveragePayloadSchema,
  dataOpsAnonymizePreviewPayloadSchema,
  anonymizationTemplateSavePayloadSchema,
  anonymizationTemplateDeletePayloadSchema,
} from '../validatePayload.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import type { SforceLimitInfo } from '../../core/common/sforceLimitParser.js';
import { resolveOrgTier, getQueryLimits } from '../../core/common/queryLimits.js';
import { addNotes, countRows, notesOf, notesWords } from '../../modules/dataops/backupNotes.js';
import type { BackupRecord, BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { writeBackupDocument } from '../../modules/dataops/backupDocument.js';
import { UnlistedBackups } from '../../modules/dataops/unlistedBackups.js';
import { journalRootOf, orgNamesOf, readLocalCopies } from '../../modules/dataops/localCopies.js';
import {
  notHereListed,
  recordsGoneOf,
  recordsGoneRefusal,
  slicesGoneOf,
  slicesNotHereListed,
} from '../../modules/dataops/recordsGone.js';
import type { AnonymizationEngine } from '../../modules/dataops/AnonymizationEngine.js';
import type { PeopleOfTheRows, PeopleReads } from '../../modules/dataops/peopleOfTheRows.js';
import {
  NotHeldTally,
  changedSinceRun,
  heldAfterWrite,
  mergedById,
  rowsPutBack,
  rowsToRestore,
  withoutRecords,
  type MergedRows,
  type RowsToRestore,
} from '../../modules/dataops/restoreDiff.js';
import {
  BackFromTheBin,
  PartsBroughtBack,
  parentsAmong,
} from '../../modules/dataops/restoreBin.js';
import {
  inTheOrgFrom,
  tellingRestore,
  type RestoreTelling,
} from '../../modules/dataops/restoreAlong.js';
import { fieldsToBackUp } from '../../modules/dataops/backupFields.js';
import {
  keepRecognizedSince,
  recognizedSinceSentence,
  type RecognizedSince,
} from '../../modules/dataops/recognizedSince.js';
import { fieldsToRestore, rowToRestore } from '../../modules/dataops/restoreFields.js';
import { ValuesNotPutBack } from '../../modules/dataops/putBackWithout.js';
import { runsPutBackOf } from '../../modules/dataops/maskingsAhead.js';
import type { RunsPutBack } from '../../modules/dataops/restoredRuns.js';
import { addKept, RestoreWrites } from '../../modules/dataops/restoreWrites.js';
import { RefusedRows, refusedSideOf } from '../../modules/dataops/slices/refusedRows.js';
import { SliceRows, slicesLost } from '../../modules/dataops/slices/sliceRows.js';
import { restoreOfSet, type RestorePart } from '../../modules/dataops/slices/restoreOfSet.js';
import { leftMaskedByOrder, slicesLeftOut } from '../../modules/dataops/slices/restoreOrder.js';
import {
  maskingAnswerOf,
  refusedBefore,
  restoredInParts,
  saidOfMasking,
} from '../../modules/dataops/slices/restoredInParts.js';
import { templateInUseMessage } from '../../modules/dataops/slices/templateInUse.js';
import {
  maskingListedOf,
  keepMaskedOfSet,
  maskingOfSnapshot,
  type MaskingOfSnapshot,
} from '../../modules/dataops/maskingVerification.js';
import { settleUnreadJobs, withUnreadJobFlag } from '../../modules/sync/settledJobs.js';
import type { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import {
  RESTORE_CALL_UNDERWAY,
  changesSince,
  syncRunOfBackup,
} from '../../modules/sync/syncRunOfBackup.js';
import {
  viewsEncryptedDataOnce,
  maskedEncryptedFields,
} from '../../modules/sync/encryptedFields.js';
import { readRunUser } from '../../modules/sync/runUser.js';
import { encryptedNotKept } from '../../modules/dataops/encryptedMasked.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { StepCancelledError } from '../../modules/automation/StepExecutor.js';
import { isFilledValue } from '../../modules/dataops/personalDataFields.js';
import {
  PERSON_ACCOUNT_FLAG,
  personAccountMasking,
  personAccountRules,
  personFieldsHidden,
  rulesOfRow,
  type MaskableField,
} from '../../modules/dataops/personAccountMasking.js';
import {
  filterOf,
  personRowsOnly,
  rulesOfObject,
  sameObject,
  whereOfObject,
} from '../../modules/dataops/maskedRows.js';
import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { withGivenAnswer, type SafetyTier } from '../../core/precheck/ProductionGuard.js';
import { emptyCounts, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { runOrgIdOf } from '../../modules/audit/auditOrgKeys.js';
import { noteStorageWritten } from '../../modules/forge/storageWritten.js';
import type { WriteRun } from '../../modules/audit/auditTrail.js';
import {
  MAX_CHECKPOINT_REFUSED,
  MaskingCheckpointStore,
  maskingFingerprint,
  refusedCount,
  sentValuesDigest,
  type MaskingRunKept,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { takesOf, type DescribedValues } from '../../modules/dataops/fieldTakes.js';
import { sayValuesAhead, type OnRules } from '../../modules/dataops/methodsThatDo.js';
import { MaskedValues, type DescribedForValues } from '../../modules/dataops/maskedValues.js';
import {
  maskedValuesSentence,
  noteGivenApart,
  refusedAgainSentence,
  resumeSentence,
  stillHoldSentence,
} from '../../modules/dataops/maskedValueWords.js';
import {
  keepWithProgress,
  keptOfBatch,
  noteReadBack,
  takeUpKept,
} from '../../modules/dataops/keptValues.js';
import { noteRefused, withRefusedToStay } from '../../modules/dataops/refusedToStay.js';
import {
  leftByObject,
  maskedWords,
  maskingAuditCounts,
  maskingAuditOutcome,
  maskingResultObjects,
  maskingStatus,
  maskingTotals,
  notInSnapshotOf,
  ranSentence,
  rowsToResume,
  stillToMask,
  type MaskingTally,
} from '../../modules/dataops/maskingTally.js';
import {
  HeldBySnapshot,
  leftNotKeptSentence,
  leftSaidWith,
  snapshotSentence,
} from '../../modules/dataops/heldBySnapshot.js';
import { filledSince, filledSinceSentence } from '../../modules/dataops/filledSince.js';
import {
  COUNT_FAILED,
  countGaveUp,
  orgReasonCode,
  tooHeavyToRead,
} from '../../modules/dataops/countRefusal.js';
import { holdsNothingToMask, type LeftBeforeReads } from '../../modules/dataops/leftBefore.js';
import { LateRecords } from '../../modules/dataops/lateRecords.js';
import {
  MaskedContactPoints,
  contactPointsSentence,
  FictionalNumbers,
  rulesOfRefusals,
  type UpdateAnswer,
} from '../../modules/dataops/maskedContactPoints.js';
import { clockUnless, MaskedTexts } from '../../modules/dataops/maskedTexts.js';
import {
  CreatedMeanwhile,
  createdMeanwhileSentence,
} from '../../modules/dataops/createdMeanwhile.js';
import { createdByRunUserSentence } from '../../modules/dataops/createdByRunUser.js';
import {
  idPage,
  maskingPage,
  pageEnd,
  RECORD_ID,
  rowsOfTheRun,
  type IdPage,
} from '../../modules/dataops/maskingPages.js';
import {
  damageOfLeft,
  SNAPSHOT_DAMAGED,
  type SnapshotRows,
} from '../../modules/dataops/snapshotRows.js';
import {
  copyOf,
  MaskingJournals,
  type MaskingStanding,
  type MaskingWriteAhead,
} from '../../modules/dataops/maskingWriteAhead.js';
import {
  askedOfMasking,
  maskingLineOf,
  type AskedOfMasking,
} from '../../modules/dataops/maskingLine.js';
import {
  MaskingsWaiting,
  othersAtEndSentence,
  waitingWays,
} from '../../modules/dataops/maskingsWaiting.js';
import { snapshotsOfRuns } from '../../modules/dataops/maskingRebuilt.js';
import * as resumes from '../../modules/dataops/maskingResume.js';
import { keptNoValuesDetail, valuesKeptIn } from '../../modules/dataops/valuesKept.js';
import { giveUpMasking } from './giveUpMasking.js';
import {
  NOTHING_TO_RESUME,
  offerResume,
  type ResumeOffer,
  type ResumeRefused,
} from '../../modules/dataops/resumeOffer.js';
import { maskingNotCovered, writtenByResume, type MaskingNotCovered } from './maskingGaps.js';
import { answerPiiScan } from './piiScan.js';
import {
  MASKING_UNDER_WAY,
  MaskingNoted,
  maskingUnderWay,
  maskingsElsewhere,
} from '../../modules/dataops/maskingElsewhere.js';
import {
  dataChangeOrgOfRegistry,
  keepDataChange,
  MaskingKept,
} from '../../modules/dataops/dataChangesKept.js';
import { RestoreKept } from '../../modules/dataops/restoreKept.js';
import { maskingRunDetails } from '../../modules/recovery/recoveryRuns.js';
import {
  erasedListedOf,
  erasedSinceKept,
  erasuresOf,
  restoreErasureRefusal,
} from '../../modules/dataops/restoreErasure.js';
import { erasedAccepted } from '../../modules/checkpoint/sinceAccepted.js';
import type {
  MaskingCheckpoint,
  MaskingProgress,
  UnconfirmedRow,
} from '../../modules/dataops/MaskingCheckpointStore.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { conditionHeaders, type WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import type { EndCount, LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { ABORTED_BEFORE_START } from '../../modules/audit/auditTrail.js';
import { answerBackupExport } from './backupExportAnswer.js';
import { listLive } from './liveRun.js';
import type { LiveRun } from './liveRun.js';
import { payloadText, WritingOrgs } from './writingOrgs.js';
import { backupMaxAgeDays } from '../../modules/dataops/backupRetention.js';
import {
  alsoRefusedPayload,
  dataOpsAutomationOrgOf,
  dataOpsStop,
  dataOpsVoiceOf,
  holdDataOpsMute,
  readDataOpsAct,
  type DataOpsActRead,
  type DataOpsVoice,
} from '../../modules/dataops/dataOpsAutomation.js';
import {
  DUPLICATES_SETTLE_MS,
  addDuplicates,
  duplicateRulesOn,
  duplicatesLeft,
  maskingDuplicatesSentence,
  watchDuplicates,
  type DuplicatesWatch,
} from '../../modules/dataops/maskingDuplicates.js';
import {
  muteLeaseRequests,
  muteLines,
  type HeldMute,
  type MuteLeaseOptions,
} from '../../modules/forge/AutomationMuteLease.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
import {
  PIPELINE_MASKING_REFUSAL,
  pipelineMaskingAsked,
  pipelineMaskingRefusal,
  pipelineMaskingTierRefusal,
  type MaskingAsked,
  type MaskingResult,
  type PipelineMaskingOutcome,
  type PipelineMaskingPreview,
  type PipelineMaskingRequest,
} from './anonymizePipeline.js';
import { SENT_TWICE_MESSAGE, SentTwiceError } from './sentTwice.js';
import {
  BackupSetStore,
  backupSetSummaryOf,
  lateRowsOf,
  maskedWhole,
  nextSliceIndex,
  notePutBack,
  setReached,
  setRows,
  sliceDone,
  sliceSetOpenOf,
  sliceSetResultOf,
  sliceSnapshotId,
  slicesOf,
  type BackupSet,
  type BackupSetObject,
  type BackupSlice,
} from '../../modules/dataops/slices/backupSet.js';
import {
  countedPast,
  heldOpen,
  lateToCount,
  shortOfSet,
} from '../../modules/dataops/slices/setReach.js';
import {
  countLateRows,
  LATE_IDS_A_PAGE,
  lateBoundsOf,
  tookLateRows,
  type LateRowsReads,
} from '../../modules/dataops/slices/lateRows.js';
import {
  addToSlice,
  countsAtFirst,
  countsNow,
  type SliceCounts,
} from '../../modules/dataops/slices/sliceCounts.js';
import { slicesReachedWords } from '../../modules/dataops/slices/slicesReached.js';
import { sliceStatement, type SliceBounds } from '../../modules/dataops/slices/sliceStatement.js';
import {
  aboutFirstSlice,
  boundTooLowMessage,
  lastCheckLeft,
  MASKING_API_STOP_PERCENT,
  pastBound,
  RequestRoom,
  RULES_READS,
  sliceBudgetStop,
  type SliceStop,
} from '../../modules/dataops/slices/requestRoom.js';
import {
  AUTOMATION_READ_ABOUT,
  diskNeeded,
  END_OF_OBJECT_REQUESTS,
  firstSliceRequests,
  LAST_CHECK_REQUESTS,
  planSlices,
  sliceRequests,
  slicesFor,
  withReadsBefore,
  type SliceAhead,
  type SlicesPlanned,
} from '../../modules/dataops/slices/slicePlan.js';
import { aheadOf, keepRetries, toLastCheck } from '../../modules/dataops/slices/retries.js';
import {
  slicesHeld,
  verificationRequests,
  type ObjectToVerify,
} from '../../modules/dataops/verificationRequests.js';
import { runKeyCheck, type RunKeyStore } from '../../modules/dataops/slices/runKeyStore.js';
import { SLICE_HALVINGS, SliceWords } from '../../modules/dataops/slices/sliceWords.js';
import {
  HISTORY_NOT_DELETABLE,
  HistoryPurge,
  historyNotDeletableMessage,
  historyOrgOf,
  historyRunSentence,
  notDeletable,
  readMaskingHistory,
  type HistoryOfObject,
  type HistoryTarget,
} from '../../modules/dataops/maskingHistory.js';

/**
 * Convert a jsforce DescribeSObjectResult to the ObjectDescribe shape
 * expected by CrudFlsGuard.
 */
function describeToObjectDescribe(desc: Record<string, unknown>): ObjectDescribe {
  const fields = desc.fields as Array<Record<string, unknown>>;
  return {
    name: desc.name as string,
    label: desc.label as string,
    labelPlural: (desc.labelPlural as string) ?? '',
    keyPrefix: (desc.keyPrefix as string | null) ?? null,
    custom: (desc.custom as boolean) ?? false,
    createable: desc.createable as boolean,
    updateable: desc.updateable as boolean,
    deletable: desc.deletable as boolean,
    queryable: desc.queryable as boolean,
    fields: fields.map((f) => ({
      name: f.name as string,
      label: f.label as string,
      type: f.type as string,
      length: (f.length as number) ?? 0,
      nillable: (f.nillable as boolean) ?? false,
      createable: f.createable as boolean,
      updateable: f.updateable as boolean,
      externalId: (f.externalId as boolean) ?? false,
      referenceTo: (f.referenceTo as string[]) ?? [],
      relationshipName: (f.relationshipName as string | null) ?? null,
      picklistValues:
        (f.picklistValues as Array<{
          value: string;
          label: string;
          active: boolean;
          defaultValue: boolean;
        }>) ?? [],
      defaultValue: f.defaultValue ?? null,
      calculated: (f.calculated as boolean) ?? false,
      autoNumber: (f.autoNumber as boolean) ?? false,
      unique: (f.unique as boolean) ?? false,
      permissionable: (f.permissionable as boolean) ?? true,
    })),
    recordTypeInfos:
      (desc.recordTypeInfos as Array<{
        recordTypeId: string;
        name: string;
        developerName: string;
        active: boolean;
        defaultRecordTypeMapping: boolean;
      }>) ?? [],
    childRelationships:
      (desc.childRelationships as Array<{
        childSObject: string;
        field: string;
        relationshipName: string | null;
        cascadeDelete: boolean;
      }>) ?? [],
  };
}

/** Message types handled by DataOpsHandler. */
const DATAOPS_TYPES = new Set([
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
]);

/** How long the read of what the org runs may take before an act: Seed's and Forge's bound. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** How many rejected rows are echoed back: an org repeats a handful of reasons. */
const DML_ERROR_SAMPLE_LIMIT = 10;

/** A Salesforce org id, in its 15- or 18-character form. */
const ORG_ID_PATTERN = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/**
 * Whether two org ids name the same org: their first 15 characters, case
 * included. `Organization.Id` answers with 18, and the last three only
 * encode the case of the first fifteen.
 */
function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/** The code of a restore refused because the org is no longer the one the backup was taken from. */
const ORG_REPLACED_SINCE_BACKUP = 'ORG_REPLACED_SINCE_BACKUP';

/** Why a snapshot a cancel stopped was not taken. */
const BACKUP_CANCELLED =
  'Backup was cancelled before it finished. Nothing was saved — run it again to take a complete snapshot.';

/**
 * What a snapshot throws where it stops at a cancel, told apart from the
 * errors it can fail on while one is pending.
 */
class BackupCancelledError extends Error {
  constructor() {
    super(BACKUP_CANCELLED);
    this.name = 'BackupCancelledError';
  }
}

/**
 * What a snapshot throws where it could not write a page to disk. The file
 * may hold part of that page, so nothing of the snapshot is kept: a restore
 * must not read it as what the org held.
 */
class BackupWriteError extends Error {
  constructor(cause: unknown) {
    super(`The backup could not be written to disk: ${extractErrorMessage(cause)}`);
    this.name = 'BackupWriteError';
  }
}

/**
 * What a snapshot that must hold every row of its objects throws where it
 * would hold fewer: an object past the cap of rows, or a read the org stopped
 * answering before it said it was done. Nothing of the snapshot is kept. A
 * checkpoint holding part of an object would have its rewind delete the
 * rest, as records created since.
 */
class BackupNotWholeError extends Error {
  /**
   * @param retryable - Whether reading again may hold every row: not for an
   *   object past the cap, which holds as many rows the next time.
   */
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'BackupNotWholeError';
  }
}

/**
 * The column every group of a checkpoint's wide read carries, which every
 * write to a record moves: a row whose groups disagree on it was written
 * between two of them, and is read again.
 */
const CHECKPOINT_STAMP = 'SystemModstamp';

/** Rows of each object a backup reads when `sandforge.backup.maxRecordsPerObject` says nothing. */
const BACKUP_CAP_DEFAULT = 50_000;

/** The fewest rows of an object the setting may set a backup to read: what its manifest allows. */
export const BACKUP_CAP_MIN = 100;

/** The most rows of an object the setting may set a backup to read: what its manifest allows. */
export const BACKUP_CAP_MAX = BACKUP_MAX_RECORDS_PER_OBJECT;

/**
 * The most rows of one object a backup reads, from what
 * `sandforge.backup.maxRecordsPerObject` — or a command line's
 * `--max-records` — asks: held within the bounds its manifest gives it, which
 * the Settings editor enforces and a hand-edited settings file does not.
 */
export function backupCapOf(asked: unknown): number {
  if (typeof asked !== 'number' || !Number.isFinite(asked)) return BACKUP_CAP_DEFAULT;
  return Math.min(BACKUP_CAP_MAX, Math.max(BACKUP_CAP_MIN, Math.floor(asked)));
}

/** Rows a restore reads of a backup, and upserts, at a time: the most one REST collection takes. */
const RESTORE_BATCH_SIZE = 200;

/**
 * How long the newest file of a backup with no metadata must have gone
 * unwritten before its files are removed (`BackupRecordStore.sweep`). A
 * backup under way in another window writes a page every few seconds, and
 * the metadata it saves when it ends reaches this window through the state
 * the windows share, after its files: a day leaves both far behind, and a
 * crashed backup's pages go the next day.
 */
const ORPHAN_BACKUP_AGE_MS = 24 * 60 * 60_000;

/** One day, in milliseconds. */
const DAY_MS = 24 * 60 * 60_000;

/**
 * When the retention first ran on this machine. A backup taken before is kept
 * until the user deletes it: it is the safety net of a masking run or an
 * erasure they made before the retention existed, and deleting it on the
 * first start after an upgrade would take it away without their asking.
 * Not under `backup:`, whose keys are backups' metadata.
 */
const BACKUP_RETENTION_SINCE_KEY = 'backupRetention:since';

/** The code a deletion refused while a backup or a restore of the org runs carries. */
const BACKUP_BUSY = 'BACKUP_BUSY';

/**
 * One object of a snapshot as it is read: the rows written so far, why it
 * stopped short, and, for a slice's, the last row it wrote, which the next
 * slice starts past.
 */
type BackupObjectRead = BackupObjectHeld & {
  truncated: boolean;
  lastId?: string;
  /** Of a slice's, the rows it read, those it left out as held by a slice before among them. */
  readCount?: number;
};

/**
 * Where a snapshot's records go, a page at a time, as the org answers them:
 * the backup files, or, in a host that gave the handler none, the config store.
 */
interface BackupWriter {
  /** When the snapshot began to be read. */
  readonly readFrom?: string;
  /** Start an object: its file is there, empty, from now on. */
  begin(objectApiName: string): Promise<void>;
  /** Add a page of an object's records. */
  append(objectApiName: string, records: readonly BackupRecord[]): Promise<void>;
  /** Once the snapshot's metadata is written: keep what is still held only in memory. */
  keep(): void;
  /** Remove every object begun: the snapshot is not kept. */
  discard(): Promise<void>;
}

/**
 * The three words Seed, Sync and Clone already use for a write that did not
 * fully land. Reused here rather than invented: a restore or a masking run
 * that only partly succeeded is the same event those modules name `partial`.
 */
function dmlStatus(succeeded: number, failed: number): 'success' | 'partial' | 'failure' {
  if (failed === 0) return 'success';
  if (succeeded === 0) return 'failure';
  return 'partial';
}

/**
 * The tier Production Guard takes the org of a restore or a masking run for:
 * the tier of its type, but a Developer Edition org, which says `IsSandbox`
 * false and was registered as a production org by earlier builds, taken for
 * the development org it is — as every guard takes it (`guardTierOf`). Read
 * from its type alone, DataOps asked before every
 * write to such an org as before one to production, and a command line, with
 * nobody to ask, could tell it from production by nothing. An org whose
 * edition is not known stays production.
 */
function writeTier(
  org: { orgType?: string; metadata?: { edition?: unknown } } | undefined,
): SafetyTier {
  return guardTierOf(org);
}

/** Append a bounded sample of what the org said about a rejected row, and which it is. */
function collectDmlError(
  sink: Array<{ objectApiName: string; message: string; id?: string }>,
  objectApiName: string,
  errors: readonly unknown[] | undefined,
  id?: unknown,
): void {
  if (sink.length >= DML_ERROR_SAMPLE_LIMIT) return;
  const message = formatSaveError(errors?.[0] ?? 'Unknown DML error');
  sink.push({ objectApiName, message, ...(typeof id === 'string' ? { id } : {}) });
}

/**
 * Objects a masking run addresses: the ones the request names, otherwise
 * the ones the template's rules address — and Account, in an org with person
 * accounts, when the template masks on a contact what a person account holds
 * as its own (`personAccountRules`). Planned from the rules alone, a run of
 * the CCPA template, whose rules name Contact and Lead, masked every contact
 * of such an org and left each person account's name, email, phone, address
 * and birthdate in clear. Empty for an unknown template — such a request
 * stops at the template lookup, before any write.
 *
 * An object is the same whatever its case, as Salesforce takes it, and goes
 * under the name the template's rules give it: asked for `contact`, a run of
 * rules naming `Contact` counted nothing, said there was nothing to mask and
 * exited 0 on an org full of contacts.
 *
 * @param personAccounts - Whether the org has person accounts
 *   (`orgHasPersonAccounts`); read only for a request that names no object.
 */
function plannedAnonymizeObjects(
  payload: { objects?: string[] },
  template: ListedAnonymizationTemplate | undefined,
  personAccounts = false,
): string[] {
  const named = (template?.rules ?? [])
    .map((r) => r.fieldPattern.split('.')[0])
    .filter((v, i, a) => a.findIndex((w) => sameObject(w, v)) === i);
  if (payload.objects) {
    return payload.objects.map(
      (o) => named.find((n) => sameObject(n, o)) ?? (sameObject(o, ACCOUNT) ? ACCOUNT : o),
    );
  }
  if (!template) return [];
  const objects = [...named];
  if (personAccounts && personRowsOnly(payload, template, ACCOUNT)) objects.push(ACCOUNT);
  return objects;
}

/**
 * Whether an org has person accounts: its Account has `IsPersonAccount`. A
 * describe the org refuses is taken for none, as before this was asked, and
 * logged.
 */
async function orgHasPersonAccounts(
  conn: { describe: (objectApiName: string) => Promise<{ fields: MaskableField[] }> },
  log: (line: string) => void,
): Promise<boolean> {
  try {
    return (await conn.describe(ACCOUNT)).fields.some((f) => f.name === PERSON_ACCOUNT_FLAG);
  } catch (err: unknown) {
    log(
      `[WARN] dataops: whether the org has person accounts was not read: ${extractErrorMessage(err)}`,
    );
    return false;
  }
}

/**
 * The rules a template derives for the person accounts of one object: its
 * Contact rules on the fields of Account a person account holds them in
 * (`personAccountRules`); none for any other object. They mask only where the
 * org has person accounts, on those only.
 */
function personRulesOfObject(
  template: ListedAnonymizationTemplate,
  objectName: string,
): AnonymizationTemplateRule[] {
  return objectName.toLowerCase() === ACCOUNT.toLowerCase()
    ? personAccountRules(template.rules)
    : [];
}

/** What a masking run asks of the org for what it masks: the fields of an object's describe. */
interface MaskingDescribes {
  describe(objectApiName: string): Promise<{
    keyPrefix?: string | null;
    fields: Array<MaskableField & DescribedValues & DescribedForValues>;
  }>;
}

/**
 * A connection's describes, each object asked once however often it is read.
 * A masking run read an object's describe for its coverage, twice to check the
 * user's access, for its snapshot and again when it reached the object: five
 * requests for one answer, and a sixth of Account to plan its person accounts.
 * And what a run checked is then what it masks: a field hidden while it waits
 * on Production Guard's question is still read by name, which the org refuses
 * aloud, where a later describe left it out of the run without a word.
 */
function describedOnce(conn: Pick<Connection, 'describe'>): {
  describe: (objectApiName: string) => ReturnType<Connection['describe']>;
} {
  const asked = new Map<string, ReturnType<Connection['describe']>>();
  return {
    describe: (objectApiName) => {
      const answer = asked.get(objectApiName) ?? conn.describe(objectApiName);
      asked.set(objectApiName, answer);
      // One that failed is asked again by the next that needs it.
      Promise.resolve(answer).catch(() => asked.delete(objectApiName));
      return answer;
    },
  };
}

/**
 * What of a masking run the user SandForge connects as may not write: per
 * object, its edit access to the object and to each field its rules name, read
 * from the describe the run reads (`CrudFlsGuard`). A run is refused for any
 * before anything is asked or written, and its preview says so first: a field
 * shown read-only passed Preview, the dry run and an environment's plan, and
 * Apply was then refused for it.
 *
 * @param objects - The objects that hold rows, each with the rules the run
 *   applies to it, those derived for its person accounts included.
 */
async function maskingWritesDenied(
  conn: { describe: (objectApiName: string) => Promise<Record<string, unknown>> },
  objects: ReadonlyArray<{ objectApiName: string; rules: readonly AnonymizationTemplateRule[] }>,
): Promise<CrudFlsDenial[]> {
  const guard = new CrudFlsGuard(async (objectApiName: string) =>
    describeToObjectDescribe(await conn.describe(objectApiName)),
  );
  return guard.deniedOf(
    objects.map(({ objectApiName, rules }) => ({
      objectApiName,
      operation: 'update' as const,
      // A field of a person account the org lacks is not asked about, as any
      // field it lacks.
      fieldNames: rules
        .map((r) => (r.fieldPattern.includes('.') ? r.fieldPattern.split('.')[1] : r.fieldPattern))
        .filter((f) => f !== '*'),
    })),
  );
}

/** An object a masking run writes, as its field history is read for it. */
interface HistoryWork {
  objectName: string;
  /** The filter its rows are held to, when they are. */
  where?: string;
  objectRules: readonly AnonymizationTemplateRule[];
  personRules: readonly AnonymizationTemplateRule[];
}

/** What the page and the command line are told of an object's history: no statement's parts. */
function saidOfHistory(of: HistoryOfObject): MaskingHistoryObject {
  return {
    objectApiName: of.objectApiName,
    historyObject: of.historyObject,
    trackedFields: [...of.trackedFields],
    ...(of.withoutValue ? { withoutValue: [...of.withoutValue] } : {}),
    ...(of.rows !== undefined ? { rows: of.rows } : {}),
    ...(of.atLeast ? { atLeast: true as const } : {}),
    deletable: of.deletable,
    ...(of.unread !== undefined ? { unread: of.unread } : {}),
  };
}

/** Whether a template has anything to mask on an object: a rule of its own, or one for person accounts. */
function masksObject(template: ListedAnonymizationTemplate, objectName: string): boolean {
  return (
    rulesOfObject(template, objectName).length > 0 ||
    personRulesOfObject(template, objectName).length > 0
  );
}

/** A backup kept on this machine, as its metadata records it. */
interface KeptBackup {
  operationId: string;
  timestamp: string;
  /** Per object, the rows it holds, and whether, and why, it stopped with the object holding more. */
  objects: BackupObjectHeld[];
}

/** A backup's metadata, as `takeBackup` writes it into the config store, older ones included. */
/** A backup the retention removed (`DataOpsHandler.setExpiryListener`). */
export interface BackupExpired {
  operationId: string;
  /** The retention it reached, in days. */
  days: number;
  takenAt?: string;
  /** Set for the backup of a Sync run: the run whose removal no longer puts its values back. */
  syncRunId?: string;
}

interface BackupMeta {
  operationId?: string;
  orgId?: string;
  /** Absent from backups taken before it was recorded. */
  organizationId?: string;
  objects?: BackupObjectHeld[];
  /** True when any object stopped with the object holding more, or was never read. */
  partial?: boolean;
  /** `failed` when the read failed part-way and the backup keeps the rows read before; absent otherwise. */
  status?: 'failed';
  /** The cap of rows per object the backup read with; absent from backups taken before it. */
  cap?: number;
  /** When its read began; `timestamp`, once it ended. Absent from backups taken before it was kept. */
  readFrom?: string;
  timestamp?: string;
  totalRecords?: number;
  /**
   * Set on the backup a Sync run keeps of what it writes over
   * (`syncOverwrites`), with the run it is of: the values its removal gives
   * back. `checkpoint` on the snapshot a checkpoint holds, in the
   * checkpoint's own folder, which lives as long as the checkpoint does:
   * neither the count of backups per org nor their age removes it. `slice`
   * on a slice of a set (`setId`), which goes with its set alone, whatever
   * the count of backups. Absent from a DataOps backup.
   */
  origin?: 'sync' | 'checkpoint' | 'slice';
  runId?: string;
  /** Of a slice, its set. */
  setId?: string;
  /** Of a slice, its number in the set and its bounds. */
  slice?: { index: number; afterId?: string; lastId?: string; size: number };
  /**
   * Of the snapshot a masking run takes before its first write: the run, its
   * template and each field it masks with the method, what a verification
   * of the masking compares and attests. Never a salt.
   */
  masking?: MaskingOfSnapshot;
  /** Whether the user it read the org as held View All Data (`readAs.ts`). */
  readAs?: ReadAs;
}

/**
 * One object of a backup as its answer, its metadata and the listing all say
 * it: whether it holds fewer rows than the object had, always said — `false`
 * for an object read whole — and why, only when it does.
 *
 * Read with a tool that names every key it is asked for, the answer of a
 * backup of a large sandbox said `truncated: null` and `stoppedAt: null` for
 * an object read whole: the answer left `truncated` out where the metadata
 * said `false`, and a backup kept before the flag was recorded lists none.
 */
function heldOf(o: BackupObjectHeld): BackupObjectHeld & { truncated: boolean } {
  return {
    objectApiName: o.objectApiName,
    recordCount: o.recordCount,
    truncated: o.truncated === true,
    ...(o.orgCount !== undefined ? { orgCount: o.orgCount } : {}),
    ...(o.stoppedAt ? { stoppedAt: o.stoppedAt } : {}),
    ...notesOf(o),
    ...(o.where ? { where: o.where } : {}),
  };
}

/**
 * Per object, what a backup holds short of what the org held, as a restore's
 * result says it: `Contact 5000 of 12345 (stopped at the cap)`. Empty for a
 * backup that holds every row of every object.
 *
 * @param objects - The backup's objects, as its metadata records them.
 * @param read - Per object, the rows a restore read of it; fewer than the
 *   metadata records is said too, whatever the reason.
 */
function backupShortfall(
  objects: readonly BackupObjectHeld[],
  read?: ReadonlyMap<string, number>,
): string {
  return objects
    .flatMap((o) => {
      const rows = read?.get(o.objectApiName);
      if (rows !== undefined && rows < o.recordCount) {
        return [`${o.objectApiName} ${rows} of the ${o.recordCount} it listed (not found on disk)`];
      }
      if (!o.truncated) return [];
      if (o.stoppedAt === 'not_reached') {
        return [`${o.objectApiName} none (the backup stopped before it)`];
      }
      const held = o.orgCount !== undefined ? ` of ${o.orgCount}` : '';
      const why =
        o.stoppedAt === 'cap'
          ? ' (stopped at the cap)'
          : o.stoppedAt === 'failure'
            ? ' (the read failed)'
            : '';
      return [`${o.objectApiName} ${o.recordCount}${held}${why}`];
    })
    .join(', ');
}

/** Rows a masking run writes back per update call: the most one REST collection takes. */
const MASKING_BATCH_SIZE = 200;

/** One object of a masking run: its rules, its counts, and how far the run got through it. */
interface MaskingWork {
  objectName: string;
  /** The rows of the object the run holds to (`whereOfObject`); every row when absent. */
  where?: string;
  objectRules: AnonymizationTemplateRule[];
  /** The rules the template derives for the object's person accounts (`personRulesOfObject`). */
  personRules: AnonymizationTemplateRule[];
  tally: MaskingTally;
  /** What a checkpoint keeps of the object, should the run stop short. */
  progress: MaskingProgress;
}

/**
 * Where a masking run says why it stopped and how it ended: on the channels
 * the DataOps page listens on, for a run of the page; to the step, for a
 * pipeline's, which no page waits on.
 */
interface MaskingReplies {
  /** The request the run stands for, which its failure context and its snapshot name. */
  origin: string;
  /** Told why the run was refused, stopped or failed: the page's `dataops:error`. */
  refused(err: unknown, options: { code?: string; extraPayload?: Record<string, unknown> }): void;
  /** Given the run's result once it ended: the page's `dataops:anonymize:response`. */
  ended(result: MaskingResult): void;
  /** The pipeline a pipeline's run is a step of, which Live Operations names. */
  pipeline?: { name: string };
  /**
   * What the run carries of its question — the page's confirmation, the
   * command line's flags, a pipeline step's settings: the run reads what the
   * org runs as it updates the records it counted, and is refused on what it
   * was not accepted for. A pipeline's step read none of it, and masked over
   * the org's update flows, their emails among them, with nobody asked.
   */
  accord: DataOpsWriteAccord;
  /** Whose words its refusals are said in: a pipeline's step names its settings. */
  voice?: DataOpsVoice;
  /** Told what its mute assigned and took back, once it gave its lease back. */
  muted?: (outcome: MutedAutomation) => void;
}

/** An object of a masking run with its rules, as far as what covers it is asked. */
interface CountedWork extends Pick<MaskingWork, 'objectName' | 'objectRules' | 'personRules'> {
  tally: Pick<MaskingTally, 'objectApiName' | 'total'>;
}

/** What a masking run said when it was refused, stopped or failed (`MaskingReplies.refused`). */
interface MaskingStop {
  err: unknown;
  code?: string;
  extraPayload?: Record<string, unknown>;
}

/** The code of a request naming a template neither shipped nor saved. */
const TEMPLATE_NOT_FOUND = 'TEMPLATE_NOT_FOUND';

/** Why a request naming a template neither shipped nor saved is refused. */
function templateNotFound(templateId: string): Error {
  return new Error(`Template "${templateId}" not found.`);
}

export { COUNT_FAILED };

/**
 * The code of a run that failed before it wrote: the guard's refusal, or a
 * count the org would not give; or before it wrote an object, its snapshot
 * damaged.
 */
function stopCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return code === COUNT_FAILED || code === SNAPSHOT_DAMAGED ? code : guardRefusalCode(err);
}

/**
 * The code a masking run is stopped with, before its first write, when the
 * snapshot it asked for was not taken, or holds only part of its rows.
 */
export const SNAPSHOT_NOT_TAKEN = 'SNAPSHOT_NOT_TAKEN';

/** Rows of each object a preview reads: the first ones a masking run masks. */
const PREVIEW_ROWS = 5;

/**
 * A value read from the org as a preview hands it to the page: text, a number
 * or a flag as it is, nothing as null, anything else — a compound address —
 * as its JSON.
 */
function previewValue(value: unknown): AnonymizePreviewValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Per object, the select list a snapshot reads: each field named once checked
 * to be one, so nothing but field names reaches the statement.
 *
 * @throws When a name is not a field's, or an object names no field.
 */
function selectsOf(fields: ReadonlyMap<string, readonly string[]>): Map<string, string> {
  const selects = new Map<string, string>();
  for (const [objectApiName, names] of fields) {
    if (names.length === 0) {
      throw new Error(`No field of ${objectApiName} was named for the snapshot to read.`);
    }
    selects.set(objectApiName, names.map((name) => assertSoqlIdentifier(name)).join(', '));
  }
  return selects;
}

/** Why a snapshot holding every row or none fails on an object past the cap. */
function pastTheCap(
  objectApiName: string,
  orgCount: number | undefined,
  cap: number,
): BackupNotWholeError {
  const held = orgCount === undefined ? 'more records' : `${orgCount} records`;
  return new BackupNotWholeError(
    `${objectApiName} holds ${held}, past the ${cap} a snapshot reads of one object: no ` +
      'snapshot was kept, as one holding part of the object would be taken for all of it.',
    false,
  );
}

/** Why a snapshot holding every row or none fails on a read the org stopped answering. */
function endedBeforeDone(objectApiName: string, rows: number): string {
  return (
    `The org stopped answering the read of ${objectApiName} after ${rows} record(s), before it ` +
    'said the read was done: no snapshot was kept.'
  );
}

/**
 * Every row `soql` selects, page after page, through the recycle bin when
 * `scanAll` says so.
 *
 * @throws {BackupNotWholeError} When the org stops before it says the read
 *   is done: some rows would be missing.
 */
async function everyRow(
  conn: Connection,
  soql: string,
  scanAll: boolean,
  objectApiName: string,
): Promise<BackupRecord[]> {
  const options: QueryOptions = {
    headers: {},
    maxFetch: 10_000,
    autoFetch: false,
    scanAll,
    responseTarget: 'QueryResult',
  };
  let page: QueryResult<BackupRecord> = await conn.query<BackupRecord>(soql, options);
  const rows = [...page.records];
  while (!page.done) {
    if (!page.nextRecordsUrl) {
      throw new BackupNotWholeError(endedBeforeDone(objectApiName, rows.length), true);
    }
    page = await conn.queryMore<BackupRecord>(page.nextRecordsUrl, options);
    rows.push(...page.records);
  }
  return rows;
}

/** Whether the org refused an update of a row because the row was deleted since it was read. */
function deletedSinceSnapshot(
  errors: ReadonlyArray<{ statusCode?: string; errorCode?: string }> | undefined,
): boolean {
  const first = errors?.[0];
  return first?.statusCode === 'ENTITY_IS_DELETED' || first?.errorCode === 'ENTITY_IS_DELETED';
}

/** Where the next slice of an object starts: past the last row of its last slice taken. */
function sliceCursorOf(entry: BackupSetObject): string | undefined {
  return entry.slices
    .filter((s) => !s.late && s.state !== 'pending' && s.lastId !== undefined)
    .at(-1)?.lastId;
}

/**
 * Rows of an object its set's slices left: the rest of the slice a run
 * stopped in, the rows the org refused, and the rows created late in a
 * range masked. The rows past its last slice are counted apart.
 */
function rowsLeftInSlices(entry: BackupSetObject): number {
  return entry.slices.reduce((sum, s) => {
    const inFile =
      s.state === 'masking'
        ? Math.max(
            0,
            s.rows - s.masked - s.nothingToMask - s.refused - s.deletedSince - (s.unanswered ?? 0),
          )
        : 0;
    return sum + inFile + s.refused + (s.lateLeft ?? 0);
  }, 0);
}

/** What a restore read of one part. */
interface PartRead {
  /** The first row it holds, whose keys are the fields its backup read; none for an empty part. */
  first: BackupRecord | undefined;
  /** The rows it writes back, a batch at a time, read again from the first on each pass. */
  batches: AsyncIterable<BackupRecord[]>;
  /** Of a Sync run's backup, its rows merged by record. */
  merged: MergedRows | undefined;
}

/** A snapshot taken, as its metadata records it. */
export interface BackupTaken {
  operationId: string;
  /**
   * Each object read, with the rows taken, the rows the org held, and
   * whether, and why, the read stopped short.
   */
  objects: BackupObjectRead[];
  totalRecords: number;
  /** Whether any object stopped at the cap: the snapshot is only part of the org's data. */
  partial: boolean;
  timestamp: string;
  /** Whether the user it read the org as held View All Data, when it was asked. */
  readAs?: ReadAs;
}

/**
 * What a snapshot of a slice of a set is taken with: its set and number, the
 * rows it holds — its bounds by Id, its size, those a slice before holds —
 * and who is told of each request it sends.
 */
interface SliceSnapshotAsk {
  setId: string;
  index: number;
  bounds: SliceBounds;
  size: number;
  skip?: (row: BackupRecord) => boolean;
  onRequest: () => void;
}

/** What a slice's snapshot came to: the rows it holds and the last of them, or why it was not taken. */
type SliceTaken =
  | {
      rows: number;
      read: number;
      lastId?: string;
      sizeUsed: number;
      readSince?: string;
      notes?: Partial<BackupObjectHeld>;
    }
  | { failed: unknown; code: string; cancelled?: boolean };

/**
 * The fewest rows a slice is halved to when the org will not read it whole
 * in time: the fewest a snapshot may be set to hold.
 */
const SLICE_SIZE_FLOOR = 100;

/** A snapshot not taken: why, whether trying again may help, and what it was on. */
interface BackupNotTaken {
  error: unknown;
  retryable: boolean;
  context: OperationFailureContext;
  /** Whether a cancel stopped it, rather than a failure. */
  cancelled?: boolean;
}

/**
 * Domain handler for DataOps-related webview-to-extension messages.
 *
 * Manages backup, rollback, anonymization, anonymization templates,
 * data-quality scans and PII scanning operations.
 */
export class DataOpsHandler implements DomainHandler {
  /**
   * Set of orgId values currently involved in a rollback or backup operation.
   * Prevents concurrent operations from interleaving on the same org.
   */
  private readonly activeOrgOperations = new Set<string>();

  /**
   * The orgs a restore or a masking run writes to now, from its request until
   * it ends: a checkpoint of one is refused meanwhile. A backup, which only
   * reads, holds none.
   */
  private readonly writing = new WritingOrgs();

  /** Tracks DML operations to prevent duplicate submissions. */
  private readonly dmlTracker = new DmlOperationTracker();

  /**
   * File-backed store for backup record payloads.
   *
   * Present once composition supplies a storage path. Absent in tests and in
   * any host without one, where the ConfigStore path below still works.
   */
  private backupRecords?: BackupRecordStore;

  /**
   * The Sync runs kept on this machine (`SyncRunCreations`): when the run a
   * Sync backup belongs to last wrote, which a restore of the backup holds
   * each record to. Absent, every record of such a backup reads as changed
   * since its run.
   */
  private syncRuns?: Pick<SyncRunCreations, 'get'>;

  /** Told of each backup the retention removes: see {@link setExpiryListener}. */
  private expiryListener?: (expired: BackupExpired) => void;

  /** The sweep the store's arrival began: see {@link swept}. */
  private sweeping?: Promise<void>;

  /**
   * The Monitor's Live Operations, which list a backup, a restore and a
   * masking run while each goes, with the Cancel that reaches its registry
   * entry. They were registered in the registry alone: the docs and the
   * Monitor offered a Cancel the list never showed.
   */
  private liveTracker?: LiveOperationTracker;

  /**
   * The snapshots whose files are on disk and that no list names, one being
   * taken first: what the sweep goes by.
   */
  private readonly unlisted = new UnlistedBackups(() => this.deps.configStore);

  /** What the masking runs write ahead of each call, and adopt of a run killed: `maskingWriteAhead.ts`. */
  private readonly journals = new MaskingJournals({
    backups: () => this.backupRecords?.directory,
    checkpoints: () => new MaskingCheckpointStore(this.deps.configStore),
    log: (line) => this.deps.log(line),
    apply: () => this.applyWord(),
    readOnly: () => this.backupRecords?.readOnly === true,
    snapshots: (orgId, templateId) => snapshotsOfRuns(this.deps.configStore, orgId, templateId),
    setOpen: (orgId, templateId) => this.sliceSets.openFor(orgId, templateId) !== undefined,
    filedUnder: (orgId) => runOrgIdOf(orgId, this.deps.orgManager),
    writtenByOthers: (orgId) => this.maskingsElsewhereOn(orgId),
  });

  /** The maskings that stopped before their end, whatever ran since: `maskingsWaiting.ts`. */
  readonly waiting = new MaskingsWaiting({
    checkpoints: () => new MaskingCheckpointStore(this.deps.configStore),
    journals: this.journals,
    sets: () => this.sliceSets,
    templateOf: (templateId) => this.findTemplate(templateId),
    slicesOn: (orgId) => this.sliceRunsOn.get(orgId),
    writtenByOthers: (orgId) => this.maskingsElsewhereOn(orgId),
    isKept: (backupId) => this.deps.configStore.has(`backup:${backupId}`),
  });

  /**
   * HMAC key the masking engine falls back to for rules that carry no salt,
   * and the salt every hash rule is given (see `ruleConfig`).
   *
   * Held here rather than left to the engine, which mints a random one per
   * instance: a fresh engine per request meant two masking runs of the same
   * template replaced the same record with two different people, so nothing
   * the user saw in one run told them anything about the next. This handler is
   * built once per activation and shared by every panel, so the key is one per
   * window. It stays out of storage, except for a run in slices, whose key is
   * kept with its set until the set ends (`runKeys`): beside the slices'
   * snapshots, which hold the values in clear, it exposes nothing more.
   */
  private readonly maskingKey = randomBytes(32).toString('hex');

  /**
   * Where the key of each masking run in slices is kept until its set ends,
   * so that a resume in another window or process masks as the run did: the
   * editor's secret storage, a file of the command line's store. Absent, a
   * set's slices are masked with the window's key, and a resume elsewhere is
   * refused rather than masking with another.
   */
  private runKeys?: RunKeyStore;

  /** Bytes free where the backups go, as the file system says; undefined when it does not. */
  private freeBytes: () => Promise<number | undefined> = async () => {
    const dir = this.backupRecords?.directory;
    if (dir === undefined) return undefined;
    for (const at of [dir, path.dirname(dir)]) {
      try {
        const info = await statfs(at);
        return Number(info.bavail) * Number(info.bsize);
      } catch {
        // Not made yet: its parent holds the same disk.
      }
    }
    return undefined;
  };

  /**
   * The orgs a masking run in slices of this window writes to now, each with
   * its set: a backup or a restore of the org it holds off names the run and
   * how to go on.
   */
  private readonly sliceRunsOn = new Map<string, string>();

  /** Where an export of a backup is written: a file the user picks. */
  private readonly saveDialog: SaveDialogAdapter;

  /**
   * @param deps - Injected handler dependencies.
   * @param saveDialog - Injected for tests; defaults to the real VS Code dialog.
   */
  constructor(
    private readonly deps: HandlerDeps,
    saveDialog?: SaveDialogAdapter,
  ) {
    this.saveDialog = saveDialog ?? new SaveDialogAdapter(null, 'home');
  }

  /** The masking templates the user saved, kept in the config store. */
  private get savedTemplates(): AnonymizationTemplateStore {
    return new AnonymizationTemplateStore(this.deps.configStore);
  }

  /**
   * A template that ships, the automatic one among them — with no rule until
   * a run plans them (`automaticPlans`) —, or else one the user saved, or
   * one held for a dry run; undefined for an id none holds.
   */
  private findTemplate(templateId: string): ListedAnonymizationTemplate | undefined {
    if (templateId === AUTO_PERSONAL_TEMPLATE.id) return AUTO_PERSONAL_TEMPLATE;
    return (
      ANONYMIZATION_TEMPLATES.find((t) => t.id === templateId) ??
      this.savedTemplates.load(templateId) ??
      this.heldTemplates.get(templateId)
    );
  }

  /** The plans of the automatic template, made as a run of it needs them. */
  private automaticPlansKept: AutomaticMaskingPlans | undefined;

  private get automaticPlans(): AutomaticMaskingPlans {
    this.automaticPlansKept ??= new AutomaticMaskingPlans({
      reads: async (orgId) => {
        const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
        return { session: orgSession(conn, 'dataops:anonymize'), tooling: toolingReadOf(conn) };
      },
      detector: () => this.deps.infraServices?.piiDetector ?? new PIIDetector(),
      shippedObjects: defaultAutomaticObjects(ANONYMIZATION_TEMPLATES),
      keptRules: (orgId, asked) => this.waiting.rulesOf(orgId, AUTO_PERSONAL_TEMPLATE.id, asked),
    });
    return this.automaticPlansKept;
  }

  /**
   * Templates held for this handler's requests and never stored: the rules
   * file a dry run of `sandforge dataops --rules` reads, which a run saves in
   * the store and a dry run does not.
   */
  private readonly heldTemplates = new Map<string, ListedAnonymizationTemplate>();

  /** Hold a template for this handler's requests, without storing it: see {@link heldTemplates}. */
  holdTemplate(template: ListedAnonymizationTemplate): void {
    this.heldTemplates.set(template.id, template);
  }

  /**
   * What a template's rule hands the masking engine: the settings the
   * template gives it, and for a hash the window's key as its salt.
   *
   * Every rule used to go in with an empty configuration, so the CCPA and
   * HIPAA templates threw on their first email, which the engine will not hash
   * without a salt, and nothing was masked. No template carries a salt, and
   * none may: one written into a template is readable by everyone who has the
   * template. The window's key is the one the run's other keyed methods
   * already draw from, never written down, so an address gets the same digest
   * on every object of a run and on every run of the window, and another one
   * in the next window. A run in slices masks with its set's key, kept until
   * the set ends, so a resume elsewhere gives the address the same digest.
   *
   * @param key - The key the run masks with: the window's unless said.
   */
  private ruleConfig(
    rule: AnonymizationTemplateRule,
    key: string = this.maskingKey,
  ): AnonymizationRuleConfig {
    const config: AnonymizationRuleConfig = { ...rule.config };
    if (rule.ruleType === 'hash') config.hashSalt = key;
    return config;
  }

  /**
   * The rules a masking run applies to one object of a template, as the
   * engine takes them: the field after the dot, the method, and the settings
   * `ruleConfig` gives it. A preview reads them from here too, so what it
   * shows is what the run writes.
   */
  private maskingRules(
    objectName: string,
    objectRules: readonly AnonymizationTemplateRule[],
    key: string = this.maskingKey,
  ): DataOpsAnonymizationRule[] {
    return objectRules.map((r) => ({
      objectApiName: objectName,
      fieldApiName: r.fieldPattern.includes('.') ? r.fieldPattern.split('.')[1] : r.fieldPattern,
      method: r.ruleType as
        | 'mask'
        | 'hash'
        | 'fake'
        | 'nullify'
        | 'shuffle'
        | 'truncate'
        | 'constant'
        | 'preserve_format'
        | 'redact',
      config: this.ruleConfig(r, key),
    }));
  }

  /**
   * Answer a request naming a template neither shipped nor saved, on the
   * error channel the page waits on. A masking run used to say so in a
   * notification alone, and the page's request waited out its hour.
   */
  private refuseUnknownTemplate(
    context: 'dataops:anonymize:coverage' | 'dataops:anonymize:preview' | 'backup:objects',
    msg: InboundRequest,
    templateId: string,
  ): void {
    sendHandlerError(this.deps, context, 'dataops:error', msg, templateNotFound(templateId), {
      code: TEMPLATE_NOT_FOUND,
    });
  }

  /**
   * Inject the file-backed record store so backups stop inflating globalState.
   * Called from composition, which owns the extension's storage path.
   */
  /** Inject the tracker the Monitor's Live Operations lists runs from. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Inject the Sync runs kept on this machine, which a restore of a Sync run's backup reads. */
  setSyncRuns(runs: Pick<SyncRunCreations, 'get'>): void {
    this.syncRuns = runs;
  }

  /** Inject where the key of a masking run in slices is kept until its set ends: see {@link runKeys}. */
  setRunKeyStore(store: RunKeyStore): void {
    this.runKeys = store;
  }

  /** Another reading of the bytes free where the backups go than the file system's. */
  setFreeBytes(read: () => Promise<number | undefined>): void {
    this.freeBytes = read;
  }

  /** The manifests of the sets of slices, beside the backups' metadata. */
  private get sliceSets(): BackupSetStore {
    return new BackupSetStore(this.deps.configStore);
  }

  /**
   * Why a backup, a restore or a deletion is held off an org: a masking run
   * in slices of it, named with its set and how to go on once it stopped, or
   * what the caller says otherwise.
   */
  private busyMessage(orgId: string, otherwise: string): string {
    const setId = this.sliceRunsOn.get(orgId);
    if (setId === undefined) return otherwise;
    const ways = this.onCommandLine
      ? 'the same line with --resume masks the rest, and --abandon gives the set up'
      : 'Resume masks the rest, and Abandon gives the set up';
    return (
      `A masking run in slices (set ${setId}) writes to org ${orgId} now, and holds its backups ` +
      `and restores until it ends: wait for it, or stop it; once stopped, ${ways}.`
    );
  }

  /**
   * Reads what the org runs as a masking or a restore writes its records: a
   * reader of the handler's own over its connections, as Forge reads it,
   * loaded on its first read.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };

  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** Where and how a write that mutes keeps its lease, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /** Another reader of what the org runs than the handler's own. */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** Where and how a write that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /**
   * Whether whoever reads a masking's or a restore's refusals can ask it to
   * mute: not when an environment relays the command's lines, which mutes
   * nothing. Told so, a refusal names no `--mute-automation`.
   */
  setMuteOffered(offered: boolean): void {
    this.muteOffered = offered;
  }

  /** See {@link setMuteOffered}. */
  private muteOffered = true;

  /**
   * Whether whoever reads a masking's refusals runs a command line, which
   * has flags where the editor has settings: told so, a refusal names
   * `--max-records` and `--where` rather than `sandforge.backup.*`.
   */
  setOnCommandLine(onCommandLine: boolean): void {
    this.onCommandLine = onCommandLine;
  }

  /** See {@link setOnCommandLine}. */
  private onCommandLine = false;

  /** How long after a masking's last write what its duplicate rules wrote is read. */
  private duplicatesSettleMs = DUPLICATES_SETTLE_MS;

  /** Another wait than the org's few seconds before a masking's duplicate rules are read. */
  setDuplicatesSettle(ms: number): void {
    this.duplicatesSettleMs = ms;
  }

  /**
   * Watch what the duplicate rules of the objects a masking or a restore
   * writes over write during it, for the records it writes: read once their
   * reports had time to land after its last write of such an object, never
   * when it wrote none (`watchDuplicates`).
   */
  private duplicatesWatchOf(
    conn: Connection,
    rules: MaskingDuplicatesWritten['rules'],
  ): DuplicatesWatch {
    return watchDuplicates(
      {
        query: async (soql) => conn.query<Record<string, unknown>>(soql),
        serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
      },
      rules,
      { settleMs: this.duplicatesSettleMs },
    );
  }

  /** The handler's own reader of the org's automation, as Forge reads it. */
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

  /** The org as the user knows it: its alias, else its id. */
  private orgNameOf(orgId: string): string {
    return orgDisplayName(this.deps.orgManager.getOrg(orgId), orgId);
  }

  /**
   * What the org runs as a masking or a restore writes the records it
   * counted, its emails and the mute asked for, read again before the first
   * write — the page's read may be minutes old; a command's, a moment ago, is
   * not asked twice (`readOnce`) — and what refuses the write: see
   * `readDataOpsAct`. Read only: the mute is planned, nothing assigned.
   */
  private readAct(
    conn: Connection,
    orgId: string,
    act: DataOpsAct,
    objects: readonly DataOpsAutomationObject[],
    accord: DataOpsWriteAccord,
    voice?: DataOpsVoice,
  ): Promise<DataOpsActRead> {
    return readDataOpsAct({
      act,
      target: this.orgNameOf(orgId),
      objects,
      org: dataOpsAutomationOrgOf(
        conn,
        (names) => this.automationRead(orgId, names),
        guardTierOf(this.deps.orgManager.getOrg(orgId)) === 'production',
      ),
      accord,
      mayMute: this.muteOffered,
      muteLeases: this.muteLeases,
      ...(voice ? { voice } : {}),
      ...(act === 'masking' && voice !== 'erasure'
        ? { otherMaskings: this.maskingsElsewhereOn(orgId) }
        : {}),
    });
  }

  /** What the org runs on these objects, asked once in a command. */
  private automationRead(orgId: string, names: readonly string[]): Promise<ForgeTargetAutomation> {
    const reader = this.targetAutomation;
    return readOnce(
      `${orgId} automation ${[...names].sort().join(',').toLowerCase()}`,
      () =>
        new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('dataops automation', () =>
          reader.read(orgId, names),
        ),
      ({ unread }) => unread.length === 0,
    );
  }

  /** The maskings of an org the other programs of this machine write now. */
  private maskingsElsewhereOn(orgId: string): ReturnType<typeof maskingsElsewhere> {
    return maskingsElsewhere(runOrgIdOf(orgId, this.deps.orgManager));
  }

  /** Give a write's lease back once it ended, say what it took back, and answer it. */
  private async releaseMute(
    held: HeldMute | undefined,
    orgId: string,
  ): Promise<MutedAutomation | undefined> {
    if (!held) return undefined;
    const released = await held.release();
    for (const line of muteLines(released, this.orgNameOf(orgId))) {
      this.deps.log(`[INFO] ${line}`);
    }
    return released;
  }

  /**
   * Answer `dataops:automation`: what the org runs as a masking, a restore or
   * a cleanup would write the records of these objects — what fires, its
   * emails against what the org has left today, whether the org delivers
   * them, what a mute asked for would assign —, and why the act would be
   * refused as asked. The page lists it before the act's question, and the
   * command line before it writes and in its dry run. Read only.
   */
  private async handleAutomation(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsAutomationPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // A subject erasure's question names the erasure, not the act it writes as;
      // the page's names its confirmation and its boxes, not the command line's flags.
      const read = await this.readAct(
        conn,
        parsed.orgId,
        parsed.act,
        parsed.objects,
        parsed,
        dataOpsVoiceOf(parsed),
      );
      const response = buildResponse(this.deps, msg, 'dataops:automation:response', {
        ...read.answer,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} refusals=${read.answer.refusals.length}`,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:automation', 'dataops:error', msg, err);
    }
  }

  /**
   * Told of each backup the retention removes, as it removes it: the
   * command lines say every one on stderr, a Sync run's named, where the
   * extension's log alone said it.
   */
  setExpiryListener(listener: (expired: BackupExpired) => void): void {
    this.expiryListener = listener;
  }

  setBackupRecordStore(store: BackupRecordStore): void {
    this.backupRecords = store;
    // What a window that stopped in the middle of a backup left behind goes
    // when the next window starts.
    this.sweeping = this.sweepBackupFiles();
  }

  /**
   * Once the sweep the store's arrival began has ended, the retention with
   * it: a command line restores, and says what the retention removed, after
   * it rather than while it runs.
   */
  swept(): Promise<void> {
    return this.sweeping ?? Promise.resolve();
  }

  /**
   * Remove the files of the backups this store began and never listed — a
   * window closed or crashed in the middle of one — once no window has written
   * to them for {@link ORPHAN_BACKUP_AGE_MS}. No listing shows them, no restore
   * reads them, and the retention, which goes by metadata, never removed them.
   * Those of another store over the same folder are left alone.
   *
   * Run when the store is given, as the extension starts, and after each
   * backup's retention. Housekeeping: a failure is logged, never reported.
   *
   * @param now - The time now, in milliseconds since the epoch.
   */
  async sweepBackupFiles(now: number = Date.now()): Promise<void> {
    await this.expireBackups(now);
    const store = this.backupRecords;
    if (!store) return;
    try {
      const removed = await this.unlisted.sweep(store, ORPHAN_BACKUP_AGE_MS, now);
      if (removed.length > 0) {
        this.deps.log(
          `[INFO] Deleted ${removed.length} backup file(s) whose backup never saved its metadata: ` +
            removed.join(', '),
        );
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the files of backups that never saved their metadata were not deleted: ` +
          extractErrorMessage(err),
      );
    }
  }

  /**
   * Whether a restore or a masking run of this window writes to the
   * registered org now: a checkpoint of it would hold its records half
   * written.
   */
  isWritingTo(orgId: string): boolean {
    return this.writing.has(orgId);
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!DATAOPS_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'backup:execute':
        await this.handleBackup(msg);
        return true;
      case 'backup:list':
        await this.handleBackupList(msg);
        return true;
      case 'backup:objects':
        await this.handleBackupObjects(msg);
        return true;
      case 'backup:export':
        await this.handleBackupExport(msg);
        return true;
      case 'backup:delete':
        await this.handleBackupDelete(msg);
        return true;
      case 'dataops:copies':
        await this.handleLocalCopies(msg);
        return true;
      case 'dataops:rollback':
        await this.writing.during(payloadText(msg, 'orgId'), () => this.handleRollback(msg));
        return true;
      case 'dataops:anonymize':
        await this.writing.during(payloadText(msg, 'orgId'), () => this.handleAnonymize(msg));
        return true;
      case 'dataops:anonymization-templates':
        this.handleAnonymizationTemplates(msg);
        return true;
      case 'dataops:anonymization-template:save':
        this.handleTemplateSave(msg);
        return true;
      case 'dataops:anonymization-template:delete':
        this.handleTemplateDelete(msg);
        return true;
      case 'dataops:anonymize:coverage':
        await this.handleAnonymizeCoverage(msg);
        return true;
      case 'dataops:anonymize:preview':
        await this.handleAnonymizePreview(msg);
        return true;
      case 'dataops:automation':
        await this.handleAutomation(msg);
        return true;
      case 'precheck:pii-scan':
        await answerPiiScan(this.deps, msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * What a masking run reads of an object and masks in it: the rules whose
   * field the object has, under the name the describe gives it; the fields it
   * reads, the Id it writes each row back by and those; and the fields its
   * rules name that the object lacks.
   *
   * Every field used to be read, for the few the template names: a run now
   * reads every row, and the rest — long text, rich text, every column of every
   * page — would cross the wire for nothing. A field the object lacks is not
   * asked for, as reading every field never brought it, so its rule masks
   * nothing either way — and is named, which it was not: a run whose template
   * was written for another org's custom fields masked none of them and said
   * it had completed. A field is matched whatever its case, as Salesforce matches
   * it, and a rule written `Contact.email` masks the `Email` the rows carry.
   *
   * On the accounts of an org with person accounts, the person accounts' own
   * fields are masked too (`personAccountMasking`), and each row is read with
   * the flag that tells a person account's: the rules a row is masked by are
   * those its kind of account can hold (`rulesOf`). A rule derived for person
   * accounts whose field the describe leaves out is said to be missing when
   * the org hides the field rather than lacks it (`personFieldsHidden`), which
   * asks Contact's describe. The length the describe gives each field goes
   * with them (`lengths`): a redacted text is held to it.
   *
   * @param conn - Connection used for the describe call.
   * @param objectApiName - Already-sanitized SObject API name.
   * @param rules - The template's rules for the object.
   * @param personRules - The rules the template derives for its person accounts.
   */
  private async maskedFields(
    conn: MaskingDescribes,
    objectApiName: string,
    rules: readonly DataOpsAnonymizationRule[],
    personRules: readonly DataOpsAnonymizationRule[] = [],
  ): Promise<{
    rules: DataOpsAnonymizationRule[];
    select: string;
    missing: string[];
    rulesOf: (row: Record<string, unknown>) => DataOpsAnonymizationRule[];
    lengths: ReadonlyMap<string, number>;
  }> {
    const fields = (await conn.describe(objectApiName)).fields;
    const described = new Map(fields.map((f) => [f.name.toLowerCase(), f.name]));
    const kept: DataOpsAnonymizationRule[] = [];
    const missing: string[] = [];
    for (const rule of rules) {
      const name = described.get(rule.fieldApiName.toLowerCase());
      if (name !== undefined) kept.push({ ...rule, fieldApiName: name });
      // A wildcard names no field: there is none to say is missing.
      else if (rule.fieldApiName !== '*' && !missing.includes(rule.fieldApiName)) {
        missing.push(rule.fieldApiName);
      }
    }
    const persons = personAccountMasking({
      objectApiName,
      fields,
      kept,
      derived: personRules,
      detector: this.deps.infraServices?.piiDetector ?? new PIIDetector(),
    });
    if (persons && persons.unseen.length > 0) {
      const contactFields = await conn.describe(CONTACT).then(
        (desc) => desc.fields,
        () => undefined,
      );
      for (const field of personFieldsHidden(persons.unseen, contactFields)) {
        if (!missing.includes(field)) missing.push(field);
      }
    }
    const byName = new Map(fields.map((f) => [f.name, f]));
    // Told what its field takes, a rule writes there a value the org takes (`fieldTakes.ts`).
    const all = (persons ? [...kept, ...persons.rules] : kept).map((rule) => ({
      ...rule,
      ...takesOf(byName.get(rule.fieldApiName) ?? {}),
    }));
    const masked = all
      .map((r) => r.fieldApiName)
      .filter((field, i, list) => field !== 'Id' && list.indexOf(field) === i);
    const flag = persons && masked.length > 0 && !masked.includes(PERSON_ACCOUNT_FLAG);
    return {
      rules: all,
      select: ['Id', ...masked, ...(flag ? [PERSON_ACCOUNT_FLAG] : [])].join(', '),
      missing,
      rulesOf: persons
        ? (row) => rulesOfRow(objectApiName, row, all, persons.personOnly)
        : () => all,
      lengths: new Map(
        fields.flatMap((f): Array<[string, number]> =>
          f.length !== undefined && f.length > 0 ? [[f.name, f.length]] : [],
        ),
      ),
    };
  }

  /**
   * The people the records of a masking point at, whose names its Redact rules
   * take out of their texts, and the order its objects are masked in for it
   * (`peopleOfTheRows.ts`).
   */
  private async peopleOf<T extends HistoryWork>(
    work: readonly T[],
    described: ReturnType<typeof describedOnce>,
    reads: Omit<PeopleReads, 'objects' | 'masked' | 'describe' | 'log'>,
    key?: string,
  ): Promise<{ people: PeopleOfTheRows; inOrder: T[] }> {
    const { PeopleOfTheRows, textsFirst } =
      await import('../../modules/dataops/peopleOfTheRows.js');
    const people = new PeopleOfTheRows({
      ...reads,
      log: this.deps.log,
      describe: described.describe,
      objects: work.map(({ objectName, where, objectRules, personRules }) => {
        const objectApiName = sanitizeSoqlObjectName(objectName);
        return {
          objectApiName,
          where,
          masked: () =>
            this.maskedFields(
              described,
              objectApiName,
              this.maskingRules(objectName, objectRules, key),
              this.maskingRules(objectName, personRules, key),
            ),
        };
      }),
    });
    return { people, inOrder: textsFirst(work, (w) => [...w.objectRules, ...w.personRules]) };
  }

  /**
   * How many rows an object holds (`SELECT COUNT()`), which a masking run
   * counts before it writes anything: its progress counts against these, and
   * what a run that stops leaves is counted from them.
   *
   * @param afterId - Count only the rows past this one, in Id order: those a
   *   resume has left to read. Letters and digits only, as a checkpoint keeps it.
   * @param where - Count only the rows the run's filter holds it to.
   * @throws When the org answers the count with no number.
   */
  private async countRows(
    conn: Connection,
    objectApiName: string,
    afterId?: string,
    where?: string,
  ): Promise<number> {
    const answer = await throughArchive(conn, objectApiName).query(
      `SELECT COUNT() FROM ${objectApiName}${rowsOfTheRun(maskedRowsOf(objectApiName, where), afterId)}`,
    );
    const total: unknown = answer.totalSize;
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
      throw new Error(`The org did not say how many records ${objectApiName} holds.`);
    }
    return total;
  }

  /**
   * The id the org behind a connection answers with (`Organization.Id`), or
   * `undefined` when it does not say.
   *
   * A refreshed sandbox keeps its registered id and answers with a new one,
   * so this, not the registry, tells apart the org a backup was taken from
   * and the org a restore would write to. An org that cannot say is bound to
   * nothing, and no restore is held back on its account.
   */
  private async organizationIdOf(conn: Connection): Promise<string | undefined> {
    try {
      const records = await queryAll<{ Id?: unknown }>(conn, 'SELECT Id FROM Organization');
      const id = records[0]?.Id;
      return typeof id === 'string' && ORG_ID_PATTERN.test(id) ? id : undefined;
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops: the org did not say which org it is: ${extractErrorMessage(err)}`,
      );
      return undefined;
    }
  }

  private async handleBackup(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsBackupPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    // Deterministic ID from the message ID — enables genuine duplicate detection
    // (a fresh UUID per call made `isDuplicate` dead code).
    const operationId = msg.id;
    // Each filter goes with its object, whatever the case it was named in.
    const wheres = new Map<string, string>();
    for (const [named, clause] of Object.entries(parsed.wheres ?? {})) {
      const object = parsed.objects.find((o) => sameObject(o, named));
      if (object !== undefined && clause.trim() !== '') {
        wheres.set(sanitizeSoqlObjectName(object), clause.trim());
      }
    }
    if (parsed.slices === true) {
      await this.backupInSlices(msg, { orgId: parsed.orgId, objects: parsed.objects, wheres });
      return;
    }
    const outcome = await this.takeBackup(
      operationId,
      { orgId: parsed.orgId, objects: parsed.objects, ...(wheres.size > 0 ? { wheres } : {}) },
      msg.type,
    );

    if ('error' in outcome) {
      // Dual channel, single display: `operation:failed` carries the lifecycle
      // (webview clears global loading + auto AI-resolver); `dataops:error` is
      // the `<domain>:error` channel useBridgeMutation listens on — it settles
      // the in-flight mutation with the real message. The webview surfaces the
      // error from dataops:error only, so the user sees it exactly once.
      sendHandlerError(this.deps, 'backup:execute', 'dataops:error', msg, outcome.error);
      this.endBackupNotTaken(operationId, outcome);
      return;
    }

    const response = buildResponse(this.deps, msg, 'dataops:backup:response', {
      operationId,
      status: 'completed',
      objects: outcome.objects.map(heldOf),
      totalRecords: outcome.totalRecords,
      ...(outcome.partial ? { partial: true } : {}),
      timestamp: outcome.timestamp,
      ...(outcome.readAs ? { readAs: outcome.readAs } : {}),
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  /**
   * Back up objects in slices of as many rows as a snapshot holds, each a
   * snapshot of its own, consecutive by Id: an object past what one snapshot
   * holds is backed up whole, where one snapshot stopped at the cap and kept
   * part of it. Every field of each row, under each object's filter. The
   * slices make a set, listed and restored as one; the org's backups and
   * restores wait for it, as for any backup.
   */
  private async backupInSlices(
    msg: InboundRequest,
    asked: { orgId: string; objects: string[]; wheres: ReadonlyMap<string, string> },
  ): Promise<void> {
    const operationId = msg.id;
    const failure: OperationFailureContext = { module: 'dataops', operation: msg.type };
    const refuse = (code: string | undefined, message: string): void => {
      sendHandlerError(this.deps, 'backup:execute', 'dataops:error', msg, new Error(message), {
        ...(code ? { code } : {}),
      });
      sendOperationFailed(this.deps, operationId, message, false, {
        context: failure,
        authored: true,
      });
    };
    if (!this.backupRecords) {
      refuse(
        SLICE_REFUSAL.needsStore,
        'A backup in slices writes each slice to the backup files, and this host keeps none.',
      );
      return;
    }
    const lockKey = `backup:${asked.orgId}`;
    if (this.activeOrgOperations.has(lockKey)) {
      refuse(
        undefined,
        this.busyMessage(
          asked.orgId,
          `A backup or rollback operation is already running for org ${asked.orgId}. Please wait for it to complete.`,
        ),
      );
      return;
    }
    this.activeOrgOperations.add(lockKey);
    const stop = new AbortController();
    let settle: (error?: unknown) => void = () => {};
    let live: LiveRun | undefined;
    let failed: unknown;
    const description = `Backup ${asked.objects.length} object(s) in slices`;
    try {
      const conn = await getJsforceConnection(
        asked.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      sendOperationStarted(this.deps, operationId, 'dataops', description);
      this.deps.infraServices?.backgroundRegistry?.register(
        operationId,
        'dataops',
        description,
        new Promise<void>((resolve, reject) => {
          settle = (error) => {
            if (error === undefined) resolve();
            else reject(error instanceof Error ? error : new Error(String(error)));
          };
        }),
        stop,
      );
      live = listLive(this.liveTracker, operationId, 'dataops', description, asked.objects.length);
      // Read once for the set, said, kept with it and counted with its requests.
      const readAs = await readAsNoted(conn, this.orgNameOf(asked.orgId), (line) =>
        this.deps.log(`[INFO] backup ${operationId}: ${line}`),
      );
      let requests = READ_AS_REQUESTS;
      const startedAt = new Date().toISOString();
      const organizationId = await this.organizationIdOf(conn);
      const set: BackupSet = {
        setId: operationId,
        kind: 'backup',
        orgId: asked.orgId,
        ...(organizationId !== undefined ? { organizationId } : {}),
        size: this.backupCap(),
        state: 'open',
        startedAt,
        lastActivityAt: startedAt,
        requestsSpent: 0,
        readAs,
        objects: asked.objects.map((name) => {
          const objectApiName = sanitizeSoqlObjectName(name);
          const where = asked.wheres.get(objectApiName);
          return { objectApiName, ...(where ? { where } : {}), done: false, slices: [] };
        }),
      };
      const sets = this.sliceSets;
      const keep = (): void => {
        set.lastActivityAt = new Date().toISOString();
        set.requestsSpent = requests;
        sets.save(set);
      };
      keep();
      /** Why the backup stopped before every object was in slices, if it did. */
      let stopped: string | undefined;
      let cancelled = false;
      objects: for (const entry of set.objects) {
        failure.objectName = entry.objectApiName;
        for (;;) {
          if (stop.signal.aborted) {
            cancelled = true;
            break objects;
          }
          const regular = entry.slices.filter((sl) => !sl.late);
          if (regular.length >= MAX_SLICES_PER_SET) {
            stopped =
              `${entry.objectApiName} holds more rows than ${MAX_SLICES_PER_SET} slices of ` +
              `${set.size} do: the backup stopped there.`;
            break objects;
          }
          const index = nextSliceIndex(set);
          const cursor = sliceCursorOf(entry);
          const slice: BackupSlice = {
            index,
            ...(cursor !== undefined ? { afterId: cursor } : {}),
            rows: 0,
            snapshotId: sliceSnapshotId(set.setId, index),
            state: 'pending',
            masked: 0,
            refused: 0,
            deletedSince: 0,
            nothingToMask: 0,
            sizeUsed: regular.at(-1)?.sizeUsed ?? set.size,
          };
          entry.slices.push(slice);
          keep();
          const taken = await this.snapshotSlice(conn, asked.orgId, set, entry, slice, {
            bounds: cursor !== undefined ? { afterId: cursor } : {},
            stop: stop.signal,
            onRequest: () => {
              requests++;
            },
            origin: msg.type,
            clock: false,
          });
          if ('failed' in taken) {
            entry.slices = entry.slices.filter((sl) => sl !== slice);
            keep();
            if (taken.cancelled) cancelled = true;
            else stopped = this.words.notTaken(entry.objectApiName, taken);
            break objects;
          }
          if (taken.lastId === undefined) {
            await this.removeBackup(`backup:${slice.snapshotId}`);
            entry.slices = entry.slices.filter((sl) => sl !== slice);
            entry.done = true;
            keep();
            break;
          }
          slice.rows = taken.rows;
          slice.lastId = taken.lastId;
          slice.sizeUsed = taken.sizeUsed;
          slice.takenAt = new Date().toISOString();
          slice.state = 'snapshotted';
          addNotes(entry, taken.notes ?? {});
          keep();
          const step = `Backed up ${entry.objectApiName} slice ${index} (${taken.rows} records)`;
          sendOperationProgress(this.deps, operationId, 0, index, index, step);
          live.progress(0, index, index, step);
        }
      }
      if (set.objects.every((o) => o.done)) set.state = 'done';
      keep();
      const objects = set.objects.map((o) => ({
        objectApiName: o.objectApiName,
        recordCount: o.slices.reduce((sum, sl) => sum + sl.rows, 0),
        truncated: !o.done,
        ...(o.done ? {} : { stoppedAt: 'failure' as const }),
        ...notesOf(o),
        ...(o.where ? { where: o.where } : {}),
      }));
      for (const words of notesWords(objects)) {
        this.deps.log(`[INFO] backup ${operationId}: ${words}`);
      }
      const totalRecords = objects.reduce((sum, o) => sum + o.recordCount, 0);
      const partial = set.state !== 'done';
      if (cancelled) {
        this.deps.infraServices?.backgroundRegistry?.abort(operationId);
        sendOperationCompleted(this.deps, operationId, { aborted: true, totalRecords });
        live.cancel({ records: totalRecords });
      } else {
        sendOperationCompleted(this.deps, operationId, {
          objects: objects.map((o) => ({
            objectApiName: o.objectApiName,
            recordCount: o.recordCount,
          })),
          totalRecords,
          ...(partial ? { status: 'partial' } : {}),
        });
        if (partial) live.partial({ records: totalRecords });
        else live.complete({ records: totalRecords });
      }
      if (stopped) this.deps.log(`[WARN] backup ${operationId}: ${stopped}`);
      const response = buildResponse(this.deps, msg, 'dataops:backup:response', {
        operationId,
        status: partial ? 'partial' : 'completed',
        objects,
        totalRecords,
        ...(partial ? { partial: true } : {}),
        timestamp: set.lastActivityAt,
        slices: sliceSetResultOf(set, { requestsSpent: requests }),
        readAs,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} slices=${slicesOf(set).length}`);
      if (stopped || cancelled) {
        sendNotification(
          this.deps,
          'warning',
          'Backup',
          `${cancelled ? 'The backup in slices was cancelled' : stopped}: set ${set.setId} holds ` +
            `${totalRecords} record(s) in ${slicesOf(set).length} slice(s), listed as partial.`,
        );
      }
    } catch (err: unknown) {
      failed = err;
      sendHandlerError(this.deps, 'backup:execute', 'dataops:error', msg, err);
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true, {
        context: failure,
      });
      live?.fail(extractErrorMessage(err));
    } finally {
      this.activeOrgOperations.delete(lockKey);
      settle(failed);
    }
  }

  /**
   * Take a snapshot for a pipeline's Backup step: the flow the Backup button
   * runs — the org's lock, the duplicate guard, the cap of rows per object,
   * the registry entry Live Operations can cancel, the retention — answered to
   * the step rather than to a page. Nothing is written to the org; the records
   * go to local storage, where the DataOps page lists them.
   *
   * The snapshot a checkpoint holds is taken here too, by a handler bound to
   * the checkpoint's own folder: its columns, its Tasks and Events read with
   * the archived ones, each row held to one write, and every row or none.
   *
   * @param request - The snapshot's id, the org, and the objects to read;
   *   for a checkpoint's, how it reads them.
   * @param signal - Stops the snapshot between two pages or before it is
   *   saved, with nothing saved.
   * @returns What the snapshot holds.
   * @throws {StepCancelledError} When a cancel stopped the snapshot — Live
   *   Operations' on its own registry entry, or the run's — so the step is not
   *   tried again: a retry took a new snapshot of what the person had just
   *   stopped.
   * @throws With the reason, when no snapshot was taken for any other reason;
   *   before any read when a field named is not one.
   */
  async backupForPipeline(
    request: {
      operationId: string;
      orgId: string;
      objects: string[];
      /** Per object, the fields read; every field of an object it names none for. */
      fields?: ReadonlyMap<string, readonly string[]>;
      /**
       * The objects read with `queryAll`, kept to their live rows: a
       * checkpoint's Tasks and Events, which a plain query reads without the
       * ones Salesforce has archived.
       */
      scanAll?: readonly string[];
      /**
       * `checkpoint` for a checkpoint's snapshot: the record's stamp read in
       * every column group of a wide object, a row whose groups disagree on
       * it read again, and the snapshot kept out of the retention of backups.
       */
      origin?: 'checkpoint';
      /**
       * Every row of every object, or no snapshot: an object past the cap, a
       * read the org stopped answering before it said it was done, or a read
       * it failed part-way keeps nothing and fails.
       */
      failWhenTruncated?: boolean;
      /**
       * Given the connection the snapshot reads through, once it is open and
       * before its first read: what a checkpoint's take counts the snapshot's
       * requests on, the org's daily ones.
       */
      onConnection?: (connection: Connection) => void;
    },
    signal?: AbortSignal,
  ): Promise<BackupTaken> {
    const fields = request.fields ? selectsOf(request.fields) : undefined;
    const outcome = await this.takeBackup(
      request.operationId,
      {
        orgId: request.orgId,
        objects: request.objects,
        ...(fields ? { fields } : {}),
        ...(request.scanAll ? { scanAll: new Set(request.scanAll) } : {}),
        ...(request.origin ? { origin: request.origin } : {}),
        ...(request.failWhenTruncated === true ? { failWhenTruncated: true } : {}),
        ...(request.onConnection ? { onConnection: request.onConnection } : {}),
      },
      request.origin === 'checkpoint' ? 'checkpoint:take' : 'pipeline:execute',
      signal,
    );
    if ('error' in outcome) {
      const message = extractErrorMessage(outcome.error);
      this.endBackupNotTaken(request.operationId, outcome);
      if (outcome.cancelled) throw new StepCancelledError(message);
      throw outcome.error instanceof Error ? outcome.error : new Error(message);
    }
    return outcome;
  }

  /**
   * End the lifecycle of a snapshot that was not taken: as failed, or, when a
   * cancel stopped it, as a completion that says it was aborted — the way a
   * cancelled Forge discovery ends. A cancel used to post `operation:failed`:
   * the activity feed listed the snapshot the user had stopped as failed, and
   * the cancel was sent off to be explained like an org's error.
   *
   * @param operationId - The snapshot's id.
   * @param outcome - Why it was not taken.
   */
  private endBackupNotTaken(operationId: string, outcome: BackupNotTaken): void {
    if (outcome.cancelled) {
      sendOperationCompleted(this.deps, operationId, { aborted: true });
      return;
    }
    sendOperationFailed(
      this.deps,
      operationId,
      extractErrorMessage(outcome.error),
      outcome.retryable,
      { context: outcome.context },
    );
  }

  /**
   * The snapshot flow the Backup button and a pipeline's Backup step share. It
   * reports the lifecycle (`operation:started`, progress, `operation:completed`)
   * itself and leaves answering the request, or the step, to its caller, with
   * the failure when there is one.
   *
   * @param operationId - The snapshot's id: its storage key and its registry entry.
   * @param payload - The org and the objects to read; for the snapshot a
   *   masking run takes, the rows its filter holds it to and, per object, the
   *   fields it masks, which are all a restore of it writes back; for a
   *   checkpoint's, how it reads them (`backupForPipeline`).
   * @param origin - The request that asked for it, for the fix suggestion.
   * @param signal - Stops the snapshot between two pages or before it is
   *   saved, as a cancel from Live Operations does.
   */
  private async takeBackup(
    operationId: string,
    payload: {
      orgId: string;
      objects: string[];
      /** Per object, the rows the snapshot keeps; every row of an object it names none for. */
      wheres?: ReadonlyMap<string, string>;
      fields?: ReadonlyMap<string, string>;
      /** The objects read with `queryAll`, kept to their live rows. */
      scanAll?: ReadonlySet<string>;
      /** What the snapshot is kept for, beside DataOps' own: see `BackupMeta.origin`. */
      origin?: 'checkpoint';
      /** Of a masking run's, what the run masks: written with it, not after (`BackupMeta.masking`). */
      masking?: MaskingOfSnapshot;
      /** Every row of every object, or no snapshot: see `backupForPipeline`. */
      failWhenTruncated?: boolean;
      /** Given the connection the snapshot reads through: see `backupForPipeline`. */
      onConnection?: (connection: Connection) => void;
      /**
       * Of a slice of a set: see {@link SliceSnapshotAsk}. The run that takes
       * it holds the org's lock and says what it does: the slice is neither
       * announced, listed in Live Operations, nor retained on its own.
       */
      slice?: SliceSnapshotAsk;
    },
    origin: string,
    signal?: AbortSignal,
  ): Promise<BackupTaken | BackupNotTaken> {
    // Names the object in progress as the loop below advances, so the fix
    // suggestion for a failure says which object it came from.
    const failure: OperationFailureContext = { module: 'dataops', operation: origin };
    const slice = payload.slice;

    const lockKey = `backup:${payload.orgId}`;
    if (!slice && this.activeOrgOperations.has(lockKey)) {
      const message = `A backup or rollback operation is already running for org ${payload.orgId}. Please wait for it to complete.`;
      this.deps.log(`[WARN] ${message}`);
      // This message is one SandForge writes itself, so it is never asked
      // about and the context is never read — it is passed here, and at the
      // guard and precondition refusals below, so every failure of the run
      // carries the same thing.
      return {
        error: new Error(this.busyMessage(payload.orgId, message)),
        retryable: false,
        context: failure,
      };
    }
    if (!slice) this.activeOrgOperations.add(lockKey);

    /**
     * Settles the promise the registry watches, so it stops listing this run:
     * with the error the snapshot failed on, or with nothing when it finished.
     * Settled unconditionally, a snapshot that errored was announced completed.
     */
    let settleBackup: (error?: unknown) => void = () => {};
    /** What the snapshot failed on, read by `settleBackup` in `finally`. */
    let backupError: unknown;
    // Aborted by the registry (a cancel from Live Operations, the window
    // closing) and by the caller's signal (a pipeline run stopped).
    const stop = new AbortController();
    const onAbort = (): void => stop.abort();
    if (signal?.aborted) stop.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    /** The most rows of each object the snapshot reads. */
    const cap = this.backupCap();
    /** Where the pages go as the org answers them. */
    const writer = { ...this.backupWriter(operationId), readFrom: new Date().toISOString() };
    this.unlisted.begin(operationId);
    /** The objects read to their end, or to the cap. */
    const taken: BackupObjectRead[] = [];
    /** The object under way, until it is read: a failure part-way says how far it got. */
    let reading: BackupObjectRead | undefined;
    /** The org's connection, once opened: a snapshot kept after a failure asks which org it is. */
    let connection: Connection | undefined;
    /** Its entry in Live Operations, once it is registered. */
    let live: LiveRun | undefined;
    // Who a backup of its own read the org as, read once as it keeps its rows: not a slice, nor
    // a checkpoint's or a masking run's snapshot, whose guard and plan say how they read.
    const ownBackup = !slice && !payload.origin && !payload.fields;
    const readAsOf = readAsReader(ownBackup, this.orgNameOf(payload.orgId), (line) =>
      this.deps.log(`[INFO] backup ${operationId}: ${line}`),
    );
    /** How far the snapshot is, on the page's channel and in Live Operations; a slice's run says its own. */
    const report = (percentage: number, done: number, total: number, step: string): void => {
      if (slice) return;
      sendOperationProgress(this.deps, operationId, percentage, done, total, step);
      live?.progress(percentage, done, total, step);
    };

    try {
      if (!slice && this.dmlTracker.isDuplicate(operationId)) {
        this.deps.log(`[WARN] Duplicate backup operation detected: ${operationId}`);
        return {
          error: new SentTwiceError(),
          retryable: false,
          context: failure,
        };
      }
      if (!slice) {
        this.dmlTracker.register(operationId, 'backup', 'insert', payload.objects.length);
      }

      const conn = await getJsforceConnection(
        payload.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      connection = conn;
      payload.onConnection?.(conn);
      // Asked once for the snapshot, of the first object with an encrypted field.
      const viewsEncrypted = viewsEncryptedDataOnce(
        async (soql) => (await conn.query<Record<string, unknown>>(soql)).records,
      );

      // A page is as many rows as the org's tier reads at a time: 2,000 on a
      // sandbox, 500 on production. It used to be how many rows of each
      // object a backup read at all: one taken before an Anonymize of a larger
      // object brought that many back, and the rest stayed masked for good.
      const org = this.deps.orgManager.getOrg(payload.orgId);
      const orgTier = resolveOrgTier(org?.orgType === 'Sandbox' || org?.orgType === 'Scratch');
      const pageSize = getQueryLimits(orgTier).defaultQueryLimit;

      const description = `Backup ${payload.objects.length} object(s)`;
      if (!slice) {
        sendOperationStarted(this.deps, operationId, 'dataops', description);

        // A snapshot reads one page after another, so the registry's abort —
        // the extension deactivating, the window closing, a cancel from Live
        // Operations, a pipeline run stopped — is honoured between two pages.
        // What the pages before wrote is then removed, so stopping leaves no
        // half-saved backup behind.
        this.deps.infraServices?.backgroundRegistry?.register(
          operationId,
          'dataops',
          description,
          new Promise<void>((resolve, reject) => {
            settleBackup = (error) => {
              if (error === undefined) resolve();
              else reject(error instanceof Error ? error : new Error(String(error)));
            };
          }),
          stop,
        );
        live = listLive(
          this.liveTracker,
          operationId,
          'dataops',
          description,
          payload.objects.length,
        );
      }

      for (const objectApiName of payload.objects) {
        if (stop.signal.aborted) {
          throw new BackupCancelledError();
        }
        const safeObj = sanitizeSoqlObjectName(objectApiName);
        failure.objectName = safeObj;
        const where = payload.wheres?.get(safeObj);
        const read: BackupObjectRead = {
          objectApiName,
          recordCount: 0,
          truncated: false,
          ...(where !== undefined ? { where } : {}),
        };
        reading = read;
        const archived = archivedReadOf(safeObj, {
          everyField: payload.fields === undefined,
          scanAll: payload.scanAll?.has(safeObj) === true,
          slice: slice !== undefined,
        });
        await this.readIntoBackup(
          conn,
          safeObj,
          read,
          writer,
          {
            pageSize,
            cap: slice?.size ?? cap,
            select: payload.fields?.get(safeObj),
            where,
            scanAll: archived === 'with',
            ...(archived === 'after' ? { archivedAfter: true } : {}),
            ...(payload.origin === 'checkpoint' ? { stamp: CHECKPOINT_STAMP } : {}),
            whole: payload.failWhenTruncated === true || slice !== undefined,
            viewsEncrypted,
            ...(slice
              ? {
                  slice: {
                    bounds: slice.bounds,
                    size: slice.size,
                    ...(slice.skip ? { skip: slice.skip } : {}),
                  },
                  onRequest: slice.onRequest,
                }
              : {}),
          },
          stop.signal,
          () => {
            // Between two pages of a large object: how far into it the read is.
            const target = Math.max(1, Math.min(read.orgCount ?? cap, cap));
            report(
              Math.round(
                ((taken.length + read.recordCount / target) / payload.objects.length) * 100,
              ),
              taken.length,
              payload.objects.length,
              `Reading ${objectApiName} (${read.recordCount} of ${target} records)`,
            );
          },
        );
        reading = undefined;
        taken.push(read);

        // A snapshot that stopped at the cap is still a snapshot, and taking
        // it is still better than taking none — but it is not the thing the
        // user thinks they have. Said here, carried in the metadata below, and
        // read back by the listing and the coverage check, so it is still true
        // tomorrow.
        if (read.stoppedAt === 'cap') {
          this.deps.log(
            `[WARN] backup of ${safeObj} stopped at the cap of ${cap} record(s): the object holds ` +
              `${read.orgCount ?? 'more'}.`,
          );
        }
        for (const words of slice ? [] : notesWords([read])) {
          this.deps.log(`[INFO] backup ${operationId}: ${words}`);
        }

        report(
          Math.round((taken.length / payload.objects.length) * 100),
          taken.length,
          payload.objects.length,
          `Exported ${objectApiName} (${read.recordCount} records)`,
        );
      }

      // Which org the records were read from: a restore compares it with the
      // org it would write to, which a sandbox refresh replaces behind the
      // same registered id. A slice's set keeps it once, for all its slices.
      const organizationId = slice ? undefined : await this.organizationIdOf(conn);
      const readAs = stop.signal.aborted ? undefined : await readAsOf(conn);

      // And once more before anything is saved, who it read the org as asked
      // only of a snapshot no cancel stopped yet: one that came while the last
      // object was read was honoured by nothing, and the snapshot of a single
      // object was saved and called taken, after Live Operations had said so.
      if (stop.signal.aborted) {
        throw new BackupCancelledError();
      }

      const backupMeta = this.saveBackupMeta(
        {
          operationId,
          orgId: payload.orgId,
          organizationId,
          cap: slice?.size ?? cap,
          ...(payload.origin ? { origin: payload.origin } : {}),
          ...(payload.masking ? { masking: payload.masking } : {}),
          ...(readAs ? { readAs } : {}),
          ...(slice
            ? {
                origin: 'slice' as const,
                setId: slice.setId,
                slice: {
                  index: slice.index,
                  ...(slice.bounds.afterId !== undefined ? { afterId: slice.bounds.afterId } : {}),
                  ...(taken[0]?.lastId !== undefined ? { lastId: taken[0].lastId } : {}),
                  size: slice.size,
                },
              }
            : {}),
        },
        taken,
        writer,
        false,
      );
      if (slice) {
        return {
          operationId,
          objects: taken,
          totalRecords: backupMeta.totalRecords,
          partial: false,
          timestamp: backupMeta.timestamp,
        };
      }

      // `sandforge.backup.maxCount` retention: prune oldest backups for this
      // org. Housekeeping, and it runs after the snapshot is written — so a
      // failure in it must not be reported as a failed backup. Told the
      // snapshot failed, a user takes it again or, worse, carries on without
      // the one they already have; the records are on disk either way and the
      // listing finds them. Only the pruning is lost, and it retries on the
      // next backup of this org.
      await this.pruneAfterBackup(payload.orgId);

      sendOperationCompleted(this.deps, operationId, {
        objects: taken.map((r) => ({
          objectApiName: r.objectApiName,
          recordCount: r.recordCount,
        })),
        totalRecords: backupMeta.totalRecords,
        ...(backupMeta.partial ? { status: 'partial' } : {}),
      });
      this.dmlTracker.markCompleted(operationId);
      if (backupMeta.partial) live?.partial({ records: backupMeta.totalRecords });
      else live?.complete({ records: backupMeta.totalRecords });

      return {
        operationId,
        objects: taken,
        totalRecords: backupMeta.totalRecords,
        partial: backupMeta.partial,
        timestamp: backupMeta.timestamp,
        ...(readAs ? { readAs } : {}),
      };
    } catch (err: unknown) {
      if (!slice) this.dmlTracker.markFailed(operationId);
      // Only a stop at the cancel is one. Read off the signal, a query the org
      // refused while a cancel was pending made a cancelled snapshot: the
      // activity feed listed it cancelled, and a pipeline's Backup step ended
      // cancelled rather than failed, and was not tried again.
      const cancelled = err instanceof BackupCancelledError;
      // A read the org failed part-way keeps what it read, said to be partial;
      // a cancel, or a page the disk did not take whole, keeps nothing, and
      // neither does a snapshot that holds every row or none.
      const kept =
        cancelled ||
        err instanceof BackupWriteError ||
        payload.failWhenTruncated === true ||
        slice !== undefined
          ? undefined
          : await this.keepFailedBackup(
              {
                operationId,
                orgId: payload.orgId,
                cap,
                ...(payload.origin ? { origin: payload.origin } : {}),
              },
              connection,
              { taken, reading, planned: payload.objects },
              writer,
              readAsOf,
            );
      if (kept === undefined) {
        await writer.discard().catch((discardErr: unknown) => {
          this.deps.log(
            `[WARN] backup ${operationId}: what it wrote before it stopped was not deleted: ` +
              extractErrorMessage(discardErr),
          );
        });
      }
      const reported =
        kept === undefined
          ? err
          : new Error(
              `${extractErrorMessage(err)} — the backup keeps the ${kept.totalRecords} record(s) ` +
                `read before it stopped, listed as partial: ${backupShortfall(kept.objects)}.`,
            );
      backupError = reported;
      // Stopped through the run's signal rather than from Live Operations, the
      // snapshot is still listed as running there, and the error it settles
      // with below would list it as failed.
      if (cancelled && !slice) this.deps.infraServices?.backgroundRegistry?.abort(operationId);
      if (cancelled) live?.cancel();
      else live?.fail(extractErrorMessage(reported));
      const retryable = !(err instanceof BackupNotWholeError) || err.retryable;
      return { error: reported, retryable, context: failure, cancelled };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      settleBackup(backupError);
      if (!slice) this.activeOrgOperations.delete(lockKey);
      this.unlisted.end(operationId);
    }
  }

  /**
   * The most rows of one object a backup reads: `sandforge.backup.maxRecordsPerObject`,
   * held within the bounds its manifest gives it, which the Settings editor
   * enforces and a hand-edited settings file does not.
   */
  private backupCap(): number {
    return backupCapOf(
      this.deps.services?.getSandforgeSetting?.('backup.maxRecordsPerObject', BACKUP_CAP_DEFAULT),
    );
  }

  /**
   * What masks an object past the rows a masking's snapshot holds, in the
   * words of whoever reads the refusal: slices of that many rows, each backed
   * up just before it is masked — the command line's `--slices`, the
   * confirmation's box on the page —, or, under the most a snapshot holds,
   * the cap raised. A pipeline's step masks no slices, and names the panel
   * and the command line. It named the editor's setting on a command line,
   * and offered to raise it past what it can be raised to.
   *
   * @param work - The run's objects, counted.
   * @param voice - Whose words: the page's, a pipeline step's, the command line's otherwise.
   */
  private snapshotCapWay(work: readonly MaskingWork[], voice?: DataOpsVoice): string {
    const cap = this.backupCap();
    const beyond = work.filter((w) => w.tally.total > cap);
    const named =
      beyond.length > 0 ? beyond.map((w) => w.tally.objectApiName).join(', ') : 'the object';
    const slices = beyond.reduce((most, w) => Math.max(most, slicesFor(w.tally.total, cap)), 1);
    // Raising the cap helps only an object the most a snapshot holds would hold.
    const raisable = cap < BACKUP_CAP_MAX && beyond.every((w) => w.tally.total <= BACKUP_CAP_MAX);
    if (voice === 'step') {
      return (
        `A pipeline's step masks no slices: mask ${named} from the DataOps panel, in slices ` +
        'each backed up just before it is masked, or with sandforge dataops anonymize --slices.'
      );
    }
    if (voice === undefined && this.onCommandLine) {
      return (
        `Give --slices to mask ${named} in ${slices} slices, each with its own snapshot (the ` +
        'same line with --dry-run shows the plan)' +
        (raisable ? `, --max-records up to ${BACKUP_CAP_MAX} (this run held ${cap})` : '') +
        ', or narrow the run with --where.'
      );
    }
    return (
      `Tick "Mask in slices" in the confirmation: ${named} is then masked in ${slices} slices, ` +
      'each backed up just before it is masked' +
      (raisable
        ? `; or raise sandforge.backup.maxRecordsPerObject in Settings (this run held ${cap}, ` +
          '1,000,000 at most)'
        : '') +
      '.'
    );
  }

  /**
   * Where a snapshot's records go as pages arrive: the backup files once
   * composition gave the handler their store; otherwise the config store, in
   * one entry per object written with the metadata, as before the files.
   *
   * @param operationId - The snapshot's id, its files' and entries' key.
   */
  private backupWriter(operationId: string): BackupWriter {
    const store = this.backupRecords;
    if (store) {
      const begun = new Set<string>();
      return {
        begin: async (objectApiName) => {
          begun.add(objectApiName);
          await store.begin(operationId, objectApiName).catch((err: unknown) => {
            throw new BackupWriteError(err);
          });
        },
        append: async (objectApiName, records) => {
          await store.append(operationId, objectApiName, records).catch((err: unknown) => {
            throw new BackupWriteError(err);
          });
        },
        keep: () => undefined,
        discard: async () => {
          for (const objectApiName of begun) await store.delete(operationId, objectApiName);
        },
      };
    }
    const held = new Map<string, BackupRecord[]>();
    return {
      begin: async (objectApiName) => {
        held.set(objectApiName, []);
      },
      append: async (objectApiName, records) => {
        held.get(objectApiName)?.push(...records);
      },
      keep: () => {
        for (const [objectApiName, records] of held) {
          this.deps.configStore.set(`backup:${operationId}:${objectApiName}`, records, 'backups');
        }
      },
      discard: async () => {
        held.clear();
      },
    };
  }

  /**
   * Read one object into a snapshot, page after page to its last row or to
   * the cap, each page written before the next is asked for: the snapshot
   * holds one page in memory, whatever the object's size.
   *
   * One statement, its pages followed by `nextRecordsUrl`, each as large as
   * the org's tier reads (`Sforce-Query-Options: batchSize`). Its first answer
   * says how many rows the object holds, which the snapshot records beside
   * the rows it read. Reaching the cap, it stops with the rows past it unread
   * and records why.
   *
   * Every snapshot holds each row of a wide object to one write
   * (`readOtherColumnsAtOneStamp`), by the record's `SystemModstamp` when it
   * reads that field: every field of an object that has one, or the fields
   * of a checkpoint, which always keeps it. A checkpoint's snapshot reads its
   * Tasks and Events through the recycle bin, kept to the live rows, and,
   * holding every row or none, fails where it would hold fewer, rather than
   * stop.
   *
   * @param read - The object as read so far, updated page by page, so that a
   *   read that fails part-way still says how many rows it wrote.
   * @param limits - The rows a page reads and the most the snapshot takes;
   *   and, for a masking run's snapshot, the fields read — every field
   *   otherwise — and the rows its filter holds it to; for a checkpoint's,
   *   whether it reads through the recycle bin (`scanAll`), the stamp every
   *   group of a wide read carries whatever the fields, and whether it holds
   *   every row or none (`whole`). For a slice of a set, its bounds and its
   *   size: the slice reads the first rows past its start by Id, as many as
   *   it holds (`sliceStatement`), and ends with the last one it wrote,
   *   whatever the org says of the rows past it — those are the next
   *   slice's; rows `skip` names, held by a slice before, are left out.
   * @param onPage - Called between two pages, once more are to come.
   * @throws {BackupCancelledError} At a cancel, between two pages.
   * @throws {BackupNotWholeError} For a read that holds every row or none,
   *   where it would hold fewer.
   */
  private async readIntoBackup(
    conn: Connection,
    safeObj: string,
    read: BackupObjectRead,
    writer: BackupWriter,
    limits: {
      pageSize: number;
      cap: number;
      select?: string;
      where?: string;
      scanAll?: boolean;
      /** Whether the archived rows are read once the live ones are, into the room they leave. */
      archivedAfter?: boolean;
      /** Of those archived rows: the object's file is begun, and their count adds to the live one. */
      afterLive?: boolean;
      stamp?: string;
      whole?: boolean;
      /** Whether the user reads encrypted fields in clear: asked of an object that has one. */
      viewsEncrypted?: () => Promise<boolean>;
      /** Of a slice: its bounds, its size, and the rows held by a slice before. */
      slice?: { bounds: SliceBounds; size: number; skip?: (row: BackupRecord) => boolean };
      /** Told of each request the read sends. */
      onRequest?: () => void;
    },
    stop: AbortSignal,
    onPage: () => void,
  ): Promise<void> {
    const scanAll = limits.scanAll === true;
    const counted = (): void => limits.onRequest?.();
    const options: QueryOptions = {
      headers: { 'Sforce-Query-Options': `batchSize=${limits.pageSize}` },
      maxFetch: 10_000,
      autoFetch: false,
      scanAll,
      responseTarget: 'QueryResult',
    };
    let select = limits.select;
    if (select === undefined) {
      const every = await fieldsToBackUp(
        (await conn.describe(safeObj)).fields,
        limits.viewsEncrypted,
      );
      select = every.select;
      addNotes(read, every);
    }
    // Read through the recycle bin, a statement keeps to the live rows: the
    // archived activities a plain query leaves out, not the deleted ones.
    const where = scanAll ? liveRowsOf(limits.where) : limits.where;
    const slice = limits.slice;
    const soql = slice
      ? sliceStatement(safeObj, select, where, slice.bounds, slice.size)
      : `SELECT ${select} FROM ${safeObj}${rowsOfTheRun(where, undefined)}`;
    // An object of hundreds of fields named them all in one statement, which
    // its URL made too long for the org (414 or 431): the backup failed before its
    // first row. Its fields are read in column groups, the first page by
    // page, each page given the others by its ids before it is written.
    // Every group carries the record's stamp when the statement names it, as
    // a read of every field of an object that has one does: merged as they
    // were read, a record saved between two groups was kept with the values
    // of two saves, which a restore wrote back as one, and a record deleted
    // between them was kept with the first group's columns alone.
    const stamp = limits.stamp ?? oneStampOf(soql)?.stamp;
    const wide = wideStatement(soql, stamp === undefined ? undefined : ['Id', stamp]);
    const byIds =
      scanAll || limits.whole === true
        ? (statement: string) => {
            counted();
            return everyRow(conn, statement, scanAll, safeObj);
          }
        : (statement: string) => {
            counted();
            return queryAll(conn, statement);
          };
    const reads = articleReads(conn);
    let page: QueryResult<BackupRecord> = await reads.query<BackupRecord>(
      wide?.first ?? soql,
      options,
    );
    counted();
    checkApiLimits(conn.limitInfo, `dataops:backup query ${safeObj}`);
    // A slice's statement ends at its LIMIT: what the org says it holds is
    // the slice's, never the object's, and the rows past it are the next one's.
    const before = limits.afterLive === true ? read.orgCount : 0;
    if (!slice && before !== undefined && Number.isInteger(page.totalSize)) {
      read.orgCount = before + page.totalSize;
    }
    if (
      !slice &&
      limits.whole === true &&
      read.orgCount !== undefined &&
      read.orgCount > limits.cap
    ) {
      throw pastTheCap(safeObj, read.orgCount, limits.cap);
    }
    if (limits.afterLive !== true) await writer.begin(read.objectApiName);
    for (;;) {
      const room = limits.cap - read.recordCount;
      const cut = page.records.length > room;
      const taken = cut ? page.records.slice(0, room) : page.records;
      let rows = taken;
      if (wide && stamp !== undefined) {
        rows = await readOtherColumnsAtOneStamp(taken, wide, byIds, {
          stamp,
          ...(scanAll ? { idsWhere: LIVE_ROWS } : {}),
        });
      } else if (wide) {
        await readOtherColumns(taken, wide, byIds);
      }
      const next = !page.done ? page.nextRecordsUrl : undefined;
      if (limits.whole === true && !page.done && next === undefined) {
        throw new BackupNotWholeError(
          endedBeforeDone(safeObj, read.recordCount + rows.length),
          true,
        );
      }
      const truncated = cut || (next !== undefined && read.recordCount + rows.length >= limits.cap);
      if (slice) {
        // The slice ends at the last row it holds: the rows the org has past
        // it, read or not, are the next slice's, which starts past that row.
        const last = rows.at(-1)?.Id;
        if (typeof last === 'string') read.lastId = last;
        const kept = slice.skip ? rows.filter((row) => !slice.skip?.(row)) : rows;
        await writer.append(read.objectApiName, kept);
        countRows(read, kept);
        // Rows left out still count towards the slice's size: what it read.
        read.readCount = (read.readCount ?? 0) + rows.length;
        if (truncated || next === undefined) return;
        onPage();
        if (stop.aborted) throw new BackupCancelledError();
        page = await reads.queryMore<BackupRecord>(next, options);
        counted();
        checkApiLimits(conn.limitInfo, `dataops:backup query ${safeObj}`);
        continue;
      }
      if (truncated && limits.whole === true) {
        throw pastTheCap(safeObj, read.orgCount, limits.cap);
      }
      await writer.append(read.objectApiName, rows);
      countRows(read, rows);
      if (truncated) {
        read.truncated = true;
        read.stoppedAt = 'cap';
        return;
      }
      if (next === undefined) {
        if (limits.archivedAfter !== true) return;
        // The archived rows then, into the room the live ones left.
        const archived = { ...limits, select, where: archivedRowsOf(limits.where) };
        return this.readIntoBackup(
          conn,
          safeObj,
          read,
          writer,
          { ...archived, scanAll: true, archivedAfter: false, afterLive: true },
          stop,
          onPage,
        );
      }
      onPage();
      if (stop.aborted) throw new BackupCancelledError();
      page = await reads.queryMore<BackupRecord>(next, options);
      counted();
      checkApiLimits(conn.limitInfo, `dataops:backup query ${safeObj}`);
    }
  }

  /**
   * Write a snapshot's metadata, the one entry the listing, the coverage
   * check and a restore read, then keep its records.
   *
   * @param failed - Whether the read failed part-way: the backup keeps the
   *   rows read before, and says so.
   * @returns The metadata written.
   */
  private saveBackupMeta(
    backup: {
      operationId: string;
      orgId: string;
      organizationId?: string;
      cap: number;
      origin?: 'checkpoint' | 'slice';
      setId?: string;
      slice?: BackupMeta['slice'];
      masking?: MaskingOfSnapshot;
      readAs?: ReadAs;
    },
    objects: readonly BackupObjectRead[],
    writer: BackupWriter,
    failed: boolean,
  ): BackupMeta & { partial: boolean; timestamp: string; totalRecords: number } {
    const backupMeta = {
      operationId: backup.operationId,
      orgId: backup.orgId,
      ...(backup.organizationId !== undefined ? { organizationId: backup.organizationId } : {}),
      ...(backup.readAs !== undefined ? { readAs: backup.readAs } : {}),
      ...(backup.origin !== undefined ? { origin: backup.origin } : {}),
      ...(backup.setId !== undefined ? { setId: backup.setId } : {}),
      ...(backup.slice !== undefined ? { slice: backup.slice } : {}),
      ...(backup.masking !== undefined ? { masking: backup.masking } : {}),
      objects: objects.map(heldOf),
      // True when any object stopped short, or was never reached, so the
      // listing can say so without reading every object of every snapshot.
      partial: objects.some((r) => r.truncated),
      ...(failed ? { status: 'failed' as const } : {}),
      cap: backup.cap,
      readFrom: writer.readFrom,
      timestamp: new Date().toISOString(),
      totalRecords: objects.reduce((sum, r) => sum + r.recordCount, 0),
    };
    this.deps.configStore.set(`backup:${backup.operationId}`, backupMeta, 'backups');
    // Record payloads go to a file, not globalState: VSCode re-serializes
    // that memento in full on every write, so megabytes of backup made every
    // unrelated setting save pay for them.
    writer.keep();
    return backupMeta;
  }

  /**
   * Keep a snapshot whose read the org failed part-way, as far as it got:
   * the objects read whole, the one it failed on with the rows it wrote, and
   * every object it was to read and never reached, with none — listed as
   * partial and failed, so that neither the listing nor a restore takes it
   * for the org's data. Nothing is kept when no row was written.
   *
   * A backup that failed between two objects was kept as failed and not
   * partial, and the objects after the failure were in no list: the Backup
   * and Restore tabs, and a restore's warning, named none of them.
   *
   * @param read - The objects read whole, the one being read when it failed,
   *   and every object the backup was to read, in its order.
   * @param readAsOf - Who the backup read the org as, read once it has rows to keep.
   * @returns The metadata written, or undefined when nothing was kept.
   */
  private async keepFailedBackup(
    backup: { operationId: string; orgId: string; cap: number; origin?: 'checkpoint' },
    conn: Connection | undefined,
    read: {
      taken: readonly BackupObjectRead[];
      reading: BackupObjectRead | undefined;
      planned: readonly string[];
    },
    writer: BackupWriter,
    readAsOf: (conn: Connection | undefined) => Promise<ReadAs | undefined>,
  ): Promise<(BackupMeta & { objects: BackupObjectRead[]; totalRecords: number }) | undefined> {
    const { taken, reading } = read;
    const reached = reading
      ? [...taken, { ...reading, truncated: true, stoppedAt: 'failure' as const }]
      : [...taken];
    const seen = new Set(reached.map((o) => o.objectApiName.toLowerCase()));
    const notReached = read.planned
      .filter((objectApiName) => !seen.has(objectApiName.toLowerCase()))
      .map((objectApiName): BackupObjectRead => ({
        objectApiName,
        recordCount: 0,
        truncated: true,
        stoppedAt: 'not_reached',
      }));
    const objects = [...reached, ...notReached];
    if (objects.every((o) => o.recordCount === 0)) return undefined;
    try {
      const organizationId = conn ? await this.organizationIdOf(conn) : undefined;
      const saved = { ...backup, organizationId, readAs: await readAsOf(conn) };
      const meta = this.saveBackupMeta(saved, objects, writer, true);
      await this.pruneAfterBackup(backup.orgId);
      return { ...meta, objects };
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] backup ${backup.operationId}: the rows read before it failed were not kept: ` +
          extractErrorMessage(err),
      );
      // Its metadata may be written already: without its records, a listed
      // backup would restore nothing and say it had.
      try {
        this.deps.configStore.delete(`backup:${backup.operationId}`);
      } catch {
        // Not written, or the store refuses: either way nothing is listed.
      }
      return undefined;
    }
  }

  /**
   * Remove the backups taken more than `sandforge.backup.maxAgeDays` days ago,
   * every org's, the files of their records with them; 0 keeps them all. A
   * backup of an org a backup or a restore is running on is left for the next
   * sweep, and one whose time is not known is kept.
   *
   * Run with the sweep of files left without metadata: as the extension
   * starts, and after each backup's retention. Housekeeping: a failure is
   * logged, never reported.
   */
  private async expireBackups(now: number): Promise<void> {
    const days = backupMaxAgeDays(this.deps.services);
    if (days <= 0) return;
    const takenBefore = now - days * DAY_MS;
    const removed = this.backupRecords?.readOnly ? 'A run would delete' : 'Deleted';
    try {
      const since = this.retentionSince(now);
      for (const key of this.backupMetaKeys()) {
        const meta = this.deps.configStore.get<BackupMeta>(key);
        const taken = Date.parse(meta?.timestamp ?? '');
        if (!Number.isFinite(taken) || taken >= takenBefore) continue;
        if (taken < since) continue;
        // A checkpoint's snapshot lives as long as its checkpoint, which may
        // be kept until its owner deletes it. A slice goes with its set, below.
        if (meta?.origin === 'checkpoint' || meta?.origin === 'slice') continue;
        if (meta?.orgId !== undefined && this.backupBusy(meta.orgId)) continue;
        await this.removeBackup(key);
        // A Sync run's is named: what that run wrote over is no longer put
        // back by its removal, whose card says so from now on.
        const ofRun =
          meta?.origin === 'sync'
            ? ` — the values the Sync run ${meta.runId ?? '(unknown)'} wrote over, which ` +
              'the removal of that run no longer puts back'
            : '';
        this.deps.log(
          `[INFO] ${removed} backup ${key}: taken more than ${days} day(s) ago${ofRun}`,
        );
        this.expiryListener?.({
          operationId: key.slice('backup:'.length),
          days,
          ...(meta?.timestamp !== undefined ? { takenAt: meta.timestamp } : {}),
          ...(meta?.origin === 'sync' ? { syncRunId: meta.runId ?? '' } : {}),
        });
      }
      // A set of slices goes whole, by when it last moved: its slices, its
      // manifest and its key together. One left open goes too — the
      // retention keeps people's values no longer than it says — and its
      // run is over: the next resume says there is nothing to resume.
      for (const set of this.sliceSets.list()) {
        const moved = Date.parse(set.lastActivityAt);
        if (!Number.isFinite(moved) || moved >= takenBefore || moved < since) continue;
        if (this.backupBusy(set.orgId)) continue;
        await this.removeSliceSet(set);
        this.deps.log(
          `[INFO] ${removed} set of slices ${set.setId}: last moved more than ${days} day(s) ago` +
            (set.state === 'open' ? ', its run left open and now over' : ''),
        );
        this.expiryListener?.({ operationId: set.setId, days, takenAt: set.startedAt });
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the backups past their age were not deleted: ${extractErrorMessage(err)}`,
      );
    }
  }

  /**
   * Remove a set of slices: each slice's snapshot and the ids the org
   * refused beside it, then the manifest, the key, and the checkpoint of a
   * masking run left open.
   */
  private async removeSliceSet(set: BackupSet): Promise<void> {
    for (const entry of set.objects) {
      for (const slice of entry.slices) {
        await this.removeBackup(`backup:${slice.snapshotId}`);
        const side = refusedSideOf(entry.objectApiName);
        const refused = await this.backupRecords?.delete(slice.snapshotId, side);
        if (refused === 'left') this.unlisted.note(slice.snapshotId);
      }
    }
    this.sliceSets.delete(set.setId);
    if (set.kind === 'masking' && set.state === 'open' && set.templateId !== undefined) {
      const { orgId, templateId, setId } = set;
      new MaskingCheckpointStore(this.deps.configStore).clearSet({ orgId, templateId, setId });
    }
    await this.runKeys?.delete(set.setId).catch((err: unknown) => {
      this.deps.log(
        `[WARN] the key of set ${set.setId} was not deleted: ${extractErrorMessage(err)}`,
      );
    });
  }

  /**
   * When the retention first ran here, written the first time it runs: the
   * retention takes only the backups taken since.
   */
  private retentionSince(now: number): number {
    const kept = Date.parse(this.deps.configStore.get<string>(BACKUP_RETENTION_SINCE_KEY) ?? '');
    if (Number.isFinite(kept)) return kept;
    this.deps.configStore.set(BACKUP_RETENTION_SINCE_KEY, new Date(now).toISOString());
    return now;
  }

  /** The metadata keys of every backup kept: `backup:<id>`, never `backup:<id>:<object>`. */
  private backupMetaKeys(): string[] {
    return this.deps.configStore
      .getKeysByPrefix('backup:')
      .filter((key) => !key.slice('backup:'.length).includes(':'));
  }

  /** Whether a backup or a restore of the org is running in this window. */
  private backupBusy(orgId: string): boolean {
    return this.activeOrgOperations.has(`backup:${orgId}`);
  }

  /**
   * Remove one backup: its record files, or its records in the config store,
   * as backups were kept before the files; then its metadata. A file that was
   * not removed here, or was not found here, is noted first: the sweep looks
   * for it from then on.
   *
   * @param metaKey - Its metadata key, `backup:<operationId>`.
   */
  private async removeBackup(metaKey: string): Promise<void> {
    const meta = this.deps.configStore.get<{ objects?: Array<{ objectApiName: string }> }>(metaKey);
    const objects = meta?.objects ?? [];
    const operationId = metaKey.slice('backup:'.length);
    let whole = true;
    for (const obj of objects) {
      const inList = this.deps.configStore.delete(`${metaKey}:${obj.objectApiName}`);
      const removed = await this.backupRecords?.delete(operationId, obj.objectApiName);
      if (!inList && removed !== 'removed') whole = false;
    }
    if (!whole) this.unlisted.note(operationId);
    this.deps.configStore.delete(metaKey);
  }

  /**
   * `backup:delete`: delete the backups of an org the page names, or every one
   * of them. Nothing in the panel deleted one: a backup taken before a
   * masking run or a person's erasure kept their values in clear on this
   * machine until ten newer ones pushed it out, and outlived the org's
   * disconnection. Refused while a backup or a restore of the org runs, which
   * reads or writes the files it would delete.
   */
  private async handleBackupDelete(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsBackupDeletePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    if (this.backupBusy(parsed.orgId)) {
      sendHandlerError(
        this.deps,
        'backup:delete',
        'dataops:error',
        msg,
        new Error(
          this.busyMessage(
            parsed.orgId,
            `A backup or rollback operation is already running for org ${parsed.orgId}. ` +
              'Delete its backups once it has ended.',
          ),
        ),
        { code: BACKUP_BUSY },
      );
      return;
    }
    const named = parsed.operationIds ? new Set(parsed.operationIds) : undefined;
    // A slice is deleted with its set, which holds the way back of each of
    // its slices: deleted alone, it would leave a set that restores part of
    // what its run masked, and says it restores it all.
    for (const operationId of named ?? []) {
      const meta = this.deps.configStore.get<BackupMeta>(`backup:${operationId}`);
      if (meta?.origin !== 'slice' || meta.orgId !== parsed.orgId) continue;
      sendHandlerError(
        this.deps,
        'backup:delete',
        'dataops:error',
        msg,
        new Error(
          `Backup ${operationId} is slice ${meta.slice?.index ?? '?'} of set ${meta.setId ?? '?'}: ` +
            'a slice is deleted with its set, which holds the way back of every slice. Delete ' +
            `set ${meta.setId ?? '?'} to delete it. Nothing was deleted.`,
        ),
        { code: SLICE_REFUSAL.deleteAlone },
      );
      return;
    }
    const deleted: string[] = [];
    try {
      for (const key of this.backupMetaKeys()) {
        const meta = this.deps.configStore.get<BackupMeta>(key);
        if (meta?.orgId !== parsed.orgId) continue;
        if (meta.origin === 'slice') continue;
        const operationId = meta.operationId ?? key.slice('backup:'.length);
        if (named && !named.has(operationId)) continue;
        await this.removeBackup(key);
        deleted.push(operationId);
      }
      for (const set of this.sliceSets.list(parsed.orgId)) {
        if (named && !named.has(set.setId)) continue;
        await this.removeSliceSet(set);
        deleted.push(set.setId);
      }
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'backup:delete', 'dataops:error', msg, err);
      return;
    }
    this.deps.log(`[INFO] Deleted ${deleted.length} backup(s) of org ${parsed.orgId}`);
    const response = buildResponse(this.deps, msg, 'backup:delete:result', {
      orgId: parsed.orgId,
      deleted,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} deleted=${deleted.length}`);
  }

  /** Prune the org's backups past the retention, logging rather than failing a backup kept. */
  private async pruneAfterBackup(orgId: string): Promise<void> {
    try {
      await this.pruneBackups(orgId);
    } catch (pruneErr: unknown) {
      this.deps.log(
        `[WARN] backup retention failed after the snapshot was written: ${extractErrorMessage(pruneErr)}`,
      );
    }
    void this.sweepBackupFiles();
  }

  /**
   * Enforce the `sandforge.backup.maxCount` retention policy for an org:
   * oldest backups (by meta timestamp) beyond the cap are deleted, including
   * their per-object record payloads.
   */
  /**
   * Answer `backup:list` with the backups persisted for one org.
   *
   * The DataOps page has always listened on `backup:list:result`, but the
   * request type was declared in no Zod member, so the broker rejected the
   * message before any handler saw it: the list was permanently empty, the KPI
   * row read 0, Restore had nothing to select, and the query eventually timed
   * out into an error banner.
   *
   * Key partitioning mirrors pruneBackups: meta keys are `backup:<operationId>`,
   * record keys are `backup:<operationId>:<objectApiName>`.
   */
  private async handleBackupList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsBackupListPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;

    // The erasures kept for the org, read once: each backup and set says
    // those its restore would undo, which its question then asks about.
    const known = dataChangeOrgOfRegistry(this.deps, parsed.orgId);
    const erasures = await erasuresOf([known.registered, known.refreshed]).catch((err: unknown) => {
      this.deps.log(
        `[WARN] backup:list: the erasures kept for ${parsed.orgId} were not read: ` +
          extractErrorMessage(err),
      );
      return [];
    });
    // Listed on every host, its records on the one where it was taken: said of each.
    const gone = await recordsGoneOf(this.deps.configStore, this.backupRecords);
    const backups: BackupSummary[] = [];
    for (const key of this.deps.configStore.getKeysByPrefix('backup:')) {
      if (key.slice('backup:'.length).includes(':')) continue;
      const meta = this.deps.configStore.get<BackupMeta>(key);
      if (!meta || meta.orgId !== parsed.orgId) continue;
      // A slice is listed with its set, one entry whatever its slices.
      if (meta.origin === 'slice') continue;
      backups.push({
        operationId: meta.operationId ?? key.slice('backup:'.length),
        orgId: meta.orgId,
        timestamp: meta.timestamp ?? '',
        totalRecords: meta.totalRecords ?? 0,
        // Byte size is not recorded at backup time; reporting 0 is honest,
        // where a computed guess would not be.
        totalSize: 0,
        // A meta record only exists once the backup has been written, so a
        // listed backup is a completed one — or one whose read failed
        // part-way, which keeps the rows read before and says it failed.
        status: meta.status === 'failed' ? 'failed' : 'completed',
        // Run for real, a backup of 1 220 contacts on a Developer Edition
        // read 500 and was listed as complete: the snapshot knew, the list
        // did not say.
        objectResults: (meta.objects ?? []).map(heldOf),
        ...(meta.partial ? { partial: true } : {}),
        // A Sync run's, which the Backups tab says: removing the run gives it back.
        ...(meta.origin === 'sync' ? { origin: 'sync' as const } : {}),
        // A masking run's, which the Backups tab offers to verify.
        ...maskingListedOf(key.slice('backup:'.length), meta),
        ...(meta.readAs ? { readAs: meta.readAs } : {}),
        ...notHereListed(gone.get(key.slice('backup:'.length))),
        ...erasedListedOf(
          erasures,
          meta.timestamp,
          (meta.objects ?? []).map((o) => o.objectApiName),
        ),
      });
    }
    // Newest first — the list is a history, and the most recent restore point
    // is the one a user reaches for.
    backups.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const sets = this.sliceSets
      .list(parsed.orgId)
      .map((set) => ({
        ...backupSetSummaryOf(set),
        ...slicesNotHereListed(slicesGoneOf(set, gone)),
        ...erasedListedOf(
          erasures,
          set.startedAt,
          set.objects.map((o) => o.objectApiName),
        ),
      }))
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));

    const response = buildResponse(this.deps, msg, 'backup:list:result', {
      backups,
      ...(sets.length > 0 ? { sets } : {}),
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} count=${backups.length}`);
  }

  /**
   * `dataops:copies`: what this machine keeps in clear of an org's records —
   * the panel's backups, the command line's snapshots, an environment's mask
   * snapshots, the checkpoints and their rewinds' journals — read from its
   * stores alone, no org asked. An erasure and a verified masking ask it for
   * the copies taken before them that hold the values they wrote over.
   */
  private async handleLocalCopies(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsCopiesPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    let found: LocalCopiesFound;
    // Every Organization Id the org was known by, as the Checkpoints page
    // lists its checkpoints by: what another org left under its alias is not its.
    const detector = this.deps.sandboxRefreshes;
    const refreshed = [
      detector?.organizationIdOf(parsed.orgId),
      ...(detector?.refreshesOf(parsed.orgId).map((one) => one.previousOrganizationId) ?? []),
    ].filter((id): id is string => id !== undefined);
    try {
      found = await readLocalCopies(
        orgNamesOf(parsed.orgId, this.deps.orgManager.getOrg(parsed.orgId), refreshed),
        {
          journalRoot: journalRootOf(),
          window: this.deps.configStore,
          windowFiles: this.backupRecords,
        },
        parsed.before,
        parsed.holding,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:copies', 'dataops:error', msg, err);
      return;
    }
    for (const place of found.unread) {
      this.deps.log(`[WARN] dataops:copies: ${place.folder} not read (${place.reason})`);
    }
    const response = buildResponse(this.deps, msg, 'dataops:copies:response', { ...found });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} count=${found.copies.length}`);
  }

  /**
   * Write one backup, records included, to a file the user picks, so it can
   * leave the machine.
   *
   * Nothing here touches the org: it reads what the backup kept and writes
   * it out {@link RESTORE_BATCH_SIZE} records at a time, as a restore reads
   * it. The document used to be built whole and posted to the page in one
   * message, which saved it as one file: every record of every object, up to
   * the cap of a million rows per object, held at once on both sides of the
   * bridge. The page now hears where the file went and the records written
   * per object, or that the dialog was dismissed.
   *
   * The document is the one the page saved (`sandforgeBackupVersion` 1):
   * the backup's id, org, time and record count, then each object's records
   * as an array, one record to a line.
   */
  private async handleBackupExport(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsBackupExportPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;

    const metaKey = `backup:${parsed.operationId}`;
    const meta = this.deps.configStore.get<{
      orgId?: string;
      timestamp?: string;
      totalRecords?: number;
      objects?: Array<{ objectApiName: string; recordCount: number }>;
    }>(metaKey);

    if (!meta || meta.orgId !== parsed.orgId) {
      sendHandlerError(
        this.deps,
        'backup:export',
        'dataops:error',
        msg,
        new Error(`Backup not found: ${parsed.operationId}`),
        { code: 'BACKUP_NOT_FOUND' },
      );
      return;
    }

    const gone = await recordsGoneRefusal(this.deps.configStore, this.backupRecords, {
      id: parsed.operationId,
      act: 'export',
      parts: (meta.objects ?? []).map((o) => ({ snapshotId: parsed.operationId, ...o })),
    });
    if (gone) {
      sendHandlerError(this.deps, msg.type, 'dataops:error', msg, gone, { code: gone.code });
      return;
    }

    const saved = await this.saveDialog.saveStream(
      `sandforge-backup-${parsed.operationId}.json`,
      (append) =>
        writeBackupDocument(parsed, meta, append, (object) =>
          this.backupBatches(parsed.operationId, object),
        ),
      ['json'],
    );
    answerBackupExport(this.deps, msg, parsed.operationId, saved);
  }

  /**
   * One object's records of a backup, {@link RESTORE_BATCH_SIZE} at a time,
   * wherever the backup keeps them: its file — one record to a line, or one
   * array for a backup taken before — or the config store, for a backup taken
   * before the files. Each pass over the answer reads them from the first.
   */
  private async backupBatches(
    operationId: string,
    objectApiName: string,
  ): Promise<AsyncIterable<BackupRecord[]>> {
    const fromFile = await this.backupRecords?.batches(
      operationId,
      objectApiName,
      RESTORE_BATCH_SIZE,
    );
    if (fromFile) return fromFile;
    const stored: unknown = this.deps.configStore.get(`backup:${operationId}:${objectApiName}`);
    const held = Array.isArray(stored) ? (stored as BackupRecord[]) : [];
    return {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < held.length; i += RESTORE_BATCH_SIZE) {
          yield held.slice(i, i + RESTORE_BATCH_SIZE);
        }
      },
    };
  }

  /**
   * The first record a restore of one object writes, read as the restore reads
   * them: merged by record for a Sync run's backup. None when it holds none.
   */
  private async firstBackupRecord(
    operationId: string,
    objectApiName: string,
    meta: Pick<BackupMeta, 'origin'>,
  ): Promise<BackupRecord | undefined> {
    const kept = await this.backupBatches(operationId, objectApiName);
    const batches = meta.origin === 'sync' ? mergedById(kept, RESTORE_BATCH_SIZE).batches : kept;
    for await (const batch of batches) {
      if (batch[0] !== undefined) return batch[0];
    }
    return undefined;
  }

  /** The masking runs of an org that stopped part way, for what puts records of it back. */
  runsPutBack(orgId: string): RunsPutBack {
    return runsPutBackOf({
      orgId,
      config: this.deps.configStore,
      journals: this.journals,
      templateRules: (id) => this.findTemplate(id)?.rules,
      ...(this.backupRecords ? { files: this.backupRecords } : {}),
    });
  }

  private async pruneBackups(orgId: string): Promise<void> {
    const maxCount = this.deps.services?.getSandforgeSetting?.('backup.maxCount', 10) ?? 10;
    const metas: Array<{ key: string; timestamp: string }> = [];
    for (const key of this.deps.configStore.getKeysByPrefix('backup:')) {
      // Meta keys are `backup:<operationId>`; record keys are
      // `backup:<operationId>:<objectApiName>` — skip the latter.
      const rest = key.slice('backup:'.length);
      if (rest.includes(':')) continue;
      const meta =
        this.deps.configStore.get<Pick<BackupMeta, 'orgId' | 'timestamp' | 'origin'>>(key);
      if (meta?.orgId !== orgId) continue;
      // What a Sync run wrote over is what its removal gives back: no number
      // of DataOps backups of the org pushes it out, only its age does.
      if (meta.origin === 'sync') continue;
      // A checkpoint's snapshot is no DataOps backup either, and its age is
      // the checkpoint's own.
      if (meta.origin === 'checkpoint') continue;
      // Nor is a slice: the snapshot of a set's eleventh slice took the way
      // back of its first. A set goes whole, with its age.
      if (meta.origin === 'slice') continue;
      metas.push({ key, timestamp: meta.timestamp ?? '' });
    }
    if (metas.length <= maxCount) return;
    metas.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    for (const { key } of metas.slice(0, metas.length - maxCount)) {
      await this.removeBackup(key);
      this.deps.log(`[INFO] Pruned backup ${key} (retention: ${maxCount} per org)`);
    }
  }

  /**
   * Refuse a write whose Production Guard is not there, on both channels the
   * page listens on — the same as a declined confirmation, with the code the
   * frozen load refuses with — and record it in the audit trail, as the
   * guard's own refusals are.
   *
   * @param refused - Says the refusal where the run answers: the page's `dataops:error`.
   */
  private refuseWithoutGuard(
    refused: MaskingReplies['refused'],
    operationId: string,
    failure: OperationFailureContext,
    run: WriteRun,
  ): void {
    recordWriteRun(this.deps, {
      ...run,
      outcome: 'stopped',
      source: undefined,
      code: PRODUCTION_GUARD_MISSING.code,
    });
    refused(new Error(PRODUCTION_GUARD_MISSING.message), { code: PRODUCTION_GUARD_MISSING.code });
    sendOperationFailed(this.deps, operationId, PRODUCTION_GUARD_MISSING.message, false, {
      context: failure,
      authored: true,
    });
  }

  private async handleRollback(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsRollbackPayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    const payload = parsed;
    // Deterministic ID from the message ID (see handleBackup).
    const rollbackOpId = msg.id;
    // Follows the object in progress (see handleBackup).
    const failure: OperationFailureContext = { module: 'dataops', operation: msg.type };

    const lockKey = `backup:${payload.orgId}`;
    if (this.activeOrgOperations.has(lockKey)) {
      const message = this.busyMessage(
        payload.orgId,
        `A backup or rollback operation is already running for org ${payload.orgId}. Please wait for it to complete.`,
      );
      this.deps.log(`[WARN] ${message}`);
      sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, new Error(message));
      sendOperationFailed(this.deps, rollbackOpId, message, false, {
        context: failure,
        authored: true,
      });
      return;
    }
    this.activeOrgOperations.add(lockKey);

    /** The restore as the audit trail records it, once the backup is found. */
    let run: WriteRun | undefined;
    /** Of a set of slices, the set: each slice it restores is noted in it. */
    let restoreSet: BackupSet | undefined;
    /** Per object, what the restore wrote so far. */
    const restored: AuditObjectCounts[] = [];
    const fromTheBin = new BackFromTheBin();
    /** Say how many records came back from the recycle bin, beside what else is said of the restore. */
    const sayBroughtBack = (): void => {
      if (fromTheBin.total === 0) return;
      const back = fromTheBin.words(0, 'records ');
      sendNotification(this.deps, 'info', 'Restore', back, fromTheBin.toNotify());
    };
    /**
     * True from the moment the restore is announced until its end is recorded:
     * it stops at the first object it may not write, and must still be recorded.
     */
    let unrecorded = false;
    /**
     * What stops the restore between two batches: the Cancel of its entry in
     * the registry, and Ctrl-C at the command line, which goes through it as
     * a masking run's does. Without one, the command line's handler of
     * Ctrl-C had nothing to stop, and the process died part way.
     */
    const stop = new AbortController();
    /** Settles the restore's entry in the registry, once it is listed. */
    let settleRestore: (error?: unknown) => void = () => {};
    /** Its entry in Live Operations, once it is listed. */
    let live: LiveRun | undefined;
    /** The lease of the mute it was asked for, held from its first write to its end. */
    let held: HeldMute | undefined;
    /**
     * What the duplicate rules of the objects it puts back write during it,
     * for the records it writes, as a masking's are watched: a restore writes
     * the values a rule matched on before the masking, and its question named
     * the rules without anything reading what they wrote.
     */
    let duplicatesWatch: DuplicatesWatch | undefined;
    /** What it tells the maskings left stopped of the records it brings back. */
    let comingBack: RestoreTelling | undefined;

    try {
      if (this.dmlTracker.isDuplicate(rollbackOpId)) {
        this.deps.log(`[WARN] Duplicate rollback operation detected: ${rollbackOpId}`);
        sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, new SentTwiceError());
        sendOperationFailed(this.deps, rollbackOpId, SENT_TWICE_MESSAGE, false, {
          context: failure,
          authored: true,
        });
        return;
      }
      this.dmlTracker.register(rollbackOpId, 'rollback', 'upsert', 0);

      const conn = await getJsforceConnection(
        payload.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );

      const describes = describedOnce(conn);
      const crudFlsGuard = new CrudFlsGuard(async (objectApiName: string) =>
        describeToObjectDescribe(await describes.describe(objectApiName)),
      );

      const backupKey = `backup:${payload.operationId}`;
      const keptMeta = this.deps.configStore.get<
        BackupMeta & { orgId: string; objects: BackupObjectHeld[]; totalRecords: number }
      >(backupKey);
      // A set of slices is restored as one backup whose parts are its slices,
      // each read from its own snapshot, in their order; a slice named alone,
      // as its set's slice.
      const asSet = restoreOfSet(payload, keptMeta, {
        sets: this.sliceSets,
        ways: () => this.words.ways(this.onCommandLine ? undefined : 'page'),
        rewriteAll: this.onCommandLine ? '--rewrite-all' : 'Write every row back',
      });
      if ('refused' in asSet) {
        sendHandlerError(
          this.deps,
          'dataops:rollback',
          'dataops:error',
          msg,
          new Error(asSet.refused.message),
          { code: asSet.refused.code },
        );
        sendOperationFailed(this.deps, rollbackOpId, asSet.refused.message, false, {
          context: failure,
          authored: true,
        });
        return;
      }
      restoreSet = asSet.set;
      const backupMeta: typeof keptMeta = asSet.meta ?? keptMeta;

      if (!backupMeta) {
        throw new Error(`No backup found for operation ${payload.operationId}. Cannot rollback.`);
      }
      /** What the restore reads, each from its own snapshot: a backup's objects, or a set's slices. */
      const parts: RestorePart[] =
        asSet.parts ??
        backupMeta.objects.map((o) => ({
          snapshotId: payload.operationId,
          objectApiName: o.objectApiName,
          recordCount: o.recordCount,
        }));

      // A backup belongs to the org it was taken from. Without this, the
      // records of org A could be poured into org B.
      if (backupMeta.orgId !== payload.orgId) {
        // What carries records from one org to another, named with the
        // orgs: the refusal said only what was refused.
        const from = orgDisplayName(
          this.deps.orgManager.getOrg(backupMeta.orgId),
          backupMeta.orgId,
        );
        const into = orgDisplayName(this.deps.orgManager.getOrg(payload.orgId), payload.orgId);
        throw new Error(
          `Backup ${payload.operationId} was taken from org ${backupMeta.orgId} and cannot be ` +
            `restored into org ${payload.orgId}. A restore writes back by record Id, and an Id ` +
            `belongs to the org that holds it: to bring these records from ${from} into ` +
            `${into}, copy them with Forge or Sync.`,
        );
      }

      // Before the org is read further, and before anything is asked: with
      // none of its records here, a restore wrote nothing and said "completed".
      const gone = await recordsGoneRefusal(this.deps.configStore, this.backupRecords, {
        id: payload.operationId,
        act: 'restore',
        parts,
        set: asSet.set,
        deleteLine: this.onCommandLine ? (id) => `sandforge backup --delete ${id}` : undefined,
      });
      if (gone) {
        sendHandlerError(this.deps, msg.type, 'dataops:error', msg, gone, { code: gone.code });
        sendOperationFailed(this.deps, rollbackOpId, gone.message, false, {
          context: failure,
          authored: true,
        });
        return;
      }

      run = {
        action: 'backup_restore',
        module: 'dataops',
        operationId: rollbackOpId,
        orgId: runOrgIdOf(payload.orgId, this.deps.orgManager),
        outcome: 'failure',
        // Named by when it was taken: the backup's own id says nothing to a reader.
        source: {
          origin: 'backup',
          label: backupMeta.timestamp?.slice(0, 16).replace('T', ' ') ?? payload.operationId,
        },
      };

      // Rollback writes records over live data — the same Production Guard as
      // every other write path applies (see handleAnonymize), and no write
      // without it.
      const guard = this.deps.infraServices?.productionGuard;
      if (!guard) {
        this.refuseWithoutGuard(
          (err, options) =>
            sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, err, options),
          rollbackOpId,
          failure,
          run,
        );
        return;
      }

      // Whether the user may upsert every object the backup holds, and the
      // business fields it kept of each, before anything is asked or written:
      // checked as the restore reached each object, a refusal stopped it with
      // the objects before it already restored, and named only that object.
      const denials: CrudFlsDenial[] = [];
      const checked = new Set<string>();
      for (const part of parts) {
        if (checked.has(part.objectApiName.toLowerCase())) continue;
        const first = await this.firstBackupRecord(part.snapshotId, part.objectApiName, backupMeta);
        if (first === undefined) continue;
        checked.add(part.objectApiName.toLowerCase());
        const safeObj = sanitizeSoqlObjectName(part.objectApiName);
        const crudCheck = await crudFlsGuard.checkCrudPermission(safeObj, 'upsert');
        if (!crudCheck.allowed) {
          denials.push({ objectApiName: safeObj, operation: 'upsert', deniedFields: [] });
          continue;
        }
        // A business field this org may not write is a hard stop: dropping it
        // would restore the record with that column silently missing. The
        // fields no one writes are left out below, and said.
        const { fields } = await describes.describe(safeObj);
        const { denied } = await fieldsToRestore(crudFlsGuard, safeObj, first, fields);
        if (denied.length > 0) {
          denials.push({ objectApiName: safeObj, operation: 'upsert', deniedFields: denied });
        }
      }
      if (denials.length > 0) {
        const reason = crudFlsDenials(denials);
        this.deps.log(`[WARN] CRUD/FLS check failed for rollback ${rollbackOpId}: ${reason}`);
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CRUD_FLS_DENIED,
        });
        sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, new Error(reason), {
          code: CRUD_FLS_DENIED,
        });
        sendOperationFailed(this.deps, rollbackOpId, reason, false, {
          context: failure,
          authored: true,
        });
        return;
      }

      /** Refuse the restore before its first write, under its code, and record it so. */
      const refuseBeforeWrite = (
        code: string,
        message: string,
        written: WriteRun,
        alsoRefused: DataOpsAutomationRefusal[] = [],
        unreadJobs?: string[],
      ): void => {
        recordWriteRun(this.deps, { ...written, outcome: 'stopped', source: undefined, code });
        sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, new Error(message), {
          code,
          ...alsoRefusedPayload({ alsoRefused, unreadJobs }),
        });
        sendOperationFailed(this.deps, rollbackOpId, message, false, {
          context: failure,
          authored: true,
        });
      };
      await settleUnreadJobs(payload.acceptUnreadJobs, jsforceBulk(conn));
      const ofRun = await syncRunOfBackup(this.syncRuns, backupMeta, conn, this.deps.log);
      const records = {
        parts,
        batches: this.backupBatches.bind(this),
        notOf: ofRun.run?.runId,
      };
      const wait =
        ofRun.wait ?? (await this.journals.calls.waitBefore(payload.orgId, conn, records));
      if (wait !== undefined) {
        const { message, unreadJobs } = this.onCommandLine ? withUnreadJobFlag(wait) : wait;
        refuseBeforeWrite(RESTORE_CALL_UNDERWAY, message, run, [], unreadJobs);
        return;
      }
      // A copy kept before a subject erasure still holds the person. Run for
      // real, the restore of a masking's snapshot brought an erased contact
      // back from the recycle bin with its values, unasked, where the rewind
      // of a checkpoint taken at the same moment was refused: refused the
      // same way here, before the org is read further, unless the question's
      // box or --accept-erased accepts it.
      // Ticked in the page, the box answers for its list alone: a person
      // erased since is asked about in a new one.
      if (payload.acceptErased !== true || payload.erasedShownAt !== undefined) {
        const known = dataChangeOrgOfRegistry(this.deps, payload.orgId);
        const erasedSince = erasedSinceKept(
          await erasuresOf([backupMeta.organizationId, known.registered, known.refreshed]),
          backupMeta.timestamp,
          parts.map((part) => part.objectApiName),
        );
        if (erasedSince !== undefined && !erasedAccepted(payload, erasedSince)) {
          const refusal = restoreErasureRefusal(
            this.orgNameOf(payload.orgId),
            erasedSince,
            payload.fromPage === true ? 'page' : this.onCommandLine ? 'command line' : undefined,
            payload.acceptErased === true,
          );
          recordWriteRun(this.deps, {
            ...run,
            outcome: 'stopped',
            source: undefined,
            code: refusal.code,
          });
          sendHandlerError(
            this.deps,
            'dataops:rollback',
            'dataops:error',
            msg,
            new Error(refusal.message),
            { code: refusal.code, extraPayload: { erasedSince } },
          );
          sendOperationFailed(this.deps, rollbackOpId, refusal.message, false, {
            context: failure,
            authored: true,
          });
          return;
        }
      }
      // What the org runs as the restore brings records back from the recycle
      // bin and writes the backup's values over them, before the guard is
      // asked and before anything is written: a restore fired the org's update
      // flows on every record it put back, unasked. The page's and the command
      // line's question answer it; the backup's counts are what it may write.
      const gated = await this.readAct(
        conn,
        payload.orgId,
        'restore',
        backupMeta.objects.map((o) => ({ objectApiName: o.objectApiName, records: o.recordCount })),
        payload,
        dataOpsVoiceOf(payload),
      );
      const gateRefused = dataOpsStop(gated.answer);
      if (gateRefused) {
        refuseBeforeWrite(gateRefused.code, gateRefused.message, run, gateRefused.alsoRefused);
        return;
      }
      duplicatesWatch = this.duplicatesWatchOf(
        conn,
        duplicateRulesOn(
          gated.answer.automation,
          backupMeta.objects.filter((o) => o.recordCount > 0).map((o) => o.objectApiName),
        ),
      );

      const org = this.deps.orgManager.getOrg(payload.orgId);
      const guardRequest = {
        orgId: payload.orgId,
        // A Developer Edition org as the development org it is (see `writeTier`).
        orgTier: writeTier(org),
        operation: 'upsert' as const,
        objectName: backupMeta.objects.map((o) => o.objectApiName).join(', ') || 'RollbackData',
        recordCount: backupMeta.totalRecords ?? 0,
        module: 'dataops',
      };
      const { check, decision } = await consultProductionGuard(guard, guardRequest);
      run.guard = decision;
      if (decision === 'refused' || decision === 'declined') {
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined });
      }
      if (decision === 'refused') {
        throw guardBlockedError(check.blockedReason ?? check.impactSummary);
      }
      // Production Guard's question, which every write to a production org is
      // asked and no setting turns off: the user's explicit consent.
      if (decision === 'declined') {
        const message = 'Operation cancelled by user (confirmation declined).';
        sendHandlerError(this.deps, 'dataops:rollback', 'dataops:error', msg, new Error(message), {
          code: GUARD_REFUSAL.declined,
        });
        sendOperationFailed(this.deps, rollbackOpId, message, false, {
          context: failure,
          authored: true,
        });
        return;
      }

      // A refresh replaces the org behind a registered sandbox and keeps its
      // id: the registry check above passes, and the records the backup saved
      // belong to the org the sandbox was. Restoring them does not put that
      // org back, so the user is told before anything is written.
      if (backupMeta.organizationId !== undefined) {
        const now = await this.organizationIdOf(conn);
        if (now !== undefined && !sameOrg(backupMeta.organizationId, now)) {
          const alias = orgDisplayName(org, payload.orgId);
          const ask = this.deps.infraServices?.confirmRestoreIntoReplacedOrg;
          const restoreAnyway = ask
            ? await ask({ alias, backedUpFrom: backupMeta.organizationId, now })
            : false;
          if (!restoreAnyway) {
            // Stopped before anything was written, and recorded as the
            // guard's refusals are: the trail said nothing of a restore the
            // check turned down.
            recordWriteRun(this.deps, {
              ...run,
              outcome: 'stopped',
              source: undefined,
              code: ORG_REPLACED_SINCE_BACKUP,
            });
            const message =
              `Restore not run: ${alias} answers as org ${now}, not as org ` +
              `${backupMeta.organizationId}, which backup ${payload.operationId} was taken from, ` +
              (ask
                ? 'and the restore into the org it is now was not confirmed.'
                : 'and nothing here can ask whether to restore into the org it is now.');
            sendHandlerError(
              this.deps,
              'dataops:rollback',
              'dataops:error',
              msg,
              new Error(message),
              {
                code: ORG_REPLACED_SINCE_BACKUP,
              },
            );
            sendOperationFailed(this.deps, rollbackOpId, message, false, {
              context: failure,
              authored: true,
            });
            return;
          }
        }
      }

      // The mute's lease, once the guard let the restore go: held from its
      // first write to its end, given back however it ends.
      const holding = await holdDataOpsMute(
        gated,
        rollbackOpId,
        payload.acceptEmails === true,
        dataOpsVoiceOf(payload),
      );
      if ('refused' in holding) {
        refuseBeforeWrite(holding.refused.code, holding.refused.message, run);
        return;
      }
      held = holding.held;

      const description = `Rollback ${backupMeta.objects.length} object(s)`;
      noteRunBegun(run, 0);
      sendOperationStarted(this.deps, rollbackOpId, 'dataops', description);
      /** Of a set, what each slice came to, those restored before and not read again among them. */
      const sliceResults: Array<{
        index: number;
        objectApiName: string;
        restored: number;
        failed: number;
        unchanged: number;
        broughtBack?: number;
        valuesRefused?: number;
        skipped?: true;
      }> = asSet.skipped ?? [];
      unrecorded = true;
      this.deps.infraServices?.backgroundRegistry?.register(
        rollbackOpId,
        'dataops',
        description,
        new Promise<void>((resolve, reject) => {
          settleRestore = (error) => {
            if (error === undefined) resolve();
            else reject(error instanceof Error ? error : new Error(String(error)));
          };
        }),
        stop,
      );
      live = listLive(
        this.liveTracker,
        rollbackOpId,
        'dataops',
        description,
        backupMeta.objects.length,
      );
      /** Whether a cancel stopped the restore before every batch was written. */
      let cancelled = false;

      let totalRestored = 0;
      let totalFailed = 0;
      /** Rows the org already held as the backup does, which the restore did not write. */
      let totalUnchanged = 0;
      /** Rows it wrote that the org holds otherwise once read again: its automation set them. */
      const notHeld = new NotHeldTally();
      /** Values the org no longer takes: their records go back without them. */
      const notTaken = new ValuesNotPutBack(this.deps.log);
      const restoreErrors: Array<{ objectApiName: string; message: string; id?: string }> = [];
      /** Per object, the rows read of the backup: fewer than it lists are said. */
      const rowsRead = new Map<string, number>();
      // Of a Sync run's backup, a record changed since the run is left as it is, unless asked.
      const since =
        backupMeta.origin === 'sync' && payload.includeChanged !== true
          ? await changesSince(ofRun, conn)
          : undefined;
      /** The maskings of the org that stopped part way, told of each record before it is put back. */
      const putBack = this.runsPutBack(payload.orgId);
      comingBack = tellingRestore(
        putBack,
        conn,
        describes.describe,
        inTheOrgFrom(backupMeta, restoreSet),
      );
      /** What the org's checkpoints learn of it: the values it gives back, and the masking it undoes. */
      const forCheckpoints = new RestoreKept(
        { ...backupMeta, operationId: payload.operationId, set: restoreSet },
        () => dataChangeOrgOfRegistry(this.deps, payload.orgId),
        this.deps.log,
      );
      /** Per object, the records left as they are, changed since the Sync run. */
      const keptChanged: Array<{ objectApiName: string; count: number }> = [];
      const restoring = { orgId: payload.orgId, runId: rollbackOpId, by: 'restore' as const };
      const { calls } = this.journals;
      const writes = new RestoreWrites({
        ...{ conn, since, watch: duplicatesWatch },
        through: (call, send) => calls.through({ ...restoring, ...call }, send),
      });
      const orgRows = {
        query: async (soql: string, options?: { scanAll?: boolean }) => {
          const answer = await conn.query<Record<string, unknown>>(soql, options);
          return { totalSize: answer.totalSize, records: answer.records };
        },
      };
      const readMasked = maskedEncryptedFields(
        viewsEncryptedDataOnce(async (soql) => (await orgRows.query(soql)).records),
        describes.describe,
      );
      // Each part read once, by its own turn or by that of a part whose
      // records point at its own.
      const partsRead = new Map<RestorePart, Promise<PartRead>>();
      const readPart = (part: RestorePart): Promise<PartRead> => {
        const read = partsRead.get(part) ?? readPartNow(part);
        partsRead.set(part, read);
        return read;
      };
      const readPartNow = async (part: RestorePart): Promise<PartRead> => {
        const safeObj = sanitizeSoqlObjectName(part.objectApiName);
        // A batch at a time, whichever form the backup was kept in: a backup
        // now holds up to the cap of rows per object, and the whole of one in
        // memory was what writing it a page at a time stopped doing. A Sync
        // run's keeps a record once per call that wrote over it: its lines
        // are merged by record, as the run's removal merges them.
        const kept = await this.backupBatches(part.snapshotId, part.objectApiName);
        const merged =
          backupMeta.origin === 'sync' ? mergedById(kept, RESTORE_BATCH_SIZE) : undefined;
        let batches = merged?.batches ?? kept;
        let first: BackupRecord | undefined;
        for await (const batch of batches) {
          first = batch[0];
          if (first !== undefined) break;
        }
        // The records changed, or deleted, since the Sync run are left as
        // they are, before anything is brought back from the recycle bin or
        // written; listed with the result.
        if (since && first !== undefined) {
          const ids: string[] = [];
          for await (const batch of batches) {
            for (const row of batch) if (typeof row.Id === 'string') ids.push(row.Id);
          }
          const changed = await changedSinceRun(orgRows, safeObj, ids, since.runEnd, since.of);
          if (changed.size > 0) {
            addKept(keptChanged, safeObj, changed.size);
            batches = withoutRecords(batches, changed);
          }
        }
        return { first, batches, merged };
      };
      // A record deleted since the snapshot sits in the recycle bin, and an
      // upsert on its Id is refused: "entity is deleted". Run for real, a
      // restore reported 204 restored and 1 rejected — the one record the
      // user had lost. It is brought back first, with its Id and whatever
      // pointed at it, after the records it points at: `restoreBin.ts`.
      const broughtBack = new PartsBroughtBack(
        conn,
        parts,
        await parentsAmong(
          backupMeta.objects.map((o) => sanitizeSoqlObjectName(o.objectApiName)),
          describes.describe,
        ),
        {
          recordsOf: async (part) => {
            const { first, batches } = await readPart(part);
            return first === undefined ? undefined : batches;
          },
          stopped: () => stop.signal.aborted,
          log: (line) => this.deps.log(line),
          before: comingBack.before,
          through: (objectApiName, ids, send) =>
            this.journals.calls.broughtBack({ ...restoring, objectApiName }, ids, send),
          back: (safeObj, ids) => {
            fromTheBin.came(safeObj, ids);
            this.deps.log(
              `[INFO] Rollback on ${safeObj}: ${ids.length} record(s) brought back from the ` +
                'recycle bin',
            );
            // Back from the bin, they take data storage again: noted as they
            // come back, for a storage gate of the org to take off until
            // Salesforce counts them. The restore's entry counts them apart from
            // what it wrote over, which takes none, and a seed started
            // meanwhile read room they had taken back.
            noteStorageWritten(runOrgIdOf(payload.orgId, this.deps.orgManager), {
              [safeObj]: ids.length,
            });
          },
          unsure: () => fromTheBin.unsure(),
        },
        slicesLeftOut(restoreSet, parts, describes.describe),
      );
      for (let i = 0; i < parts.length; i++) {
        if (stop.signal.aborted) {
          cancelled = true;
          break;
        }
        const obj = parts[i];
        const safeObj = sanitizeSoqlObjectName(obj.objectApiName);
        failure.objectName = safeObj;
        const { first, batches, merged } = await readPart(obj);

        if (first === undefined) {
          rowsRead.set(obj.objectApiName, rowsRead.get(obj.objectApiName) ?? 0);
          this.deps.log(`[WARN] No backup records for ${obj.objectApiName}, skipping.`);
          continue;
        }

        // A backup keeps every field it read, some of which nobody may write:
        // each row goes back without them, and the log names them. The object
        // and its business fields were checked before the restore began.
        const { fields } = await describes.describe(safeObj);
        const { leftOut, said } = await fieldsToRestore(crudFlsGuard, safeObj, first, fields);
        for (const line of said) this.deps.log(`[INFO] Rollback on ${safeObj}: ${line}`);

        await broughtBack.before(obj);

        failure.batchSize = RESTORE_BATCH_SIZE;
        let successCount = 0;
        let failureCount = 0;
        let unchangedCount = 0;
        /** Of the rows the org said it saved, those it holds otherwise once read again. */
        let notHeldCount = 0;
        /** Rows it left short of a value the org no longer takes. */
        let shortCount = 0;
        /** The fields that held those values. */
        const shortOf = new Set<string>();
        let aloneCount = 0;
        let backCount = 0;
        let read = 0;
        for await (const batch of batches) {
          // Stopped between two batches, as a masking run stops between two
          // pages: what the batches before wrote is counted and recorded.
          if (stop.signal.aborted) {
            cancelled = true;
            break;
          }
          read += batch.length;
          const cleaned = batch.map((r) => rowToRestore(safeObj, r, leftOut));
          forCheckpoints.rows(safeObj, batch, leftOut);
          // Only the rows the org no longer holds as the backup does, unless
          // the restore was asked to write every row back.
          let toWrite = cleaned;
          let differs: RowsToRestore['differs'];
          if (payload.rewriteAll !== true) {
            const diff = await rowsToRestore(orgRows, safeObj, cleaned);
            if (diff.unread !== undefined) {
              this.deps.log(
                `[WARN] Rollback on ${safeObj}: the org's values could not be read, so ` +
                  `${cleaned.length} row(s) are written back without comparing — ${diff.unread}`,
              );
            }
            toWrite = diff.write;
            differs = diff.differs;
            unchangedCount += diff.unchanged;
          }
          backCount += fromTheBin.among(safeObj, cleaned, toWrite);
          if (toWrite.length === 0) continue;
          await putBack.before(safeObj, rowsPutBack(toWrite, differs));
          await forCheckpoints.beforeWrite(safeObj);
          // A row refused for a value it held goes back without it; one refused
          // for anything else is counted, with what the org said of it.
          const wrote = await notTaken.write(safeObj, toWrite, {
            send: (rows) => writes.send(safeObj, rows),
            differs,
            compare: (rows) => rowsToRestore(orgRows, safeObj, rows),
          });
          const { saved } = wrote;
          const refused = writes.takeLeft(safeObj, wrote.refused, keptChanged);
          successCount += saved.length;
          failureCount += refused.length;
          shortCount += wrote.short;
          aloneCount += wrote.alone;
          for (const field of wrote.shortOf) shortOf.add(field);
          for (const { row, errors } of refused) {
            collectDmlError(restoreErrors, safeObj, errors, row.Id);
          }
          // Read again, by Id, what the org said it saved: a before-save Flow,
          // a trigger or a field update answers success and holds another value.
          const after = await heldAfterWrite(orgRows, safeObj, saved, readMasked);
          if (after.unread !== undefined) {
            this.deps.log(
              `[WARN] Rollback on ${safeObj}: what was written could not be read again, so ` +
                `it is not proven held — ${after.unread}`,
            );
          }
          notHeld.add(safeObj, after);
          notHeldCount += after.notHeld;
          fromTheBin.wroteOver(safeObj, saved, after.notHeldIds);
        }
        checkApiLimits(conn.limitInfo, `dataops:rollback upsert ${safeObj}`);
        // The lines read, as the backup counts them, merged or not; a set's
        // slices of one object added up.
        rowsRead.set(
          obj.objectApiName,
          (rowsRead.get(obj.objectApiName) ?? 0) + (merged && !cancelled ? merged.lines() : read),
        );
        totalRestored += successCount - notHeldCount;
        totalFailed += failureCount;
        totalUnchanged += unchangedCount;
        // An upsert on the record's own Id writes over a record that exists —
        // or was just brought back from the recycle bin — so it updates.
        // A row the org already held as the backup does was not written.
        const counts = restored.find((c) => c.objectApiName === safeObj);
        const failed = failureCount + aloneCount;
        if (counts) {
          counts.updated += successCount;
          counts.failed += failed;
        } else {
          restored.push({ ...emptyCounts(safeObj), updated: successCount, failed });
        }
        if (obj.slice) {
          sliceResults.push({
            index: obj.slice.index,
            objectApiName: safeObj,
            restored: successCount - notHeldCount,
            failed: failureCount,
            unchanged: unchangedCount,
            ...(backCount > 0 ? { broughtBack: backCount } : {}),
            ...(shortCount > 0 ? { valuesRefused: shortCount } : {}),
          });
          // Noted once it is written back, but for values the org refused:
          // after a cancel, or rows it refused or holds otherwise, it is not,
          // and the same restore takes it up again.
          if (!cancelled && restoreSet && failureCount + notHeldCount === 0) {
            notePutBack(restoreSet, obj.slice, shortOf);
            this.sliceSets.save(restoreSet);
          }
        }
        if (cancelled) break;

        const step =
          `Restored ${safeObj}${obj.slice ? ` slice ${obj.slice.index}` : ''} ` +
          `(${successCount}/${read}` +
          `${unchangedCount > 0 ? `, ${unchangedCount} unchanged` : ''}` +
          `${backCount > 0 ? `, ${backCount} from the recycle bin` : ''})`;
        const percentage = Math.round(((i + 1) / parts.length) * 100);
        sendOperationProgress(this.deps, rollbackOpId, percentage, i + 1, parts.length, step);
        live.progress(percentage, i + 1, parts.length, step);
      }

      // Of a set put back a few slices at a time, those it did not write.
      const inParts =
        restoreSet && !cancelled && totalFailed === 0 && notHeld.allHeld()
          ? await restoredInParts(restoreSet, parts, {
              batches: (id, object) => this.backupBatches(id, object),
              leftOut: async (object, first) => {
                const { fields } = await describes.describe(object);
                return (await fieldsToRestore(crudFlsGuard, object, first, fields)).leftOut;
              },
              org: orgRows,
              readMasked,
              read: (object, rows, leftOut) => forCheckpoints.rows(object, rows, leftOut),
              stopped: () => stop.signal.aborted,
              log: this.deps.log,
            })
          : undefined;

      const totalKeptChanged = keptChanged.reduce((sum, object) => sum + object.count, 0);
      const totalBroughtBack = fromTheBin.total;
      const ran = dmlStatus(totalRestored + notHeld.total() + totalBroughtBack, totalFailed);
      // Records left holding the run's values make a restore partial, as they
      // make the run's removal in Sync; so do rows the org's automation set
      // again as they were written, and values it no longer takes.
      const all =
        (cancelled && totalFailed === 0) ||
        ((totalKeptChanged > 0 || notHeld.total() > 0) && ran === 'success')
          ? 'partial'
          : ran;
      const status = notTaken.total() > 0 && all === 'success' ? 'partial' : all;
      if (run) {
        unrecorded = false;
        // Stopped by the user: cancelled once it wrote or had a row refused,
        // stopped under the code of a run cancelled before it wrote otherwise.
        recordWriteRun(this.deps, {
          ...run,
          ...(cancelled
            ? totalRestored + totalFailed + totalBroughtBack + notTaken.total() > 0
              ? { outcome: 'cancelled' as const }
              : { outcome: 'stopped' as const, code: RUN_CANCELLED }
            : { outcome: status }),
          ...fromTheBin.forTheTrail(restored),
        });
      }
      // Given back before the restore is said ended anywhere, its answer
      // saying what it took back: the answer of a restore that muted left while
      // its set was still assigned, and Live Operations and `operation:completed`
      // still did.
      const released = await this.releaseMute(held, payload.orgId);
      held = undefined;
      // What the duplicate rules wrote for the records it put back, once
      // their reports had time to land: said, and kept, as a masking says it.
      const duplicates = await duplicatesWatch.read();
      const totals = { totalRestored, totalBroughtBack, totalFailed, totalUnchanged };
      if (cancelled) this.deps.infraServices?.backgroundRegistry?.abort(rollbackOpId);
      sendOperationCompleted(this.deps, rollbackOpId, {
        ...(cancelled ? { aborted: true } : { status }),
        // What the list of recent operations counts: a record both brought back
        // and written over, once.
        totalRecords: fromTheBin.handled(totalRestored),
        ...totals,
      });
      this.dmlTracker.markCompleted(rollbackOpId);
      const went = { records: fromTheBin.handled(totalRestored) + totalUnchanged + totalFailed };
      if (cancelled) live.cancel(went);
      else if (status === 'failure')
        live.fail(`The org refused the ${totalFailed} record(s)`, went);
      else if (status === 'partial') live.partial(went);
      else live.complete(went);

      // A backup that holds only part of an object — stopped at the cap, a
      // read that failed part-way, a file no longer all there — restores
      // only that part, and the rest of the object stays as it is now: a
      // restore after a masking run leaves those rows masked. Said with the
      // result, as a restore of the whole would not need saying.
      // Stopped, it read fewer rows than the backup holds: nothing is missing.
      const shortfall = backupShortfall(backupMeta.objects, cancelled ? undefined : rowsRead);
      const ranMessage =
        (cancelled
          ? `Rollback cancelled: ${fromTheBin.words(totalRestored, 'records ')} before the cancel; ` +
            'the rest still hold the values they had, and the same restore puts them back'
          : totalFailed > 0
            ? `Rollback ${status}: ${fromTheBin.words(totalRestored, '')}, ` +
              `${totalFailed} rejected by the org`
            : // Records held back, changed since the Sync run, set again by the
              // org's automation or short of a value: partial, and not completed.
              status === 'partial'
              ? `Rollback partial: ${fromTheBin.words(totalRestored, 'records ')}`
              : `Rollback completed: ${fromTheBin.words(totalRestored, 'records ')}`) +
        notHeld.sentence() +
        notTaken.sentence() +
        (totalUnchanged > 0
          ? `; ${totalUnchanged} already held the backup's values and were not written` +
            fromTheBin.unwrittenWords()
          : '') +
        (totalKeptChanged > 0
          ? `; ${totalKeptChanged} changed or deleted since the Sync run were left as they are ` +
            (since?.runNotKept
              ? '(the run is no longer kept here, so every record reads as changed since it) '
              : '') +
            'unless the restore includes them'
          : '') +
        putBack.sentence(dataOpsVoiceOf(payload), this.onCommandLine);
      const leaves =
        restoreSet &&
        (await leftMaskedByOrder(restoreSet, parts, (id, object) =>
          this.firstBackupRecord(id, object, backupMeta),
        ));
      // Short of a value the org no longer takes, all it could give back is back.
      const back = all === 'success' && shortfall === '';
      forCheckpoints.refused([...notTaken.fields(), ...refusedBefore(inParts)]);
      const whole = back && (notHeld.allHeld() || { readMasked: notHeld.notReadBack() });
      const left = await forCheckpoints.ended(whole, parts, inParts?.proven);
      const notLookedFor = comingBack.notes();
      const duplicatesSaid = [
        ...notLookedFor,
        leaves ?? saidOfMasking(left, inParts, this.onCommandLine),
        maskingDuplicatesSentence(duplicates, this.orgNameOf(payload.orgId), 'restore'),
        ...(since?.notes ?? []),
      ]
        .filter((said) => said)
        .join(' ');
      const shortfallSaid =
        shortfall === ''
          ? ranMessage
          : `${ranMessage}. The backup held only part of the org's records, and the rest were ` +
            `left as they are: ${shortfall}`;
      const message = duplicatesSaid
        ? `${shortfallSaid}. ${duplicatesSaid}`
        : shortfall === ''
          ? shortfallSaid
          : `${shortfallSaid}.`;
      const response = buildResponse(this.deps, msg, 'dataops:rollback:response', {
        operationId: payload.operationId,
        status,
        message,
        ...totals,
        ...(fromTheBin.atLeast ? { broughtBackAtLeast: true } : {}),
        ...(payload.rewriteAll === true ? { rewriteAll: true } : {}),
        ...(payload.includeChanged === true ? { includeChanged: true } : {}),
        ...(totalKeptChanged > 0
          ? {
              keptChanged: {
                total: totalKeptChanged,
                objects: keptChanged,
                ...(since?.runNotKept ? { runNotKept: true } : {}),
              },
            }
          : {}),
        ...(notHeld.answer() ? { notHeld: notHeld.answer() } : {}),
        ...(notHeld.notReadBack() ? { notReadBack: notHeld.notReadBack() } : {}),
        ...(notTaken.answer() ? { valuesRefused: notTaken.answer() } : {}),
        errors: restoreErrors,
        ...(shortfall !== '' ? { partial: true } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(released ? { mutedAutomation: released } : {}),
        ...(duplicates ? { duplicates } : {}),
        ...(restoreSet ? { slices: sliceResults.sort((a, b) => a.index - b.index) } : {}),
        ...maskingAnswerOf(left, inParts),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${status}`);
      // The DataOps page reads only the error and notification channels: a
      // `partial` left in the response alone is as invisible as the count that
      // was dropped, and so are the sets a duplicate rule wrote, or could not say.
      if (
        totalFailed > 0 ||
        shortfall !== '' ||
        cancelled ||
        totalKeptChanged > 0 ||
        notHeld.sentence() !== '' ||
        notTaken.total() > 0 ||
        leaves !== undefined ||
        (left?.fields.length ?? 0) > 0 ||
        putBack.touched ||
        (since?.notes.length ?? 0) > 0 ||
        notLookedFor.length > 0 ||
        duplicatesLeft(duplicates)
      ) {
        // The count of what came back under its code: the warning is in English alone.
        sayBroughtBack();
        sendNotification(
          this.deps,
          status === 'failure' ? 'error' : 'warning',
          'Restore',
          `${message}${restoreErrors[0] ? ` — e.g. ${restoreErrors[0].message}` : ''}`,
        );
      } else if (totalBroughtBack > 0) {
        // Records deleted since are back in the org, whichever page is open:
        // a restore that had nothing else to write ended without a word.
        sendNotification(this.deps, 'success', 'Restore', message, fromTheBin.toNotify());
      }
    } catch (err: unknown) {
      this.dmlTracker.markFailed(rollbackOpId);
      await this.releaseMute(held, payload.orgId);
      held = undefined;
      // What the duplicate rules wrote for the records it put back before it
      // failed, read as a restore that ended reads it.
      const duplicates = await duplicatesWatch?.read();
      const duplicatesSaid = [
        ...(comingBack?.notes() ?? []),
        maskingDuplicatesSentence(duplicates, this.orgNameOf(payload.orgId), 'restore'),
      ]
        .filter((said) => said)
        .join(' ');
      sayBroughtBack();
      // Dual channel, single display (see handleBackup).
      sendHandlerError(
        this.deps,
        'dataops:rollback',
        'dataops:error',
        msg,
        duplicatesSaid
          ? new Error(`${extractErrorMessage(err).replace(/\.?$/, '.')} ${duplicatesSaid}`)
          : err,
        {
          code: guardRefusalCode(err),
          ...(duplicates ? { extraPayload: { duplicates } } : {}),
        },
      );
      sendOperationFailed(this.deps, rollbackOpId, extractErrorMessage(err), true, {
        context: failure,
      });
      live?.fail(extractErrorMessage(err));
    } finally {
      await this.releaseMute(held, payload.orgId);
      this.activeOrgOperations.delete(lockKey);
      settleRestore();
      // A restore that stopped at an object it may not write, or threw, after
      // it started: recorded as failed, with the objects it had restored.
      if (unrecorded && run) {
        const counted = fromTheBin.forTheTrail(restored);
        recordWriteRun(this.deps, { ...run, outcome: 'failure', ...counted });
      }
    }
  }

  /**
   * Take the snapshot a masking run asked for, once the guard let it go and
   * before its first write: the rows it counted, held to its filter, each
   * with the fields its rules mask as they are now. A restore of it writes
   * those fields back, by Id, and nothing else of the record.
   *
   * Taken by the flow the Backup button runs — the org's lock, the cap of
   * rows per object, the registry entry a cancel stops — so it is listed,
   * kept and restored like any backup. The run then writes nothing unless the
   * snapshot holds every row it would mask: a snapshot that stopped at the
   * cap, with the rows past it masked all the same, would put back part of
   * the object and leave the rest masked for good.
   *
   * @param work - The run's objects, counted: one with no row is not read.
   * @returns The snapshot, or none when there was no row to keep; or why the
   *   run must not write, and whether trying again may help.
   */
  private async snapshotBeforeMasking(
    conn: MaskingDescribes,
    operationId: string,
    orgId: string,
    work: readonly MaskingWork[],
    options: {
      origin: string;
      stop: AbortSignal;
      template: { id: string; name: string };
      /** What the run is, kept with the snapshot: a resume may have nothing else to go by. */
      run: MaskingRunKept;
    },
  ): Promise<
    | { taken?: { operationId: string; totalRecords: number } }
    | { refused: string; retryable: boolean }
  > {
    const fields = new Map<string, string>();
    /** Each field the run masks, with its method: kept with the snapshot for its verification. */
    const masked: DataOpsAnonymizationRule[] = [];
    /** The rows of each object the run holds to, which are all the snapshot keeps of it. */
    const wheres = new Map<string, string>();
    try {
      for (const w of work) {
        if (w.tally.total === 0) continue;
        if (w.where !== undefined) wheres.set(w.tally.objectApiName, w.where);
        const { select, rules } = await this.maskedFields(
          conn,
          w.tally.objectApiName,
          this.maskingRules(w.objectName, w.objectRules),
          this.maskingRules(w.objectName, w.personRules),
        );
        // An object none of whose masked fields it has is written nothing.
        if (select !== 'Id') fields.set(w.tally.objectApiName, select);
        masked.push(...rules.map((rule) => ({ ...rule, objectApiName: w.tally.objectApiName })));
      }
    } catch (err: unknown) {
      return {
        refused: `No snapshot was taken, so nothing was masked: ${extractErrorMessage(err)}`,
        retryable: true,
      };
    }
    if (fields.size === 0) return {};
    const snapshotId = `${operationId}-snapshot`;
    const outcome = await this.takeBackup(
      snapshotId,
      {
        orgId,
        objects: [...fields.keys()],
        ...(wheres.size > 0 ? { wheres } : {}),
        fields,
        scanAll: archivedAmong(fields.keys()),
        masking: {
          ...maskingOfSnapshot(operationId, options.template, masked),
          leftUnsaid: true,
          run: options.run,
        },
      },
      options.origin,
      options.stop,
    );
    if ('error' in outcome) {
      this.endBackupNotTaken(snapshotId, outcome);
      return {
        refused: `No snapshot was taken, so nothing was masked: ${extractErrorMessage(outcome.error)}`,
        retryable: outcome.retryable && outcome.cancelled !== true,
      };
    }
    if (outcome.partial) {
      return {
        refused:
          `Snapshot ${snapshotId} holds only part of the records the run would mask, so nothing ` +
          `was masked: a restore could not put back the rest (${backupShortfall(outcome.objects)}). ` +
          this.snapshotCapWay(work),
        retryable: false,
      };
    }
    return { taken: { operationId: snapshotId, totalRecords: outcome.totalRecords } };
  }

  /**
   * Why a run that keeps the values first is refused before it writes: it
   * masks an encrypted field the user reads masked, whose value no snapshot
   * can hold. Undefined when it masks none.
   */
  private async encryptedNotKept(
    conn: Connection,
    described: ReturnType<typeof describedOnce>,
    written: readonly HistoryWork[],
    onPage: boolean,
  ): ReturnType<typeof encryptedNotKept> {
    return encryptedNotKept(
      async (soql) => (await conn.query<Record<string, unknown>>(soql)).records,
      (objectApiName) => described.describe(objectApiName),
      written.map((w) => ({
        objectApiName: sanitizeSoqlObjectName(w.objectName),
        fields: this.maskingRules(w.objectName, [...w.objectRules, ...w.personRules]).map(
          (rule) => rule.fieldApiName,
        ),
      })),
      onPage,
    );
  }

  /**
   * The records a masking run may write over when its values are kept first:
   * those of its own snapshot, or, of a resume, of the one the run it carries
   * on took. None of a run that kept no value: it masks every row it reads.
   */
  private copiesOf(own?: string, carriesOn?: string): HeldBySnapshot | undefined {
    if (own === undefined && carriesOn === undefined) return undefined;
    const snapshotId = own ?? `${carriesOn}-snapshot`;
    const { configStore, log } = this.deps;
    const kept = configStore.get<BackupMeta>(`backup:${snapshotId}`);
    if (own === undefined && !kept) return undefined;
    return new HeldBySnapshot(snapshotId, {
      resumed: own === undefined,
      rows: this.snapshotRows(snapshotId),
      said: leftSaidWith(configStore, snapshotId, log),
      takenAt: kept?.readFrom ?? kept?.timestamp,
    });
  }

  /** What the slices of an object give back, held to what they kept. */
  private sliceRowsOf(objectApiName: string, voice: DataOpsVoice | undefined): SliceRows {
    const batches = (snapshotId: string) => this.backupBatches(snapshotId, objectApiName);
    return new SliceRows(objectApiName, batches, this.words.ways(voice).abandon);
  }

  /** What a snapshot kept, and gives back now. */
  private snapshotRows(snapshotId: string): SnapshotRows {
    const objects = this.deps.configStore.get<BackupMeta>(`backup:${snapshotId}`)?.objects;
    return {
      kept: (name) => objects?.find((o) => o.objectApiName === name)?.recordCount,
      batches: (name) => this.backupBatches(snapshotId, name),
    };
  }

  /**
   * Why no resume carries a run on: the snapshot that held the values it masks
   * was deleted since, or no longer gives them back; or none is kept, and the
   * run did not say whether it took one.
   */
  private async snapshotLost(run: MaskingCheckpoint): Promise<ResumeRefused | undefined> {
    // Of a run in slices, each slice has a backup of its own.
    if (run.setId !== undefined) return undefined;
    const { snapshotGone, snapshotDamaged, snapshotUnsaid } = resumes.resumeRefusals;
    const snapshotId = `${run.id}-snapshot`;
    const said = { ...run, apply: this.applyWord() };
    if (!this.deps.configStore.get(`backup:${snapshotId}`)) {
      if (run.snapshot === false) return undefined;
      const message = (run.snapshot ? snapshotGone : snapshotUnsaid)(said, snapshotId);
      return { code: NOTHING_TO_RESUME, message, gone: true };
    }
    const why = await damageOfLeft(this.snapshotRows(snapshotId), run.objects);
    if (why === undefined) return undefined;
    return { code: NOTHING_TO_RESUME, message: snapshotDamaged(said, snapshotId, why) };
  }

  /** How a refused resume names the run that masks every record again, for whoever reads it. */
  private applyWord(): string {
    return this.onCommandLine ? 'the same line without --resume' : 'Apply';
  }

  /**
   * Why a masking run would leave values it was asked to mask (`uncoveredBy`).
   *
   * @param planned - The objects the run addresses.
   * @param work - The run's objects with a rule, counted.
   * @param carriesOn - Of a resume, what it carries on: a refusal names its way out.
   */
  private uncoveredBy(
    conn: MaskingDescribes,
    template: ListedAnonymizationTemplate,
    planned: readonly string[],
    work: readonly CountedWork[],
    carriesOn?: 'run' | 'set',
  ): Promise<MaskingNotCovered | undefined> {
    return maskingNotCovered(
      {
        templateName: template.name,
        automatic: isAutomaticTemplate(template),
        planned,
        work,
        ...(carriesOn ? { carriesOn } : {}),
        apply: this.applyWord(),
        abandon: this.words.ways(this.onCommandLine ? undefined : 'page').abandon,
      },
      (w) =>
        this.maskedFields(
          conn,
          w.tally.objectApiName,
          this.maskingRules(w.objectName, w.objectRules),
          this.maskingRules(w.objectName, w.personRules),
        ),
    );
  }

  /**
   * Mask an org for a pipeline's Anonymize step as a masking run of the
   * DataOps page masks it, with nobody to watch it: the same run (`mask`),
   * recorded in the audit trail as the page's, listed in Live Operations,
   * held as writing to its org so that no checkpoint of it is taken
   * meanwhile, and kept, when it stops short, where the page offers to
   * resume it. Nothing takes a masking back: its snapshot, which a restore
   * on the DataOps page writes back, is the way back. It resolves once the
   * run has ended.
   *
   * Before anything is read of the org, it is refused: in an org SandForge
   * does not know; in a production org, whatever the answer; in a sandbox
   * marked Staging with no approval; for retries, a condition with no
   * object, or a template neither shipped nor saved (`pipelineMaskingAsked`).
   * Once its objects are counted, and before Production Guard is asked, it
   * is refused for a field its template names that the org does not show,
   * and for rules that mask nothing there (`uncoveredBy`); then for
   * what the org runs as it writes, its emails and a mute that cannot be,
   * as the page's run is (`readDataOpsAct`), on the step's own acceptances,
   * which no Approval stands for. Production Guard's question is answered by
   * the request's answer (`withGivenAnswer`), and no modal opens. A snapshot
   * of what it writes over is always taken, whole, before its first write,
   * or nothing is masked.
   *
   * @param request - The org, the template, its scope, its acceptances, the pipeline and the Approval's answer.
   * @param signal - The step's: aborted, the run stops as the page's Stop
   *   stops it, at the next batch.
   * @returns How the run ended: its result, whole, a cancelled one and one
   *   whose rows the org refused included.
   * @throws With a `code` (`PIPELINE_MASKING_REFUSAL`, or the page's) when the
   *   run is refused before it writes or fails, and the `snapshot` it took
   *   when it took one; a {@link StepCancelledError} when it was cancelled
   *   before its first write.
   */
  async anonymizeForPipeline(
    request: PipelineMaskingRequest,
    signal?: AbortSignal,
  ): Promise<PipelineMaskingOutcome> {
    const org = this.deps.orgManager.getOrg(request.orgId);
    if (!org) {
      throw pipelineMaskingRefusal(
        PIPELINE_MASKING_REFUSAL.orgUnknown,
        `The org the masking writes to is not connected to SandForge (${request.orgId}): ` +
          'connect it, or choose another. Nothing was masked.',
      );
    }
    const tierRefusal = pipelineMaskingTierRefusal(
      writeTier(org),
      request.answer,
      orgDisplayName(org, request.orgId),
    );
    if (tierRefusal) throw tierRefusal;
    const chosen = pipelineMaskingAsked(request, (id) => this.findTemplate(id) !== undefined);
    if ('refusal' in chosen) throw chosen.refusal;

    // No page waits on a pipeline's run, and nothing it says goes to one. Its
    // id names its snapshot, kept under `backup:<id>-snapshot`: it holds no
    // colon, which the keys of a backup's records add after the id.
    const operationId = crypto.randomUUID();
    let refusal: MaskingStop | undefined;
    let ended: MaskingResult | undefined;
    let muted: MutedAutomation | undefined;
    const replies: MaskingReplies = {
      origin: 'pipeline:execute',
      pipeline: request.pipeline,
      // The step's settings, each off unless it says yes, as a Rewind
      // step's: what fires as the masking writes is read, and refused on
      // what they did not accept, in the words of the step's settings.
      accord: request.accord ?? {},
      voice: 'step',
      muted: (outcome) => {
        muted = outcome;
      },
      refused: (err, options) => {
        refusal ??= { err, ...options };
        this.deps.log(
          `[ERR] dataops:anonymize ${operationId} for the pipeline "${request.pipeline.name}": ` +
            extractErrorMessage(err),
        );
      },
      ended: (result) => {
        ended = result;
      },
    };
    await this.writing.during(request.orgId, () =>
      withGivenAnswer(request.answer, () => this.mask(chosen.asked, operationId, replies, signal)),
    );

    // Set by the replies as the run went: read through their declared type,
    // which the closures' assignments do not narrow.
    const stopped = refusal as MaskingStop | undefined;
    const mutedAutomation = muted as MutedAutomation | undefined;
    if (stopped) {
      const message = extractErrorMessage(stopped.err);
      const said = stopped.err as { code?: unknown } | undefined;
      const code = stopped.code ?? (typeof said?.code === 'string' ? said.code : undefined);
      const snapshot = stopped.extraPayload?.['snapshot'];
      const details = {
        ...(code !== undefined ? { code } : {}),
        ...(snapshot !== undefined ? { snapshot } : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
      };
      if (code === ABORTED_BEFORE_START) {
        throw Object.assign(new StepCancelledError(message), details);
      }
      throw Object.assign(new Error(message), details);
    }
    const result = ended as MaskingResult | undefined;
    if (result === undefined) throw new Error('The masking run ended without a result.');
    // What its mute took back is known once the lease was given back, after
    // the result: said with it, as a rewind's step says it.
    return { operationId, result: mutedAutomation ? { ...result, mutedAutomation } : result };
  }

  /**
   * What a pipeline's Anonymize step would mask, for its dry run: what
   * {@link anonymizeForPipeline} reads of the org before Production Guard is
   * asked, in the order its run reads it, and nothing it writes. The step's
   * own refusals before the org is read (`pipelineMaskingAsked`), a set of
   * slices of the template left open on the org, then each object counted
   * under the step's condition, the fields its rules mask there, and the
   * refusals the run meets once counted: rules that mask nothing or a field
   * the org hides (`uncoveredBy`), a field the user may not edit, an
   * object past what one snapshot holds — a pipeline's step masks no slices
   * —, and what the org runs as the records are written, on the step's own
   * acceptances (`readDataOpsAct`). Its tier is the step's check's to judge,
   * and the guard is not asked: no snapshot is taken, nothing is masked,
   * nothing is recorded.
   *
   * @throws With the `code` and the words the run would be refused with, or
   *   the error a count met, as the run's; a {@link StepCancelledError} once
   *   `signal` is aborted.
   */
  async previewMaskingForPipeline(
    request: PipelineMaskingRequest,
    signal?: AbortSignal,
  ): Promise<PipelineMaskingPreview> {
    const refused = (code: string, message: string): Error & { code: string } =>
      pipelineMaskingRefusal(code, message);
    const stopped = (): StepCancelledError =>
      new StepCancelledError('The simulation of the masking was stopped: nothing was masked.');
    if (!this.deps.orgManager.getOrg(request.orgId)) {
      throw refused(
        PIPELINE_MASKING_REFUSAL.orgUnknown,
        `The org the masking writes to is not connected to SandForge (${request.orgId}): ` +
          'connect it, or choose another. Nothing was masked.',
      );
    }
    const chosen = pipelineMaskingAsked(request, (id) => this.findTemplate(id) !== undefined);
    if ('refusal' in chosen) throw chosen.refusal;
    const payload = chosen.asked;
    const found = this.findTemplate(payload.templateId);
    if (!found) throw templateNotFound(payload.templateId);
    // The automatic template simulated with the rules its run would draw from the org.
    const template = isAutomaticTemplate(found)
      ? (await this.automaticPlans.plan(payload.orgId, payload.objects, 'again')).template
      : found;
    const openSet = this.sliceSets.openFor(payload.orgId, payload.templateId);
    if (openSet) {
      throw refused(SLICE_REFUSAL.runOpen, this.words.runOpen(openSet, 'step'));
    }
    const conn = await getJsforceConnection(
      payload.orgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );
    const described = describedOnce(conn);
    const planned = await this.plannedObjectsIn(described, payload, template);
    const work: MaskingWork[] = [];
    for (const objectName of planned) {
      if (signal?.aborted) throw stopped();
      const objectRules = rulesOfObject(template, objectName);
      const personRules = personRulesOfObject(template, objectName);
      if (objectRules.length === 0 && personRules.length === 0) continue;
      const objectApiName = sanitizeSoqlObjectName(objectName);
      const where = whereOfObject(payload, template, objectName);
      let total: number;
      try {
        total = await this.countRows(conn, objectApiName, undefined, where);
      } catch (err: unknown) {
        const { onCommandLine } = this;
        throw countGaveUp(err, { orgId: payload.orgId, objectApiName, onCommandLine });
      }
      work.push({
        objectName,
        ...(where !== undefined ? { where } : {}),
        objectRules,
        personRules,
        tally: {
          objectApiName,
          total,
          masked: 0,
          nothingToMask: 0,
          refused: 0,
          unanswered: 0,
          done: total === 0,
        },
        progress: { objectApiName, done: total === 0, refused: [] },
      });
    }
    const uncovered = await this.uncoveredBy(described, template, planned, work);
    if (uncovered) throw refused(uncovered.code, uncovered.message);
    const counted = work.filter((w) => w.tally.total > 0);
    const denials = await maskingWritesDenied(
      described,
      counted.map((w) => ({
        objectApiName: w.tally.objectApiName,
        rules: [...w.objectRules, ...w.personRules],
      })),
    );
    if (denials.length > 0) throw refused(CRUD_FLS_DENIED, crudFlsDenials(denials));
    const unkept = await this.encryptedNotKept(conn, described, counted, false);
    if (unkept !== undefined) throw refused(SNAPSHOT_NOT_TAKEN, unkept.message);
    // What field history keeps of what it would write, counted as the page's
    // coverage counts it; asked to delete it, refused where the run would be.
    const history = await this.maskingHistoryOf(conn, described, work, { count: true });
    const blocked = payload.purgeHistory === true ? notDeletable(history) : [];
    if (blocked.length > 0) {
      throw refused(HISTORY_NOT_DELETABLE, historyNotDeletableMessage(blocked));
    }
    const cap = this.backupCap();
    if (work.some((w) => w.tally.total > cap)) {
      throw refused(
        SNAPSHOT_NOT_TAKEN,
        `Nothing was masked: ${work
          .filter((w) => w.tally.total > cap)
          .map((w) => `${w.tally.objectApiName} holds ${w.tally.total} record(s)`)
          .join(', ')}, more than the ${cap} a snapshot holds of one object. ` +
          this.snapshotCapWay(work, 'step'),
      );
    }
    if (signal?.aborted) throw stopped();
    const gated = await this.readAct(
      conn,
      payload.orgId,
      'masking',
      work.map((w) => ({ objectApiName: w.tally.objectApiName, records: w.tally.total })),
      request.accord ?? {},
      'step',
    );
    const gateRefused = dataOpsStop(gated.answer);
    if (gateRefused) throw refused(gateRefused.code, gateRefused.message);
    const objects: PipelineMaskingPreview['objects'] = [];
    for (const w of work) {
      const { rules } = await this.maskedFields(
        described,
        w.tally.objectApiName,
        this.maskingRules(w.objectName, w.objectRules),
        this.maskingRules(w.objectName, w.personRules),
      );
      const archived = await countArchived(conn, w.tally.objectApiName, w.where);
      objects.push({
        objectApiName: w.tally.objectApiName,
        records: w.tally.total,
        ...(archived !== undefined ? { archived } : {}),
        fields: [...new Set(rules.map((rule) => rule.fieldApiName))].filter((f) => f !== 'Id'),
      });
    }
    return {
      objects,
      records: objects.reduce((sum, object) => sum + object.records, 0),
      ...(history.length > 0 ? { history: history.map(saidOfHistory) } : {}),
    };
  }

  private async handleAnonymize(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(dataOpsAnonymizePayloadSchema, msg, 'dataops:error', this.deps);
    if (!parsed) return;
    // The id of the request, as a backup and a restore run under theirs: the
    // page's Stop names the run by it. A fresh id per run left the page, and
    // its Stop, nothing to name it with. Refused in the words of where it was
    // asked: the page's confirmation, or the command line's flags.
    const voice = dataOpsVoiceOf(parsed);
    await this.mask(parsed, msg.id, {
      ...this.pageMaskingReplies(msg),
      accord: {
        acceptAutomation: parsed.acceptAutomation === true,
        acceptEmails: parsed.acceptEmails === true,
        muteAutomation: parsed.muteAutomation === true,
        acceptOtherMasking: parsed.acceptOtherMasking === true,
      },
      ...(voice ? { voice } : {}),
    });
  }

  /** Where a masking run of the DataOps page answers: the channels the page listens on. */
  private pageMaskingReplies(msg: InboundRequest): Omit<MaskingReplies, 'accord'> {
    return {
      origin: msg.type,
      refused: (err, options) =>
        sendHandlerError(this.deps, 'dataops:anonymize', 'dataops:error', msg, err, options),
      ended: (result) => {
        const response = buildResponse(this.deps, msg, 'dataops:anonymize:response', result);
        this.deps.broker.postToWebview(response);
        this.deps.log(`[TX] ${response.type} id=${response.id} status=${result.status}`);
        // The page shows a run's end through this notification and nothing
        // else: a run that left records unmasked, for whatever reason, says so,
        // as does one whose duplicate rules wrote what it keeps, or could not say.
        if (result.recordsNotMasked > 0 || duplicatesLeft(result.duplicates)) {
          sendNotification(
            this.deps,
            result.status === 'failure' ? 'error' : 'warning',
            'Anonymize',
            `${result.message}${result.errors[0] ? ` — e.g. ${result.errors[0].message}` : ''}`,
          );
        }
      },
    };
  }

  /** What a run in slices says, in the words of whoever reads it. */
  private get words(): SliceWords {
    const directory = this.backupRecords?.directory;
    const orgNameOf = (orgId: string): string => this.orgNameOf(orgId);
    const elsewhere = (set: BackupSet) => this.waiting.named(set.orgId, set.setId)?.elsewhere;
    return new SliceWords({ onCommandLine: this.onCommandLine, directory, orgNameOf, elsewhere });
  }

  /** The rows a page of a read takes in an org: 2,000 in a sandbox, 500 in production. */
  private pageSizeFor(orgId: string): number {
    const org = this.deps.orgManager.getOrg(orgId);
    return getQueryLimits(resolveOrgTier(org?.orgType === 'Sandbox' || org?.orgType === 'Scratch'))
      .defaultQueryLimit;
  }

  /**
   * The org's own figure of an object's records (`/limits/recordCount`),
   * standing in for a count it gave up on as too heavy, for a run in slices
   * that reads by Id and needs a count only to plan: approximate, said so.
   * Undefined for any other refusal, or when the org says nothing.
   */
  private async approximateCount(
    conn: Connection,
    objectApiName: string,
    err: unknown,
  ): Promise<number | undefined> {
    if (!tooHeavyToRead(err)) return undefined;
    try {
      const answer = await conn.request<unknown>(
        `/services/data/v${conn.version}/limits/recordCount?sObjects=${objectApiName}`,
      );
      const { recordCountsOf } = await import('../../modules/forge/WholeOrgDiscovery.js');
      const figure = recordCountsOf(answer)?.get(objectApiName);
      if (figure !== undefined) {
        this.deps.log(
          `[INFO] dataops:anonymize: the org gave up counting ${objectApiName}; its own figure, ` +
            `${figure}, plans the slices, approximate.`,
        );
      }
      return figure;
    } catch (readErr: unknown) {
      this.deps.log(
        `[WARN] dataops:anonymize: the org's figure of ${objectApiName} was not read: ` +
          extractErrorMessage(readErr),
      );
      return undefined;
    }
  }

  /**
   * A plan's requests against what the org has left today, as Forge's
   * Review weighs them (`apiBudgetCheckOf`): its `/limits`, read once.
   */
  private async apiBudgetFor(conn: Connection, requests: number): Promise<SlicePlan['apiBudget']> {
    const { apiBudgetCheckOf, readApiBudget } = await import('../../modules/forge/ForgeRunGate.js');
    const budget = await readApiBudget(conn).catch((err: unknown) => ({
      unread: extractErrorMessage(err),
    }));
    const check = apiBudgetCheckOf(requests, budget);
    return check.verdict === 'unread'
      ? { verdict: 'unread', unread: check.unread }
      : { verdict: check.verdict, remaining: check.remaining, max: check.max };
  }

  /** The plan of a run in slices over its counted objects, each with the fields its snapshots keep. */
  private async sliceRunPlan(
    described: MaskingDescribes,
    work: readonly MaskingWork[],
    size: number,
    pageSize: number,
  ): Promise<SlicesPlanned> {
    const inputs = [];
    for (const w of work) {
      if (w.tally.total === 0) continue;
      const { select } = await this.maskedFields(
        described,
        w.tally.objectApiName,
        this.maskingRules(w.objectName, w.objectRules),
        this.maskingRules(w.objectName, w.personRules),
      );
      inputs.push({
        objectApiName: w.tally.objectApiName,
        rows: w.tally.total,
        fields: select.split(',').length,
      });
    }
    return planSlices(inputs, size, pageSize, 'masking');
  }

  /** The key a set was masked with, the one kept for it or the window's; undefined when neither is. */
  private async keyOfSet({ setId, keyCheck }: BackupSet): Promise<string | undefined> {
    const kept = await this.runKeys?.load(setId).catch((err: unknown) => {
      this.deps.log(
        `[WARN] dataops:anonymize: the key of set ${setId} was not read: ${extractErrorMessage(err)}`,
      );
      return undefined;
    });
    const key = kept ?? this.maskingKey;
    return keyCheck !== undefined && runKeyCheck(key) !== keyCheck ? undefined : key;
  }

  /**
   * Take the snapshot of one slice, the org's clock read first: a row created
   * in its range after that is one no slice holds. A slice the org will not
   * read in time — a read too heavy for it, which fails before the slice
   * keeps a row — is read again halved, three times at most and never under a
   * hundred rows, and the size it was read with is kept with the slice.
   */
  private async snapshotSlice(
    conn: Connection,
    orgId: string,
    set: BackupSet,
    entry: BackupSetObject,
    slice: BackupSlice,
    options: {
      select?: string;
      bounds: SliceBounds;
      skip?: (row: BackupRecord) => boolean;
      stop: AbortSignal;
      onRequest: () => void;
      origin: string;
      /** Whether the org's clock is read first: not for a backup, which counts no late rows. */
      clock?: boolean;
    },
  ): Promise<SliceTaken> {
    let readSince: string | undefined;
    try {
      if (options.clock !== false) {
        readSince = new Date((await conn.soap.getServerTimestamp()).timestamp).toISOString();
        options.onRequest();
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops: the org's clock before slice ${slice.index} was not read: ` +
          extractErrorMessage(err),
      );
    }
    let size = slice.sizeUsed;
    for (let halved = 0; ; halved++) {
      const outcome = await this.takeBackup(
        slice.snapshotId,
        {
          orgId,
          objects: [entry.objectApiName],
          ...(entry.where !== undefined
            ? { wheres: new Map([[entry.objectApiName, entry.where]]) }
            : {}),
          ...(options.select !== undefined
            ? { fields: new Map([[entry.objectApiName, options.select]]) }
            : {}),
          // A masking reads the archived activities; a backup in slices, what a backup holds.
          ...(set.kind === 'masking' ? { scanAll: archivedAmong([entry.objectApiName]) } : {}),
          slice: {
            setId: set.setId,
            index: slice.index,
            bounds: options.bounds,
            size,
            ...(options.skip ? { skip: options.skip } : {}),
            onRequest: options.onRequest,
          },
        },
        options.origin,
        options.stop,
      );
      if (!('error' in outcome)) {
        const read = outcome.objects[0];
        return {
          rows: read?.recordCount ?? 0,
          read: read?.readCount ?? read?.recordCount ?? 0,
          ...(read?.lastId !== undefined ? { lastId: read.lastId } : {}),
          sizeUsed: size,
          ...(readSince !== undefined ? { readSince } : {}),
          ...(read ? { notes: notesOf(read) } : {}),
        };
      }
      if (outcome.cancelled)
        return { failed: outcome.error, code: ABORTED_BEFORE_START, cancelled: true };
      const heavy = tooHeavyToRead(outcome.error);
      if (!heavy) return { failed: outcome.error, code: SNAPSHOT_NOT_TAKEN };
      if (halved >= SLICE_HALVINGS || size <= SLICE_SIZE_FLOOR) {
        return { failed: outcome.error, code: SLICE_REFUSAL.readTooHeavy };
      }
      size = Math.max(SLICE_SIZE_FLOOR, Math.floor(size / 2));
      this.deps.log(
        `[INFO] dataops: the org would not read slice ${slice.index} of ${entry.objectApiName} ` +
          `in time; read again in ${size} records.`,
      );
    }
  }

  /**
   * What the count of a set's late rows reads (`lateRows.ts`).
   *
   * @param onRequest - Called after each request the org answered.
   * @param halted - Whether the run is to make no call more.
   * @param room - Throws, before each request, once the run sent as many as it may.
   * @param late - What tells those left with values, and who created them.
   */
  private lateRowsReads(
    conn: Connection,
    onRequest: (context: string) => void,
    halted: () => boolean,
    room: () => void,
    late: LateRecords,
  ): LateRowsReads {
    return {
      count: async (objectApiName, soql) => {
        room();
        const answer = await throughArchive(conn, objectApiName).query(soql);
        onRequest(`dataops:anonymize count ${objectApiName}`);
        return typeof answer.totalSize === 'number' ? answer.totalSize : 0;
      },
      late,
      page: async ({ objectApiName, where }, bounds, read) => {
        room();
        const page = await idPage(conn, objectApiName, where, bounds, LATE_IDS_A_PAGE, read);
        onRequest(`dataops:anonymize query ${objectApiName}`);
        return page;
      },
      held: (entry, slice) => this.heldInRange(entry, slice),
      halted,
      log: this.deps.log,
    };
  }

  /** The Ids held in a range by its slice and the slices of its late rows. */
  private async heldInRange(entry: BackupSetObject, range: BackupSlice): Promise<Set<string>> {
    const held = new Set<string>();
    for (const slice of entry.slices) {
      if (slice !== range && slice.lateOf !== range.index) continue;
      if (slice.state === 'pending') continue;
      for await (const batch of await this.backupBatches(slice.snapshotId, entry.objectApiName)) {
        for (const row of batch) if (typeof row.Id === 'string') held.add(row.Id);
      }
    }
    return held;
  }

  /**
   * Give up the set of slices of a template left open on an org: nothing more
   * is masked, its key and its checkpoint go, and its slices stay, as a
   * restore reads them, until the retention takes them. Nothing is written
   * to the org.
   */
  private async abandonSliceSet(set: BackupSet, replies: MaskingReplies): Promise<void> {
    const { orgId, templateId = '', setId } = set;
    if (this.sliceRunsOn.get(orgId) === setId) {
      replies.refused(new Error(this.busyMessage(orgId, '')), { code: BACKUP_BUSY });
      return;
    }
    set.state = 'abandoned';
    set.lastActivityAt = new Date().toISOString();
    this.sliceSets.save(set);
    const org = dataChangeOrgOfRegistry(this.deps, orgId);
    await keepDataChange(org, { kind: 'finished', of: set.setId }, this.deps.log, set.setId);
    new MaskingCheckpointStore(this.deps.configStore).clearSet({ orgId, templateId, setId });
    await this.runKeys?.delete(set.setId).catch((err: unknown) => {
      this.deps.log(
        `[WARN] dataops: the key of set ${set.setId} was not deleted: ${extractErrorMessage(err)}`,
      );
    });
    const reached = slicesReachedWords(setReached(set));
    const ways = this.words.ways(replies.voice);
    this.deps.log(`[INFO] dataops: set ${set.setId} given up, ${reached}`);
    replies.ended({
      templateId,
      status: 'success',
      recordsProcessed: 0,
      recordsFailed: 0,
      recordsNotMasked: 0,
      objects: [],
      message:
        `Set ${set.setId} given up: nothing more is masked. It had ${reached}. What it masked ` +
        `stays masked, each slice with its snapshot; ${ways.restore(set.setId)} until the retention ` +
        'deletes them. The records no slice reached keep their values.',
      errors: [],
      abandoned: true,
      slices: sliceSetResultOf(set, { requestsSpent: 0 }),
    });
  }

  /**
   * Mask an org as the template says, the DataOps page's run and a
   * pipeline's alike: every object counted, every field its template names
   * found (`uncoveredBy`), the user's access to each field it writes
   * checked, Production Guard consulted, the snapshot taken when
   * asked, then the rows masked page by page, two hundred an update, with
   * where the run got kept for a resume when it stops short. Each refusal and
   * the run's end are recorded in the audit trail here, and said through
   * `asked`: once the lease of its mute was given back, when it held one.
   *
   * @param payload - The run as it was asked for.
   * @param operationId - The id it runs under: its registry entry, its
   *   checkpoint and the name of its snapshot.
   * @param asked - Where the run says why it stopped and how it ended.
   * @param signal - A pipeline step's: aborted, the run stops as the page's
   *   Stop stops it.
   */
  private async mask(
    payload: MaskingAsked,
    operationId: string,
    asked: MaskingReplies,
    signal?: AbortSignal,
  ): Promise<void> {
    // What the run sends, counted with the command's it is of, or on its own.
    const requests = tallyInForce();
    if (requests === undefined) {
      return tallied(new RequestTally(), () => this.mask(payload, operationId, asked, signal));
    }
    const room = new RequestRoom(requests, payload.maxRequests);
    /** The lease of the mute it was asked for, held from before its snapshot to its end. */
    let held: HeldMute | undefined;
    /** Its answer, once its lease is given back: what it took back said with it. */
    const deferred: { answer?: (released: MutedAutomation | undefined) => void } = {};
    /** What its lease gave back, once given back: once, whichever way the run ends. */
    let givenBack: { released: MutedAutomation | undefined } | undefined;
    // Given back before the run is said ended anywhere: Live Operations and
    // `operation:completed` said a masking that muted had ended while the set
    // it had assigned was still assigned.
    const giveBack = async (): Promise<MutedAutomation | undefined> => {
      givenBack ??= {
        released: await room.forMute(() => this.releaseMute(held, payload.orgId)),
      };
      return givenBack.released;
    };
    // A run's answer left while its lease was held: on the trap org, the
    // page was told the masking had ended while the bypass it had assigned
    // was still assigned, and its answer named nothing taken back. Forge,
    // Sync, Seed and Autopilot give theirs back before their result
    // (`writePathOrderDefects`); so does the run, however it ends once it
    // holds one. A run that began answers last too, once the fields it
    // masked are kept for the org's checkpoints: its answer left first, and a
    // host that closed on it, as a gate's did, kept no line of the masking
    // for a rewind to read.
    const answersAtEnd = (): boolean => held !== undefined || begun;
    const replies: MaskingReplies = {
      ...asked,
      refused: (err, options) => {
        if (!answersAtEnd()) {
          asked.refused(err, options);
          return;
        }
        deferred.answer ??= (released) =>
          asked.refused(
            err,
            released
              ? { ...options, extraPayload: { ...options.extraPayload, mutedAutomation: released } }
              : options,
          );
      },
      ended: (result) => {
        if (!answersAtEnd()) {
          asked.ended(result);
          return;
        }
        deferred.answer ??= (released) =>
          asked.ended(released ? { ...result, mutedAutomation: released } : result);
      },
    };
    // Follows the object in progress (see handleBackup).
    const failure: OperationFailureContext = { module: 'dataops', operation: replies.origin };

    // A template the user saved is applied the way one that ships is. The
    // automatic one gets its rules once the guard is there to ask.
    let template = this.findTemplate(payload.templateId);
    /** Of the automatic template, the rules the run masks with, drawn from the org. */
    let automatic: AutomaticMaskingPlan | undefined;
    /** Of a resume of it, the fields personal in the org since that run began, which it leaves. */
    let since: RecognizedSince | undefined;
    /** What a checkpoint of the run keeps of what it was asked, and the automatic template's rules, which no store holds. */
    const rulesKept = (): { asked: AskedOfMasking; rules?: AnonymizationTemplateRule[] } => ({
      asked: askedOfMasking(payload, plannedObjects),
      ...(template !== undefined && automatic !== undefined ? { rules: [...template.rules] } : {}),
    });
    /** What the run is, as its note and its snapshot keep it (`maskingRebuilt.ts`). */
    const runKept = (snapshot: boolean): MaskingRunKept => ({
      fingerprint,
      objects: tallies.map((t) => t.objectApiName),
      snapshot,
      ...(purge ? { purge: true } : {}),
      ...rulesKept(),
    });
    /** The objects the run addresses: Account joins them once the org says it has person accounts. */
    let plannedObjects = plannedAnonymizeObjects(payload, template);

    /** The masking run as the audit trail records it: read from the org, written back to it. */
    const filedUnder = runOrgIdOf(payload.orgId, this.deps.orgManager);
    const run: WriteRun = {
      action: 'anonymize_execute',
      module: 'dataops',
      operationId,
      orgId: filedUnder,
      outcome: 'failure',
      source: { origin: 'org', orgId: filedUnder },
    };
    /** What tells the other windows and command lines of this machine that it goes on. */
    const noted = new MaskingNoted(run);
    /** Per object, the rows it held and what the run did with them so far. */
    const tallies: MaskingTally[] = [];
    /** What the org's checkpoints learn of the run: the fields it writes back masked. */
    const forCheckpoints = new MaskingKept(
      operationId,
      () => dataChangeOrgOfRegistry(this.deps, payload.orgId),
      this.deps.log,
    );
    /** Per object, its rules, its counts, and how far the run got through it. */
    const work: MaskingWork[] = [];
    /** The filter the run holds the rows of its one object to, if it was given one. */
    const where = filterOf(payload);
    /** What a checkpoint of this run is good for: its rules, its objects and its filter. */
    let fingerprint = template ? maskingFingerprint(template.rules, plannedObjects, where) : '';
    /**
     * Whether every object the run addresses has been counted and the guard
     * let it go ahead: until then, how many rows a run that stops leaves is
     * not said.
     */
    let counted = false;
    /**
     * True from the moment the run is announced until its end is recorded: it
     * stops at the first object it may not write, and must still be recorded.
     */
    let unrecorded = false;
    /**
     * Whether the run was announced: from then on, where it got is kept, or
     * forgotten, when it ends — however it ends.
     */
    let begun = false;
    /** Whether the end of the run already kept or forgot where it got. */
    let checkpointSettled = false;
    /** The engine the run masks with, once made: what it drew is kept for a resume. */
    let drawing: AnonymizationEngine | undefined;
    /** What the run writes ahead of each call, outside slices: a run killed is resumed from it. */
    let journal: MaskingWriteAhead | undefined;
    /**
     * The snapshot taken before the first write, when the request asked for
     * one: every answer of the run names it, a failure's too, since that is
     * when a restore is wanted.
     */
    let snapshot: { operationId: string; totalRecords: number } | undefined;
    /**
     * Of a resume of whole objects, the run it carries on: the first one,
     * whose snapshot holds what every resume writes over. A checkpoint the
     * resume leaves keeps its id, which the next resume names and whose
     * snapshot its verification reads; the run's entry names it too.
     */
    let carriesOn: string | undefined;
    /** Of a run whose values are kept first, in no slice: the records its snapshot holds. */
    let copies: HeldBySnapshot | undefined;
    /**
     * Of a run in slices, its set as its manifest keeps it, once opened or
     * resumed: each slice's snapshot, how far its masking got, what it left.
     */
    let sliceSet: BackupSet | undefined;
    /** Requests the set's runs sent before this one. */
    let requestsBefore = 0;
    /** Those sent before the first write: what a resume of the run sends too. */
    let sentBeforeWrite = 0;
    /** Why a run in slices stopped between two of them before its last, if it did. */
    let sliceStop: SliceStop | undefined;
    /** What the duplicate rules wrote for the slices ended, read as each one ended. */
    let slicesDuplicates: MaskingDuplicatesWritten | undefined;
    /** Whether this run holds the org's lock of backups and restores, for a run in slices. */
    let holdsLock = false;
    /** Of a run in slices, the objects whose rows created during it the org would not count. */
    let lateUnread: string[] = [];
    /**
     * Of a run asked to delete the field history of what it masks, or the
     * resume of one: the deletes it makes after each page it writes.
     */
    let purge: HistoryPurge | undefined;
    /** What the run's answer says of field history, once it deletes any. */
    const historySaid = (): {
      history?: { purge: true; objects: ReturnType<HistoryPurge['result']> };
    } => (purge ? { history: { purge: true, objects: purge.result() } } : {});
    /** What a checkpoint of the run keeps of the history it has still to delete. */
    const historyKept = (): { history?: NonNullable<MaskingCheckpoint['history']> } =>
      purge ? { history: { purge: true, pending: purge.pending() } } : {};
    /**
     * Aborted by the registry: a cancel of the run, the window closing. A run
     * was never registered, so nothing could stop it, and it masked every
     * batch of every object to its end.
     */
    const stop = new AbortController();
    /** Settles the promise the registry watches, so it stops listing the run. */
    let settleRun: (error?: unknown) => void = () => {};
    /** What the run failed on, read by `settleRun` in `finally`. */
    let runError: unknown;
    /** Its entry in Live Operations, once it is listed. */
    let live: LiveRun | undefined;
    /**
     * What the active duplicate rules of the objects it masks — as the read
     * before its question found them — write during the run, for the records
     * it masks: read once its last write of such an object is in, and said
     * with its result. None until the run's gate has read them.
     */
    let duplicatesWatch: DuplicatesWatch | undefined;
    /**
     * What the duplicate rules wrote for the records it masked, read once
     * their reports had time to land, however the run ends: nothing until it
     * reaches the org, nor when it masked no record of an object that has one.
     * Never throws.
     */
    const duplicatesOfRun = async (): Promise<MaskingDuplicatesWritten | undefined> =>
      addDuplicates(slicesDuplicates, await room.forRules(async () => duplicatesWatch?.read()));
    // Held under its id from the request on: the page's Stop can come while
    // the run counts its rows, waits on Production Guard's question or takes
    // its snapshot, before it is registered, and a stop then is taken: the
    // run writes nothing.
    const pending = this.deps.infraServices?.backgroundRegistry?.holdUntilStart(operationId);
    pending?.signal.addEventListener('abort', () => stop.abort(), { once: true });
    // A pipeline's step stops the run as the page's Stop does: before its
    // first write, nothing is written; after, at the next batch.
    const onStepAbort = (): void => stop.abort();
    if (signal?.aborted) stop.abort();
    signal?.addEventListener('abort', onStepAbort, { once: true });
    /**
     * Stop a run the user stopped before its first write, as every write path
     * records such a stop and tells the page: under the code that says so.
     */
    const stoppedBeforeStart = async (): Promise<void> => {
      recordWriteRun(this.deps, {
        ...run,
        outcome: 'stopped',
        source: undefined,
        code: ABORTED_BEFORE_START,
      });
      const message = 'The masking run was cancelled before it wrote anything.';
      replies.refused(new Error(message), {
        code: ABORTED_BEFORE_START,
        ...(snapshot ? { extraPayload: { snapshot } } : {}),
      });
      await giveBack();
      sendOperationCompleted(this.deps, operationId, { aborted: true });
    };

    /**
     * End the run on what it failed on, on both channels the page listens on.
     * Once every object was counted, both say what the run masked before it
     * stopped and, per object, how many rows still hold their original values:
     * a run that failed half-way through used to say only what the org said,
     * and nothing told the user half the org was still unmasked.
     */
    const failRun = (
      err: unknown,
      retryable: boolean,
      duplicates?: MaskingDuplicatesWritten,
    ): void => {
      runError = err;
      const reason = extractErrorMessage(err);
      const totals = maskingTotals(tallies);
      const left = counted && totals.recordsNotMasked > 0;
      // What its duplicate rules wrote for what it masked before it stopped,
      // said as a finished run says it: a failure said nothing of the sets
      // they wrote.
      const duplicatesSaid = maskingDuplicatesSentence(duplicates, this.orgNameOf(payload.orgId));
      // Rows read back that held what the call had sent are done, not masked by this run.
      const readBack = resumes.alreadyMaskedOf(tallies);
      const extraPayload = {
        ...(counted ? { ...totals, ...readBack, objects: maskingResultObjects(tallies) } : {}),
        ...(snapshot ? { snapshot } : {}),
        ...(duplicates ? { duplicates } : {}),
        ...historySaid(),
        ...(sliceSet
          ? { slices: sliceSetResultOf(sliceSet, { requestsSpent: requests.sent() }) }
          : {}),
      };
      const told =
        (left
          ? `${reason} — ${maskedWords(tallies)} before it stopped; ` +
            `${totals.recordsNotMasked} still hold their original values ` +
            `(${leftByObject(tallies)}).`
          : reason) + resumes.alreadyMaskedSentence(tallies);
      replies.refused(
        told !== reason || duplicatesSaid
          ? new Error(duplicatesSaid ? `${told} ${duplicatesSaid}` : told)
          : err,
        { code: stopCode(err), extraPayload },
      );
      sendOperationFailed(this.deps, operationId, reason, retryable, {
        context: failure,
        extraPayload,
      });
      live?.fail(reason);
    };

    /**
     * Keep where the run got when it left rows holding their original values,
     * so that Resume masks only those; forget it once nothing is left. A run
     * masks every row it reads, and a second run over rows the first one
     * masked masks them again: an address it hashed is still an address, and
     * is hashed once more, so the same address no longer gives the same
     * pseudonym on Contact and on Lead.
     *
     * Kept outside the org: losing it costs a resume, never the run's result,
     * so a store that cannot keep it is logged and the run ends as it did.
     *
     * @returns Whether a run of this template on this org can now be resumed.
     */
    const settleCheckpoint = (): boolean => {
      checkpointSettled = true;
      // A run of every record read to its end says where the org stands, whatever died before it.
      const whole = carriesOn === undefined && !sliceSet && tallies.every((t) => t.done);
      const { line } = rulesKept().asked;
      const checkpoints = this.journals.settling(operationId, whole, { line, fingerprint });
      // What it left for want of a copy, a resume would find in no snapshot either.
      const toResume = rowsToResume(tallies);
      // A call whose answer never came may have changed the org as well.
      const handled = tallies.reduce(
        (sum, t) => sum + t.masked + t.nothingToMask + t.refused + t.unanswered,
        0,
      );
      // The masked records whose field history a stop came before: a resume deletes it.
      const historyLeft = (purge?.pending().length ?? 0) > 0;
      try {
        // A set of slices done, or given up, is resumed no more.
        if (
          (toResume === 0 && sliceSet?.state !== 'open' && !historyLeft) ||
          (sliceSet !== undefined && sliceSet.state !== 'open')
        ) {
          checkpoints.clear(payload.orgId, payload.templateId);
          journal?.end();
          return false;
        }
        // A run that handled no row changed nothing in the org: where the run
        // before it stopped is still where the org stands. A set of slices
        // left open is resumed from its own checkpoint, kept whatever the run did.
        // A run that deletes field history keeps what it has still to delete.
        if (handled === 0 && sliceSet === undefined && !purge) {
          journal?.end();
          checkpoints.unmark(payload.orgId, payload.templateId);
          const kept = this.journals.adopted(payload.orgId, payload.templateId);
          return kept.load(payload.orgId, payload.templateId, fingerprint) !== undefined;
        }
        const objects = withRefusedToStay(work);
        if (refusedCount(objects) > MAX_CHECKPOINT_REFUSED) {
          this.deps.log(
            `[WARN] dataops:anonymize ${operationId}: ${refusedCount(objects)} record(s) the org ` +
              'refused, or that were created during the run, are more than a resume retries ' +
              `(${MAX_CHECKPOINT_REFUSED}): only a full run masks them.`,
          );
          checkpoints.clear(payload.orgId, payload.templateId);
          journal?.end();
          return false;
        }
        checkpoints.save({
          id: carriesOn ?? operationId,
          orgId: payload.orgId,
          templateId: payload.templateId,
          fingerprint,
          savedAt: new Date().toISOString(),
          objects,
          left: toResume,
          // The names the run made up, counted: a resume gives none of them
          // again. A resume of a run that kept none adds its own to nothing.
          ...(drawing ? { namesGiven: drawing.namesGiven() } : {}),
          ...(sliceSet ? { setId: sliceSet.setId } : { snapshot: copies !== undefined }),
          ...historyKept(),
          ...rulesKept(),
        });
        journal?.end();
        return true;
      } catch (err: unknown) {
        journal?.release();
        this.deps.log(
          `[WARN] dataops:anonymize ${operationId}: where the run stopped was not kept: ` +
            extractErrorMessage(err),
        );
        return false;
      }
    };

    /**
     * Of a run in slices, keep its set's manifest and where the run is in it,
     * as each slice is taken and as each ends: a run stopped in a slice, or
     * between two, is resumed from them. The checkpoint holds the slice it
     * was masking and the last row of its file the org answered for.
     */
    const keepSlicePosition = (): void => {
      if (!sliceSet) return;
      sliceSet.lastActivityAt = new Date().toISOString();
      sliceSet.requestsSpent = requestsBefore + requests.sent();
      this.sliceSets.save(sliceSet);
      try {
        new MaskingCheckpointStore(this.deps.configStore).save({
          id: operationId,
          orgId: payload.orgId,
          templateId: payload.templateId,
          fingerprint,
          savedAt: new Date().toISOString(),
          objects: work.map((w) => w.progress),
          left: rowsToResume(tallies),
          ...(drawing ? { namesGiven: drawing.namesGiven() } : {}),
          setId: sliceSet.setId,
          ...historyKept(),
          ...rulesKept(),
        });
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] dataops:anonymize ${operationId}: where the run is in set ${sliceSet.setId} ` +
            `was not kept: ${extractErrorMessage(err)}`,
        );
      }
    };

    /**
     * Refuse a run whose bound does not reach the end of its first slice,
     * before it writes anything: the number that does, or, its reads cut by
     * the bound, about.
     */
    const refuseTooLow = (needed?: number): void => {
      const code = SLICE_REFUSAL.requestsTooLow;
      const about = aboutFirstSlice(tallies, this.backupCap(), this.pageSizeFor(payload.orgId));
      const message = boundTooLowMessage({
        most: room.most ?? 0,
        needed: needed ?? about,
        cut: needed === undefined,
        resumes: payload.resumeFrom !== undefined,
        onPage: replies.voice === 'page',
      });
      recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined, code });
      replies.refused(new Error(message), {
        code,
        extraPayload: { requestsNeeded: needed ?? about },
      });
      sendOperationFailed(this.deps, operationId, message, false, {
        context: failure,
        authored: true,
      });
    };

    try {
      const guard = this.deps.infraServices?.productionGuard;
      if (!guard) {
        this.refuseWithoutGuard(
          (err, options) => replies.refused(err, options),
          operationId,
          failure,
          run,
        );
        return;
      }
      // Before the template is looked for: its set is given up once it is gone.
      if (payload.abandon === true) {
        await giveUpMasking(this.waiting, payload, replies, {
          orgName: this.orgNameOf(payload.orgId),
          onCommandLine: this.onCommandLine,
          restore: this.words.ways(replies.voice).restore,
          isKept: (id) => this.deps.configStore.has(`backup:${id}`),
          log: this.deps.log,
          giveUpSet: (set) => this.abandonSliceSet(set, replies),
        });
        return;
      }
      // The automatic template's rules: those of the stopped run it resumes,
      // or those Preview showed, read from the org if it showed none, and for
      // a pipeline, which nobody showed any. The next run reads the org again.
      if (template !== undefined && isAutomaticTemplate(template)) {
        const { orgId, objects, resumeFrom } = payload;
        const read = replies.voice === 'step' ? 'again' : 'kept';
        const resumes = resumeFrom !== undefined ? payload : undefined;
        const planned = await this.automaticPlans.ofRun(orgId, objects, read, resumes);
        if ('changed' in planned) {
          replies.refused(new Error(planned.changed), { code: MASKING_RULES_CHANGED });
          return;
        }
        if (resumeFrom) since = await this.automaticPlans.since(orgId, objects, planned);
        this.automaticPlans.forget(orgId);
        template = planned.template;
        automatic = planned.plan;
        plannedObjects = plannedAnonymizeObjects(payload, template);
        fingerprint = maskingFingerprint(template.rules, plannedObjects, where);
        // Said in the trail: the run masked every personal field, its rules drawn from the org.
        run.details = { ...run.details, anonymizeEverything: true };
      }
      // Before anything is counted: an unknown template has nothing to count.
      if (!template) {
        replies.refused(templateNotFound(payload.templateId), { code: TEMPLATE_NOT_FOUND });
        return;
      }

      /**
       * The objects the run addresses with Account planned for its person
       * accounts, and what a checkpoint of that run is good for: which of the
       * two plans holds is the org's to say, asked once it is reached.
       */
      const withPersons = personRowsOnly(payload, template, ACCOUNT)
        ? plannedAnonymizeObjects(payload, template, true)
        : undefined;
      const sets = this.sliceSets;
      /**
       * The set of slices of this template left open on the org, if one is:
       * a new run would mask again what its slices masked, and write over the
       * checkpoint that says where it stopped.
       */
      const openSet = sets.openFor(payload.orgId, payload.templateId);
      /** What a checkpoint of a run over these objects is good for, in slices of `size` when given. */
      const rulesOfRun = template.rules;
      const fingerprintOf = (objects: readonly string[], size?: number): string =>
        maskingFingerprint(rulesOfRun, objects, where, size);
      const plans = withPersons ? [plannedObjects, withPersons] : [plannedObjects];
      const fingerprints = plans.flatMap((objects) => [
        fingerprintOf(objects),
        ...(openSet ? [fingerprintOf(objects, openSet.size)] : []),
      ]);
      const refuseResume = (why?: string): void =>
        replies.refused(
          new Error(
            why ??
              'There is nothing to resume: the run has finished since, another run of these ' +
                'objects and this filter has stopped since, its rules have changed, or the ' +
                'slices it masked expired. Apply masks every record of its objects.',
          ),
          { code: NOTHING_TO_RESUME },
        );
      /** Refuse the run before anything is counted, under its code, and record it so. */
      const refuseBeforeCount = (code: string, message: string): void => {
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined, code });
        replies.refused(new Error(message), { code });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
        });
      };

      const { orgId, templateId } = payload;
      /** Where the run this one resumes stopped; a run asked for whole starts from nothing. */
      let resumed: MaskingCheckpoint | undefined;
      // Where a run killed before this one got, from its journal, before anything is read of it.
      const lines = plans.map((objects) => maskingLineOf(objects, where));
      const { checkpoints, refusal } = this.journals.reading(orgId, templateId, lines);
      const beside = this.waiting.beside(orgId, templateId);
      if (payload.resumeFrom !== undefined) {
        resumed = fingerprints
          .map((kept) => checkpoints.load(orgId, templateId, kept, payload.resumeFrom))
          .find((checkpoint) => checkpoint !== undefined);
        // Another run since, a run that finished, or rules edited since: what
        // the page offered to resume is not where the org stands, and a run
        // from the first row would mask again what was masked. Of whole
        // objects, a journal or a run's note can say so too, named.
        const notWhole = payload.slices === true || resumed?.setId !== undefined;
        if (!resumed || (!notWhole && refusal !== undefined)) {
          refuseResume(notWhole ? undefined : refusal);
          return;
        }
        // A run in slices resumes its set, open; a run of the whole object
        // resumed in slices would leave the rows it masked in no snapshot.
        if (
          (resumed.setId !== undefined && resumed.setId !== openSet?.setId) ||
          (resumed.setId === undefined && payload.slices === true)
        ) {
          refuseResume(
            resumed.setId === undefined
              ? 'The run this one resumes was not in slices: it resumes as it ran, without ' +
                  'slices, or Apply masks every record of its objects in slices. Nothing was masked.'
              : undefined,
          );
          return;
        }
        if (resumed.setId === undefined) carriesOn = resumed.id;
        else {
          // Its set masked by another program now, whatever this run accepts beside it.
          const elsewhere = this.waiting.named(orgId, resumed.setId)?.elsewhere;
          if (elsewhere) {
            const of = { orgId, templateId, apply: this.applyWord() };
            refuseResume(resumes.resumeRefusals.markAlive(of, elsewhere));
            return;
          }
        }
        const uncopied = await this.snapshotLost(resumed);
        if (uncopied !== undefined) {
          refuseResume(uncopied.message);
          // Never to be resumed, what the store kept of it is of no use.
          if (uncopied.gone) this.journals.forget(orgId, templateId, resumed.id);
          return;
        }
      }
      // A new run of the template while its set of slices is open is refused
      // before anything is counted: the run is resumed, or the set given up. A
      // run of whole objects that stopped, of others, is resumed beside it.
      if (openSet && !resumed) {
        refuseBeforeCount(SLICE_REFUSAL.runOpen, this.words.runOpen(openSet, replies.voice));
        return;
      }
      /** Of a run in slices, the rows a slice holds: the set's, or the cap of a snapshot now. */
      const sliceSize =
        resumed?.setId !== undefined
          ? openSet?.size
          : payload.slices === true
            ? this.backupCap()
            : undefined;
      fingerprint = fingerprintOf(plannedObjects, sliceSize);
      if (sliceSize !== undefined && !this.backupRecords) {
        refuseBeforeCount(
          SLICE_REFUSAL.needsStore,
          'A run in slices writes each slice to the backup files, and this host keeps none. ' +
            'Nothing was masked.',
        );
        return;
      }
      /**
       * The key the run masks with: its set's, kept until the set ends, for a
       * run in slices resumed; the window's otherwise.
       */
      let runKey = this.maskingKey;
      if (resumed?.setId !== undefined && openSet) {
        const kept = await this.keyOfSet(openSet);
        if (kept === undefined) {
          refuseBeforeCount(SLICE_REFUSAL.keyLost, this.words.keyLost(openSet, replies.voice));
          return;
        }
        runKey = kept;
        sliceSet = openSet;
        requestsBefore = openSet.requestsSpent;
      }

      const conn = await getJsforceConnection(
        payload.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      requests.count(conn);
      // One answer per object for the whole run, whatever asks: see `describedOnce`.
      const described = describedOnce(conn);
      if (withPersons && (await orgHasPersonAccounts(described, this.deps.log))) {
        plannedObjects = withPersons;
        fingerprint = fingerprintOf(withPersons, sliceSize);
      }
      // The run resumed planned other objects than the org now gives: its
      // person accounts came or went since.
      if (resumed && resumed.fingerprint !== fingerprint) {
        refuseResume();
        return;
      }

      /** The org's API usage, once it passed the line past which the run makes no call. */
      let apiLimit: SforceLimitInfo | undefined;
      /** Log the org's API usage after a call, and keep it once it passes that line. */
      const noteApiUsage = (context: string): void => {
        noted.goesOn();
        const usage = checkApiLimits(conn.limitInfo, context);
        if (usage && usage.usagePercent >= MASKING_API_STOP_PERCENT) apiLimit ??= usage;
      };
      /** Where the org's API usage stood when the run stopped on it, if it did. */
      const usageAtStop = (): SforceLimitInfo | undefined => apiLimit;
      /** Whether the run is to make no call more: a cancel, or the org's day. */
      const halted = (): boolean => stop.signal.aborted || usageAtStop() !== undefined;

      // Every object is counted before the guard is asked and before anything
      // is written. The guard was asked first, with no count: a production
      // confirmation said 'UPDATE an unknown number of records', and the
      // warning past 50 000 rows never fired on a sandbox, whose tier only
      // warns. The progress counts rows against these totals, and a run that
      // stops says from them how many rows of each object it left. A resume
      // counts what the run it resumes left: the rows past where it stopped,
      // and the ones the org refused.
      /** Whether the run is to make no call more: {@link halted}, or its own bound, which left one unsent. */
      const spent = (): boolean => halted() || requests.cut || !room.has(1);
      /** Whether the lines of history left are left for a resume: it deletes, then counts. */
      const purgeStops = (): boolean => halted() || !room.has(2);
      const orgClock = clockUnless(spent, conn);
      /** Of a run in slices, whether its bound, or the org's day, stops it before so many requests more. */
      const noRoomFor = (more: number): boolean => {
        const usage = checkApiLimits(conn.limitInfo, 'dataops:anonymize slices');
        const stopped = sliceBudgetStop(room, usage ?? undefined, more, replies.voice === 'page');
        sliceStop = stopped ?? sliceStop;
        return stopped !== undefined;
      };
      /** Whether its bound alone does, inside a slice or as one is read. */
      const outOfRoom = (more: number, inSlice = true): boolean => {
        if (sliceSet === undefined || room.most === undefined || room.has(more)) return false;
        const estimate = more + room.owed();
        const onPage = replies.voice === 'page';
        sliceStop = pastBound({ sent: room.sent(), estimate, most: room.most, onPage, inSlice });
        return true;
      };
      /** The most two hundred records send as they are written: their update, and the reads beside it. */
      const batchRequests = (objectApiName: string, peopleReads: number): number =>
        // Of the first one a duplicate rule covers, the org's clock and the reads of what it wrote.
        1 +
        peopleReads +
        (duplicatesWatch?.covers(objectApiName) === true && duplicatesWatch.held() === 0
          ? 1 + RULES_READS
          : 0);
      const fieldsOf = async (name: string) => (await described.describe(name)).fields;
      const inForce = template;
      const maskedOf = (name: string) =>
        this.maskedFields(
          described,
          name,
          this.maskingRules(name, rulesOfObject(inForce, name), runKey),
          this.maskingRules(name, personRulesOfObject(inForce, name), runKey),
        );
      const late = new LateRecords({
        fields: fieldsOf,
        runUser: async () => {
          if (!room.has(IDENTITY_REQUESTS)) return undefined;
          return readRunUser(() => conn.identity(), operationId);
        },
        masked: maskedOf,
      });
      const inBound = (): void => {
        if (room.has(1)) return;
        throw new Error(`the run had sent the ${payload.maxRequests} requests it was given`);
      };
      const lateReads = this.lateRowsReads(conn, noteApiUsage, halted, inBound, late);
      // What came during the runs before and was not counted is, and masked by this one.
      if (sliceSet) await countLateRows(lateToCount(sliceSet), lateReads);
      /** The objects of a run in slices counted by the org's approximate figure. */
      const approximate = new Set<string>();
      for (const objectName of plannedObjects) {
        const objectRules = rulesOfObject(template, objectName);
        const personRules = personRulesOfObject(template, objectName);
        if (objectRules.length === 0 && personRules.length === 0) continue;
        const safeObj = sanitizeSoqlObjectName(objectName);
        const objectWhere = whereOfObject(payload, template, objectName);
        failure.objectName = safeObj;
        const from = resumed?.objects.find((o) => o.objectApiName === safeObj);
        const progress = copyOf(from ?? { objectApiName: safeObj, done: false, refused: [] });
        let toRead = 0;
        /** Count the rows past `afterId`, or say why the run ends on a count the org gave up. */
        const countOrStop = async (afterId: string | undefined): Promise<number> => {
          try {
            const counted = await this.countRows(conn, safeObj, afterId, objectWhere);
            noteApiUsage(`dataops:anonymize count ${safeObj}`);
            return counted;
          } catch (err: unknown) {
            if (err instanceof RequestBoundError) throw err;
            // A run in slices reads its slices by Id, and needs no count but
            // the plan's: the org's own figure stands in for one it gave up,
            // said to be approximate.
            const figure =
              sliceSize !== undefined && afterId === undefined && objectWhere === undefined
                ? await this.approximateCount(conn, safeObj, err)
                : undefined;
            if (figure !== undefined) {
              approximate.add(safeObj);
              return figure;
            }
            // Before the guard is asked and before anything is written: the
            // run ends here, and is recorded as a failure with the object and
            // the org's reason, as a run a check of its own stops is. Once
            // the counts came before the guard, such a run left no entry.
            const refusal = countGaveUp(err, {
              orgId: payload.orgId,
              objectApiName: safeObj,
              onCommandLine: this.onCommandLine,
            });
            recordWriteRun(this.deps, {
              ...run,
              outcome: 'failure',
              source: undefined,
              objects: [emptyCounts(safeObj)],
              code: refusal.code,
              details: { reason: orgReasonCode(err) },
            });
            throw refusal;
          }
        };
        /** Of a set of slices resumed, the object as the set keeps it. */
        const entry = sliceSet?.objects.find((o) => o.objectApiName === safeObj);
        if (entry) {
          // What its slices left — the rest of the slice it stopped in, the
          // rows the org refused, those created late in a range masked — and
          // the rows past its last slice.
          toRead = rowsLeftInSlices(entry);
          const past = entry.done ? 0 : await countOrStop(sliceCursorOf(entry));
          countedPast(entry, approximate.has(safeObj) ? undefined : past);
          toRead += past;
          progress.done = toRead === 0;
        } else if (!progress.done) {
          // One with none left is not done until it is read again, as the run ends.
          toRead = await countOrStop(progress.afterId);
        }
        const total = toRead + progress.refused.length + (progress.unconfirmed?.length ?? 0);
        const tally: MaskingTally = {
          objectApiName: safeObj,
          total,
          masked: 0,
          nothingToMask: 0,
          refused: 0,
          unanswered: 0,
          done: total === 0,
        };
        takeUpKept({ tally, progress });
        tallies.push(tally);
        work.push({
          objectName,
          ...(objectWhere !== undefined ? { where: objectWhere } : {}),
          objectRules,
          personRules,
          tally,
          progress,
        });
      }
      const grandTotal = tallies.reduce((sum, t) => sum + t.total, 0);

      // A run masks every field its template names on the rows it reads, or
      // nothing. Before the guard is asked and before anything is written.
      const uncovered = await this.uncoveredBy(
        described,
        template,
        plannedObjects,
        work,
        resumed && (resumed.setId === undefined ? 'run' : 'set'),
      );
      if (uncovered) {
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: uncovered.code,
        });
        replies.refused(new Error(uncovered.message), {
          code: uncovered.code,
          extraPayload: { ...uncovered.gaps },
        });
        sendOperationFailed(this.deps, operationId, uncovered.message, false, {
          context: failure,
          authored: true,
        });
        return;
      }

      // Whether the user may write every object and field the run masks,
      // before anything is asked or written: checked object by object as the
      // run reached each one, a refusal stopped it after the objects before
      // it were masked, and named only the first object it could not write.
      const denials = await maskingWritesDenied(
        described,
        work
          .filter((w) => w.tally.total > 0)
          .map((w) => ({
            objectApiName: w.tally.objectApiName,
            rules: [...w.objectRules, ...w.personRules],
          })),
      );
      if (denials.length > 0) {
        const reason = crudFlsDenials(denials);
        this.deps.log(`[WARN] CRUD/FLS check failed for anonymize ${operationId}: ${reason}`);
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CRUD_FLS_DENIED,
        });
        replies.refused(new Error(reason), { code: CRUD_FLS_DENIED });
        sendOperationFailed(this.deps, operationId, reason, false, {
          context: failure,
          authored: true,
        });
        return;
      }

      /**
       * Keep what the Ids of an object found empty begin with, for a run to be
       * resumed: nothing it read says whose records an undelete brings back.
       */
      const nameFoundEmpty = async (): Promise<void> => {
        for (const { tally, progress } of work) {
          if (tally.total > 0 || progress.afterId !== undefined) continue;
          const found = await described.describe(tally.objectApiName).catch(() => undefined);
          if (found?.keyPrefix) progress.keyPrefix = found.keyPrefix;
        }
      };

      /** Refuse the run before its first write, under its code, and record it so. */
      const refuseBeforeWrite = (
        code: string,
        message: string,
        alsoRefused: DataOpsAutomationRefusal[] = [],
        said: Record<string, unknown> = {},
      ): void => {
        // What it is refused over may be what the bound left unread.
        if (requests.cut) return refuseTooLow();
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined, code });
        const { extraPayload } = alsoRefusedPayload({ alsoRefused });
        replies.refused(new Error(message), { code, extraPayload: { ...said, ...extraPayload } });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
        });
      };
      // The snapshot of a field the user reads masked would keep the mask as
      // its value, which a restore writes over the field.
      if (payload.snapshot === true || sliceSize !== undefined) {
        const unkept = await this.encryptedNotKept(
          conn,
          described,
          work.filter((w) => w.tally.total > 0),
          replies.voice === 'page',
        );
        if (unkept !== undefined) {
          refuseBeforeWrite(SNAPSHOT_NOT_TAKEN, unkept.message, [], {
            fieldsReadMasked: unkept.fields,
            ...(unkept.unread !== undefined ? { permissionUnread: unkept.unread } : {}),
          });
          return;
        }
      }
      // Asked to delete the field history of what it masks — or resuming a
      // run that was —, a run reads before the guard whether the user may: a
      // run that would leave the lines it was asked to delete writes nothing.
      if (payload.purgeHistory === true || resumed?.history?.purge === true) {
        const read = await this.maskingHistoryOf(conn, described, work, {
          count: false,
          onRequest: (what) => noteApiUsage(`dataops:anonymize ${what}`),
        });
        const blocked = notDeletable(read);
        if (blocked.length > 0) {
          refuseBeforeWrite(HISTORY_NOT_DELETABLE, historyNotDeletableMessage(blocked));
          return;
        }
        purge = new HistoryPurge(
          historyOrgOf(
            conn,
            (what) => noteApiUsage(`dataops:anonymize ${what}`),
            (name) => described.describe(name),
          ),
          // A field tracked without its value leaves no line to delete.
          read.filter(historyHoldsValues),
        );
        for (const left of resumed?.history?.pending ?? []) purge.add(left.objectApiName, left.ids);
      }
      // A run that keeps the values first holds every row of an object in one
      // snapshot, or masks nothing: refused before the guard is asked for an
      // object past what a snapshot holds, with the slices that mask it.
      // Taken after the guard, its snapshot stopped at the cap and the run was
      // refused once the person had answered Production Guard.
      if (payload.snapshot === true && sliceSize === undefined) {
        const cap = this.backupCap();
        if (work.some((w) => w.tally.total > cap)) {
          refuseBeforeWrite(
            SNAPSHOT_NOT_TAKEN,
            `Nothing was masked: ${work
              .filter((w) => w.tally.total > cap)
              .map((w) => `${w.tally.objectApiName} holds ${w.tally.total} record(s)`)
              .join(', ')}, more than the ${cap} a snapshot holds of one object. ` +
              this.snapshotCapWay(work, replies.voice),
          );
          return;
        }
      }
      // A run in slices: refused before the guard is asked for more slices
      // than a set holds, or a disk short of what its snapshots take.
      if (sliceSize !== undefined) {
        const planned = await this.sliceRunPlan(
          described,
          work,
          sliceSize,
          this.pageSizeFor(payload.orgId),
        );
        if (planned.tooMany.length > 0) {
          refuseBeforeWrite(SLICE_REFUSAL.tooMany, this.words.tooMany(planned, sliceSize));
          return;
        }
        const free = await this.freeBytes();
        if (free !== undefined && diskNeeded(planned.diskBytes) > free) {
          refuseBeforeWrite(
            SLICE_REFUSAL.diskShort,
            this.words.diskShort(diskNeeded(planned.diskBytes), free, true),
          );
          return;
        }
      }
      // What the org runs as the run updates the records it counted, before
      // the guard is asked and before anything is written: a masking of every
      // contact ran the org's update flows, emails among them, unasked; a
      // pipeline's, which nobody watches, did so on every refresh.
      const gated = await this.readAct(
        conn,
        payload.orgId,
        'masking',
        tallies.map((t) => ({ objectApiName: t.objectApiName, records: t.total })),
        replies.accord,
        replies.voice,
      );
      const gateRefused = dataOpsStop(gated.answer);
      if (gateRefused) {
        refuseBeforeWrite(gateRefused.code, gateRefused.message, gateRefused.alsoRefused);
        return;
      }
      const duplicateRules = duplicateRulesOn(
        gated.answer.automation,
        tallies.filter((t) => t.total > 0).map((t) => t.objectApiName),
      );
      // A run in slices watches each slice apart, and reads what the rules
      // wrote as the slice ends: it holds one slice's records, not the object's.
      const watchOf = (): DuplicatesWatch => this.duplicatesWatchOf(conn, duplicateRules);
      let watch = watchOf();
      duplicatesWatch = watch;
      room.rules = () => ((duplicatesWatch?.held() ?? 0) > 0 ? RULES_READS : 0);
      // Held to a number of requests, the run goes only if they reach the end
      // of its first slice: they were spent on its reads, and nothing masked.
      if (requests.cut) return refuseTooLow();
      sentBeforeWrite = room.sent();
      const lease = muteLeaseRequests(gated.answer.mutePlan);
      if (sliceSize !== undefined && room.most !== undefined) {
        const engine = { anonymizeAhead: (row: Record<string, unknown>) => row };
        const { people, inOrder } = await this.peopleOf(work, described, {
          conn,
          engine,
          about: `dataops:anonymize ${operationId}`,
        });
        const ahead: SliceAhead[] = [];
        for (const { tally } of inOrder) {
          const { objectApiName, total } = tally;
          const entry = sliceSet?.objects.find((o) => o.objectApiName === objectApiName);
          const duplicateRule = watch.covers(objectApiName);
          const peopleReads = await people.readsPerBatch(objectApiName);
          ahead.push(aheadOf(entry, total, { duplicateRule, peopleReads }));
        }
        const pageSize = this.pageSizeFor(payload.orgId);
        const needed =
          room.sent() +
          lease +
          firstSliceRequests(ahead, { size: sliceSize, pageSize, resumes: sliceSet !== undefined });
        if (needed > room.most) return refuseTooLow(needed);
      }

      const org = this.deps.orgManager.getOrg(payload.orgId);
      const guardRequest = {
        orgId: payload.orgId,
        // A Developer Edition org as the development org it is (see `writeTier`).
        orgTier: writeTier(org),
        operation: 'update' as const,
        // The objects the run addresses, so a production confirmation
        // names them instead of an opaque 'AnonymizeData'.
        objectName: plannedObjects.join(', ') || 'AnonymizeData',
        // The rows counted above: every one of them is written over. A run
        // the guard stops has made these counts, and no write.
        recordCount: grandTotal,
        module: 'dataops',
      };
      const { check, decision } = await consultProductionGuard(guard, guardRequest);
      run.guard = decision;
      if (decision === 'refused' || decision === 'declined') {
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined });
      }
      if (decision === 'refused') {
        throw guardBlockedError(check.blockedReason ?? check.impactSummary);
      }
      // Production Guard's question, which every write to a production org is
      // asked and no setting turns off: the user's explicit consent.
      if (decision === 'declined') {
        const message = 'Operation cancelled by user (confirmation declined).';
        replies.refused(new Error(message), { code: GUARD_REFUSAL.declined });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
        });
        return;
      }
      // A tier that asks nothing still says what it saw: a run past 50 000
      // rows on a sandbox.
      for (const warning of check.warnings) {
        this.deps.log(`[WARN] dataops:anonymize ${operationId}: ${warning}`);
      }
      if (stop.signal.aborted) {
        await stoppedBeforeStart();
        return;
      }
      // Noted before a value to keep is read; of two begun together, the last noted stops.
      const first = noted.begins();
      if (first !== undefined && replies.accord.acceptOtherMasking !== true) {
        const name = this.orgNameOf(payload.orgId);
        refuseBeforeWrite(MASKING_UNDER_WAY, maskingUnderWay([first], name, replies.voice));
        return;
      }
      // The mute's lease, once the guard let the run go: held from before
      // its snapshot to its end, given back however it ends.
      const holding = await holdDataOpsMute(
        gated,
        operationId,
        replies.accord.acceptEmails === true,
        replies.voice,
      );
      if ('refused' in holding) {
        refuseBeforeWrite(holding.refused.code, holding.refused.message);
        return;
      }
      held = holding.held;
      // A delete for each set it assigned: what the number a run is held to counts of it
      // (`muteLeaseRequests`). One more kept, that number masked nothing.
      room.mute = held ? (gated.answer.mutePlan?.assign.length ?? 0) : 0;
      counted = true;

      // A run in slices holds the org's backups and restores from its first
      // snapshot to its end, its own slices' snapshots aside: a restore
      // between two slices would write the real values back over a slice it
      // says is masked. Held in this window only: a command line, or another
      // window, holds its own.
      if (sliceSize !== undefined) {
        const lockKey = `backup:${payload.orgId}`;
        if (this.activeOrgOperations.has(lockKey)) {
          refuseBeforeWrite(
            BACKUP_BUSY,
            this.busyMessage(
              payload.orgId,
              `A backup or rollback operation is already running for org ${payload.orgId}. ` +
                'Mask once it has ended.',
            ),
          );
          return;
        }
        this.activeOrgOperations.add(lockKey);
        holdsLock = true;
        if (!sliceSet) {
          await nameFoundEmpty();
          // The manifest is written before the first snapshot: a run that
          // stops in it is resumed from what the manifest says.
          const startedAt = new Date().toISOString();
          const serverStartedAt = await conn.soap
            .getServerTimestamp()
            .then((answer) => new Date(answer.timestamp).toISOString())
            .catch(() => startedAt);
          const organizationId = await this.organizationIdOf(conn);
          sliceSet = {
            setId: operationId,
            kind: 'masking',
            orgId: payload.orgId,
            ...(organizationId !== undefined ? { organizationId } : {}),
            templateId: payload.templateId,
            fingerprint,
            size: sliceSize,
            state: 'open',
            startedAt,
            serverStartedAt,
            lastActivityAt: startedAt,
            requestsSpent: 0,
            keyCheck: runKeyCheck(runKey),
            objects: work.map((w) => ({
              objectApiName: w.tally.objectApiName,
              ...(w.progress.keyPrefix ? { keyPrefix: w.progress.keyPrefix } : {}),
              ...(w.where !== undefined ? { where: w.where } : {}),
              done: w.tally.total === 0,
              ...(approximate.has(w.tally.objectApiName) ? {} : { counted: w.tally.total }),
              slices: [],
            })),
          };
          sets.save(sliceSet);
          await this.runKeys?.save(sliceSet.setId, runKey).catch((err: unknown) => {
            this.deps.log(
              `[WARN] dataops:anonymize ${operationId}: the key of set ${operationId} was not ` +
                `kept, so only this window resumes it: ${extractErrorMessage(err)}`,
            );
          });
        }
        this.sliceRunsOn.set(payload.orgId, sliceSet.setId);
      }

      // The org's tier sets how many rows a page reads: 2,000 on a sandbox, 500
      // on production. It used to be how many rows of each object a run read at
      // all: the rows past it were never masked, the progress counted only what
      // was read, and the run said it had succeeded.
      const anonOrgTier = resolveOrgTier(org?.orgType === 'Sandbox' || org?.orgType === 'Scratch');
      const pageSize = getQueryLimits(anonOrgTier).defaultQueryLimit;

      // A snapshot of what the run is about to write over, when asked: after
      // the guard, which may stop the run, and before the first write. A run
      // in slices takes one per slice, just before it masks it.
      if (payload.snapshot === true && sliceSet === undefined) {
        const kept = await this.snapshotBeforeMasking(described, operationId, payload.orgId, work, {
          origin: replies.origin,
          stop: stop.signal,
          template: { id: template.id, name: template.name },
          run: runKept(true),
        });
        // Stopped while the snapshot was read: the snapshot is not kept, and
        // nothing was masked.
        if ('refused' in kept && stop.signal.aborted) {
          await stoppedBeforeStart();
          return;
        }
        if ('refused' in kept) {
          recordWriteRun(this.deps, {
            ...run,
            outcome: 'stopped',
            source: undefined,
            code: SNAPSHOT_NOT_TAKEN,
          });
          replies.refused(new Error(kept.refused), { code: SNAPSHOT_NOT_TAKEN });
          await giveBack();
          sendOperationFailed(this.deps, operationId, kept.refused, kept.retryable, {
            context: failure,
            authored: true,
          });
          return;
        }
        snapshot = kept.taken;
        if (stop.signal.aborted) {
          await stoppedBeforeStart();
          return;
        }
      }

      const description = replies.pipeline
        ? `Pipeline anonymization with ${template.name}`
        : `Anonymizing with ${template.name}`;
      sendOperationStarted(this.deps, operationId, 'dataops', description);
      unrecorded = true;
      begun = true;
      this.deps.infraServices?.backgroundRegistry?.register(
        operationId,
        'dataops',
        description,
        new Promise<void>((resolve, reject) => {
          settleRun = (error) => {
            if (error === undefined) resolve();
            else reject(error instanceof Error ? error : new Error(String(error)));
          };
        }),
        stop,
      );
      live = listLive(this.liveTracker, operationId, 'dataops', description, grandTotal);

      const { AnonymizationEngine } = await import('../../modules/dataops/AnonymizationEngine.js');
      // The window's key, not a fresh random one: see `maskingKey`; a set's
      // own, for a run in slices resumed.
      const engine = new AnonymizationEngine(undefined, runKey, isAutomaticTemplate(template));
      drawing = engine;
      // A resume carries on from the names the run it resumes made up: one
      // starting with none given handed out again, to the rows it masked, the
      // names and the addresses that run had written on others.
      if (
        resumed &&
        !(resumed.namesGiven !== undefined && engine.continueFrom(resumed.namesGiven))
      ) {
        this.deps.log(
          `[INFO] dataops:anonymize ${operationId}: the run it resumes kept no record of the ` +
            'names it made up, so this one may give again a name or an address that run gave.',
        );
      }
      copies = this.copiesOf(snapshot?.operationId, carriesOn);
      copies?.carryOn(work, since);
      if (copies) forCheckpoints.heldToCopies();
      if (sliceSet && since) keepRecognizedSince(sliceSet, since);
      // Which run writes its set now, for the other programs of this machine to tell.
      if (resumed?.setId !== undefined) keepSlicePosition();
      /** A page of an object the run holds to, by Id. */
      const idsOf = async (w: MaskingWork, bounds: SliceBounds, read: string): Promise<IdPage> => {
        const page = await idPage(conn, w.tally.objectApiName, w.where, bounds, pageSize, read);
        noteApiUsage(`dataops:anonymize query ${w.tally.objectApiName}`);
        return page;
      };
      // What is created from here on, told as the run ends: a run in slices counts it slice by slice.
      const meanwhile = sliceSet
        ? undefined
        : await CreatedMeanwhile.of(
            work,
            {
              serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
              fields: fieldsOf,
              page: idsOf,
              halted,
            },
            late,
            copies,
          );
      // Its head written before the first call, in place of the journal the run's start adopted.
      const standing = (): MaskingStanding => ({
        objects: work.map((w) => w.progress),
        left: rowsToResume(tallies),
        ...historyKept(),
      });
      journal = sliceSet
        ? undefined
        : this.journals.begin(
            {
              runId: operationId,
              carriesOn,
              snapshot: copies !== undefined,
              orgId,
              templateId,
              fingerprint,
              ...rulesKept(),
            },
            standing,
            engine,
          );
      // Noted before its first write, so that no resume carries on a run before it meanwhile.
      const firstWrite = sliceSet
        ? undefined
        : this.journals.firstWrite(
            {
              runId: operationId,
              carriesOn,
              orgId,
              templateId,
              kept: runKept(copies !== undefined),
            },
            journal,
          );

      const maskErrors: Array<{ objectApiName: string; message: string }> = [];
      let fictionalNumbers: FictionalNumbers | undefined;
      const readsRules = (): void => noteApiUsage('dataops:anonymize validation rules');
      const refusingRules = rulesOfRefusals(conn, (name) => described.describe(name), readsRules);
      /** Whether a cancel stopped the run before every record it was for was masked. */
      let cancelled = false;

      /**
       * Rows of one object the run is done with: masked, refused, holding
       * nothing to mask, or, of a slice, deleted since its snapshot.
       */
      const doneWith = (t: MaskingTally): number =>
        t.masked + t.nothingToMask + t.refused + (t.deletedSince ?? 0);
      /** The rows of every object it is done with, out of those the counts said. */
      const went = (): EndCount => ({
        records: tallies.reduce((sum, t) => sum + doneWith(t), 0),
        of: grandTotal,
      });
      /** Progress over the rows of every object, counted against what the counts said. */
      /** Of a run in slices, the slice it masks now, as its progress names it. */
      let sliceStep: string | undefined;
      const reportProgress = (objectName: string, tally: MaskingTally): void => {
        const handled = went().records;
        // A row created while the run goes can be read past the count.
        const total = Math.max(grandTotal, handled);
        const percentage = Math.round((handled / total) * 100);
        const step =
          `Anonymized ${objectName}${sliceStep ? ` ${sliceStep}` : ''} ` +
          `(${doneWith(tally)}/${Math.max(tally.total, doneWith(tally))})`;
        sendOperationProgress(this.deps, operationId, percentage, handled, total, step);
        live?.progress(percentage, handled, total, step);
      };
      /** Of a run in slices, the slices it masked, by number: what its audit entry covers. */
      const slicesMaskedNow: number[] = [];

      /**
       * Mask one object of a run in slices: the rows the org refused in the
       * slices before, tried again; then slice after slice, each read into a
       * snapshot of its own just before it is masked, and masked from that
       * snapshot's file, never from the org — a row created after the
       * snapshot is in no slice, and is not masked without a copy. A slice
       * ends with what the duplicate rules wrote for it read, and the people
       * drawn for its records forgotten: the run holds one slice.
       *
       * @returns `done` once every row of the object is in a slice masked;
       *   `stopped` when a cancel, the org's day, the run's own bound, the disk
       *   or a slice the org would not read stopped it, between two slices or
       *   in one.
       */
      const maskSlicesOf = async (object: {
        objectName: string;
        safeObj: string;
        fields: string;
        tally: MaskingTally;
        progress: MaskingProgress;
        texts: MaskedTexts;
        writeBack: (
          records: Array<Record<string, unknown>>,
          onAnswered: (batch: ReadonlyArray<Record<string, unknown>>, refused: string[]) => void,
          onUnanswered: (
            batch: ReadonlyArray<Record<string, unknown>>,
            sent: UnconfirmedRow[],
          ) => void,
        ) => Promise<boolean>;
      }): Promise<'done' | 'stopped'> => {
        const set = sliceSet;
        const store = this.backupRecords;
        const { safeObj, fields, tally, progress, texts, writeBack } = object;
        const entry = set?.objects.find((o) => o.objectApiName === safeObj);
        if (!set || !store || !entry) {
          throw new Error(`The set of slices holds no ${safeObj}: nothing more was masked.`);
        }
        /** The lists of the rows the org refused, which hold their values, slice by slice. */
        const refusals = new RefusedRows(store, safeObj);
        const peopleReads = await people.readsPerBatch(safeObj);
        const sliceRows = this.sliceRowsOf(safeObj, replies.voice);
        const fieldCount = fields.split(',').length;
        const addTo = (slice: BackupSlice, before: SliceCounts): void => {
          addToSlice(slice, { tally, progress }, before);
          keepRetries(entry, tally);
        };
        /** Add ids the org refused to a slice's list. */
        const addRefused = async (slice: BackupSlice, ids: readonly string[]): Promise<void> => {
          try {
            await refusals.add(slice, ids);
          } catch (err: unknown) {
            // Nowhere else are they kept: the checkpoint the run stops on
            // holds them, and its resume sends them again.
            progress.refused = [...new Set([...progress.refused, ...ids])];
            throw err;
          }
        };

        // What the read-back of an unanswered update and the retry of the
        // org's refusals did, just before, is the slice's the run stopped in.
        const current = entry.slices.find((s) => s.state === 'masking') ?? entry.slices.at(-1);
        if (current) {
          addToSlice(current, { tally, progress }, countsAtFirst(tally));
          // The rows of its unanswered update found to hold their values once
          // read back, and refused again, go to its list.
          await addRefused(current, progress.refused);
          progress.refused = [];
        }

        // The rows the org refused in the slices before, and before the
        // position in the slice the run stopped in: they hold their values,
        // and lie behind every row still to come.
        for (const slice of entry.slices) {
          const ids = await refusals.idsOf(slice);
          for (let i = 0; i < ids.length; i += MASKING_BATCH_SIZE) {
            if (stop.signal.aborted) {
              cancelled = true;
              return 'stopped';
            }
            // Read, their people, and the update.
            if (usageAtStop() || noRoomFor(1 + batchRequests(safeObj, peopleReads))) {
              return 'stopped';
            }
            const part = ids.slice(i, i + MASKING_BATCH_SIZE);
            texts.reading();
            const rows = await rowsById(
              conn,
              safeObj,
              `SELECT ${fields} FROM ${safeObj} WHERE Id IN (${part.map((id) => `'${id}'`).join(', ')})`,
            );
            noteApiUsage(`dataops:anonymize query ${safeObj}`);
            const before = countsNow(tally);
            const refusedNow: string[] = [];
            let stopped = false;
            /** Whether the org was sent them: a call it refused whole leaves them on the list. */
            let sentNow = false;
            try {
              stopped = await writeBack(
                rows,
                (_batch, refused) => refusedNow.push(...refused),
                (_batch, sent) => {
                  progress.unconfirmed = [...(progress.unconfirmed ?? []), ...sent];
                  sentNow = true;
                },
              );
              sentNow = !stopped;
            } finally {
              addTo(slice, before);
              if (sentNow) {
                // A row deleted since holds nothing left to mask.
                const gone = part.length - rows.length;
                slice.deletedSince += gone;
                tally.deletedSince = (tally.deletedSince ?? 0) + gone;
                await refusals.settle(slice, part, refusedNow, ids.length - i - part.length);
              }
              keepSlicePosition();
            }
            if (stopped) return 'stopped';
          }
        }

        /** Mask a slice from its snapshot's file, past the row the run stopped at in it. */
        const maskFromSnapshot = async (slice: BackupSlice): Promise<boolean> => {
          const position = progress.slice?.index === slice.index ? progress.afterId : undefined;
          let passed = position === undefined;
          texts.readAt(slice.readSince);
          for await (const batch of sliceRows.of(slice)) {
            let rows = batch;
            // Passed by equality, not compared: the file's order is the
            // statement's, and the run never orders ids itself.
            if (!passed) {
              const at = rows.findIndex((row) => row.Id === position);
              if (at < 0) continue;
              passed = true;
              rows = rows.slice(at + 1);
            }
            if (rows.length === 0) continue;
            if (stop.signal.aborted) {
              cancelled = true;
              return true;
            }
            if (usageAtStop() || outOfRoom(batchRequests(safeObj, peopleReads))) return true;
            const before = countsNow(tally);
            const refusedNow: string[] = [];
            const passBatch = (sent: ReadonlyArray<Record<string, unknown>>): void => {
              const lastId = sent[sent.length - 1]?.Id;
              if (typeof lastId === 'string' && RECORD_ID.test(lastId)) progress.afterId = lastId;
            };
            let stopped = true;
            try {
              stopped = await writeBack(
                rows,
                (sent, refused) => {
                  refusedNow.push(...refused);
                  passBatch(sent);
                },
                (sent, unsure) => {
                  progress.unconfirmed = [...(progress.unconfirmed ?? []), ...unsure];
                  passBatch(sent);
                },
              );
              // Every row of the batch is done with, those with nothing to mask included.
              if (!stopped) passBatch(rows);
            } finally {
              addTo(slice, before);
              await addRefused(slice, refusedNow);
            }
            // Kept once the batch's counts and refusals are, not only as the slice began.
            keepSlicePosition();
            if (stopped) return true;
          }
          if (!passed) {
            throw new Error(
              `The snapshot of slice ${slice.index} of ${safeObj} no longer holds the row the run ` +
                'stopped at: it is not the file the slice was masked from, and nothing more of it ' +
                'was masked.',
            );
          }
          return false;
        };

        for (;;) {
          if (stop.signal.aborted) {
            cancelled = true;
            return 'stopped';
          }
          if (usageAtStop()) return 'stopped';
          let slice = entry.slices.find((s) => !sliceDone(s));
          const behind = entry.slices.find((s) => !s.late && (s.lateLeft ?? 0) > 0);
          if (!slice && !behind && entry.done) break;
          const regular = entry.slices.filter((s) => !s.late);
          const sizeNow = regular.at(-1)?.sizeUsed ?? set.size;
          const ahead = Math.min(sizeNow, tally.total - doneWith(tally));
          // Before a slice is begun, or taken up where the last run left it:
          // whether the run's bound and the org's day leave room for it. Every
          // record counted gone through, what is next is the read that finds
          // the object ended.
          const estimate =
            ahead > 0 || slice || behind
              ? sliceRequests(Math.max(1, ahead), pageSize, {
                  masking: true,
                  duplicateRule: watch.covers(safeObj),
                  peopleReads,
                })
              : END_OF_OBJECT_REQUESTS;
          if (noRoomFor(estimate)) return 'stopped';
          if (!slice) {
            if (!behind && regular.length >= MAX_SLICES_PER_SET) {
              sliceStop = {
                code: SLICE_REFUSAL.tooMany,
                message:
                  `${safeObj} holds more rows than ${MAX_SLICES_PER_SET} slices of ${sizeNow} ` +
                  'do, as it grew during the run: the run stopped between two slices.',
              };
              return 'stopped';
            }
            const index = nextSliceIndex(set);
            slice = {
              index,
              ...(behind
                ? {
                    late: true as const,
                    lateOf: behind.index,
                    ...((behind.lateAfterId ?? behind.afterId) !== undefined
                      ? { afterId: behind.lateAfterId ?? behind.afterId }
                      : {}),
                  }
                : sliceCursorOf(entry) !== undefined
                  ? { afterId: sliceCursorOf(entry) }
                  : {}),
              rows: 0,
              snapshotId: sliceSnapshotId(set.setId, index),
              state: 'pending',
              masked: 0,
              refused: 0,
              deletedSince: 0,
              nothingToMask: 0,
              sizeUsed: sizeNow,
            };
            entry.slices.push(slice);
            keepSlicePosition();
          }
          if (slice.state === 'pending') {
            const behind =
              slice.late === true ? entry.slices.find((s) => s.index === slice?.lateOf) : undefined;
            const free = await this.freeBytes();
            const needed = diskNeeded(slice.sizeUsed * (48 + 64 * fieldCount));
            if (free !== undefined && needed > free) {
              entry.slices = entry.slices.filter((s) => s !== slice);
              keepSlicePosition();
              sliceStop = {
                code: SLICE_REFUSAL.diskShort,
                message: this.words.diskShort(needed, free),
              };
              return 'stopped';
            }
            const bounds: SliceBounds = behind
              ? lateBoundsOf(behind, set, slice.afterId)
              : slice.afterId !== undefined
                ? { afterId: slice.afterId }
                : {};
            // What its slices hold already is not masked twice.
            const held = behind ? await this.heldInRange(entry, behind) : undefined;
            const toMask = await late.toMask(safeObj);
            // Said as it goes, once it holds a row: the slice is backed up before it
            // is masked. Said before its read, the empty one that ends an object in
            // three slices was announced as "slice 4 of about 4".
            const about = slicesFor(Math.max(tally.total, doneWith(tally)), slice.sizeUsed);
            const named = `slice ${slice.index} of about ${Math.max(about, slice.index)}`;
            const sayBackingUp = (): void => {
              if (sliceStep !== undefined) return;
              sliceStep = named;
              const handledNow = tallies.reduce((sum, t) => sum + doneWith(t), 0);
              sendOperationProgress(
                this.deps,
                operationId,
                Math.round((handledNow / Math.max(grandTotal, handledNow, 1)) * 100),
                handledNow,
                Math.max(grandTotal, handledNow),
                `Backing up ${safeObj} ${named}`,
              );
            };
            const taken = await this.snapshotSlice(conn, payload.orgId, set, entry, slice, {
              select: fields,
              bounds,
              skip: (row: BackupRecord) => {
                if (held && (held.has(String(row.Id)) || !toMask(row))) return true;
                sayBackingUp();
                return false;
              },
              stop: stop.signal,
              onRequest: () => undefined,
              origin: replies.origin,
            });
            if ('failed' in taken) {
              // Not taken: the slice is begun again by the next run.
              entry.slices = entry.slices.filter((s) => s !== slice);
              keepSlicePosition();
              if (taken.cancelled) {
                cancelled = true;
                return 'stopped';
              }
              // A slice read again halved, or grown since its count, past the bound.
              if (outOfRoom(1, false)) return 'stopped';
              sliceStop = { code: taken.code, message: this.words.notTaken(safeObj, taken) };
              return 'stopped';
            }
            if (taken.lastId === undefined || (behind && taken.rows === 0)) {
              // Nothing past the last slice: the object is in slices whole.
              // Or, of those read again in a range, none its slices do not hold.
              await this.removeBackup(`backup:${slice.snapshotId}`);
              entry.slices = entry.slices.filter((s) => s !== slice);
              if (behind) tookLateRows(behind, taken);
              else entry.done = true;
              keepSlicePosition();
              continue;
            }
            slice.rows = taken.rows;
            slice.lastId = taken.lastId;
            slice.sizeUsed = taken.sizeUsed;
            slice.takenAt = new Date().toISOString();
            if (taken.readSince) slice.readSince = taken.readSince;
            if (behind) tookLateRows(behind, taken);
            slice.state = 'masking';
            progress.slice = { setId: set.setId, index: slice.index };
            delete progress.afterId;
            keepSlicePosition();
          }
          sliceStep ??= `slice ${slice.index}`;
          if (await maskFromSnapshot(slice)) return 'stopped';
          slicesMaskedNow.push(slice.index);
          sliceStep = undefined;
          // The slice is masked: what its duplicate rules wrote is read, and
          // the people drawn for its records forgotten.
          slice.state = 'masked';
          delete slice.unanswered;
          slicesDuplicates = addDuplicates(
            slicesDuplicates,
            await room.forRules(() => watch.read()),
          );
          watch = watchOf();
          duplicatesWatch = watch;
          engine.forgetRecords();
          delete progress.slice;
          delete progress.afterId;
          keepSlicePosition();
        }
        tally.done = true;
        progress.done = true;
        return 'done';
      };

      const about = `dataops:anonymize ${operationId}`;
      const { people, inOrder } = await this.peopleOf(
        work,
        described,
        { conn, engine, about, asked: noteApiUsage, halted: spent },
        runKey,
      );
      for (const { objectName, where: objectWhere, tally, progress } of inOrder) {
        const safeObj = tally.objectApiName;
        const inSet = sliceSet?.objects.find((o) => o.objectApiName === safeObj);
        // Of a set, one stopped before the read that finds its end is read once more, which ends it.
        if (tally.total === 0 && inSet?.done !== false) continue;
        if (stop.signal.aborted) {
          cancelled = true;
          break;
        }
        if (usageAtStop() || sliceStop) break;
        failure.objectName = safeObj;

        const { select: fields, rules: maskedRules, rulesOf, lengths } = await maskedOf(safeObj);
        forCheckpoints.reads(safeObj, fields, objectWhere !== undefined);
        if (inSet) keepMaskedOfSet(inSet, fields, maskedRules);
        failure.batchSize = MASKING_BATCH_SIZE;
        const contactPoints = new MaskedContactPoints(
          (await described.describe(safeObj)).fields,
          new Set(maskedRules.map((rule) => rule.fieldApiName)),
          runKey,
          (fictionalNumbers ??= new FictionalNumbers(runKey)),
          { objectApiName: safeObj, rules: refusingRules },
          new MaskedValues((await described.describe(safeObj)).fields, maskedRules, (...of) =>
            engine.madeUpFor(...of),
          ),
        );
        // The texts it writes back are of the read they come from, not of what someone wrote since.
        const texts = new MaskedTexts({
          rules: maskedRules,
          clock: orgClock,
          again: async (ids) => {
            const reads = 2 + (await people.readsPerBatch(safeObj));
            if (halted() || !room.has(reads)) return undefined;
            const named = ids.map((id) => `'${id}'`).join(', ');
            const soql = `SELECT ${fields}, LastModifiedDate FROM ${safeObj} WHERE Id IN (${named})`;
            const rows = await rowsById(conn, safeObj, soql);
            noteApiUsage(`dataops:anonymize query ${safeObj}`);
            const around = await people.of(safeObj, rows, rulesOf);
            return (
              around &&
              rows.map((held) => {
                const rules = rulesOf(held);
                const [masked] = engine.anonymize([held], rules, lengths, around(held));
                return { held, masked, rules };
              })
            );
          },
        });
        await copies?.of(tally);
        if (inSet) {
          await this.sliceRowsOf(safeObj, replies.voice).stillWhole(inSet.slices, progress);
        }

        /**
         * Mask rows read from the object and write them back, two hundred an
         * update, handing each batch the org answered to `onAnswered` with the
         * ids it refused, and the batch whose answer never came back to
         * `onUnanswered`, with what it sent, before the error goes on. A
         * cancel, or the org's API usage passing the line, is honoured before
         * each batch.
         *
         * @returns Whether it stopped before every batch was written.
         */
        const writeBack = async (
          rowsRead: Array<Record<string, unknown>>,
          onAnswered: (batch: ReadonlyArray<Record<string, unknown>>, refused: string[]) => void,
          onUnanswered: (
            batch: ReadonlyArray<Record<string, unknown>>,
            sent: UnconfirmedRow[],
          ) => void,
        ): Promise<boolean> => {
          // Of a run that keeps the values first, only the rows its snapshot holds.
          const toMask = (row: BackupRecord): boolean => !holdsNothingToMask(row, rulesOf(row));
          const records = copies?.only({ tally, progress }, rowsRead, toMask) ?? rowsRead;
          forCheckpoints.rows(safeObj, records);
          // Each row by the rules its kind of account can hold: see `maskedFields`.
          const rulesOfEach = records.map(rulesOf);
          const around = await people.of(safeObj, records, rulesOf);
          if (!around) {
            // Stopped as it read whom their texts are about: no row is counted, a resume masks them.
            cancelled = stop.signal.aborted;
            return true;
          }
          const anonymized = records.map(
            (record, index) =>
              engine.anonymize([record], rulesOfEach[index], lengths, around(record))[0],
          );
          // The names drawn for the page, kept before any row of it is sent with one.
          journal?.page();

          // Only the Id and the template's fields that held something go back.
          // Each record used to go back with every field it was read with — its
          // audit dates, its compound name and address and every flag the org
          // keeps — and Salesforce refuses a record carrying any of those,
          // whole — Sync and Autopilot saw it refuse every record of a run over
          // the same fields — so no record could be masked. An empty field
          // holds nobody's data, and a value made up for it — a fake street,
          // the digest of nothing, which an Email field refuses along with the
          // rest of the record — is data the record never had. A text redact
          // found nothing in is not written either: the write would change
          // nothing but the record's date.
          const payloads: Array<Record<string, unknown>> = [];
          records.forEach((original, index) => {
            const update: Record<string, unknown> = { Id: original.Id };
            for (const rule of rulesOfEach[index]) {
              const value = original[rule.fieldApiName];
              const masked = anonymized[index][rule.fieldApiName];
              if (!isFilledValue(value) || (rule.method === 'redact' && masked === value)) continue;
              update[rule.fieldApiName] = masked;
            }
            // A record none of whose masked fields held anything is done, as
            // an erasure counts one; the audit trail keeps to what was written.
            if (Object.keys(update).length > 1) payloads.push(update);
            else {
              tally.nothingToMask++;
              // The run it resumes may have emptied it, and stopped before its history.
              if (resumed?.rebuilt) purge?.add(safeObj, [String(original.Id)]);
            }
          });

          for (let bi = 0; bi < payloads.length; bi += MASKING_BATCH_SIZE) {
            await forCheckpoints.beforeWrite(safeObj, sliceSet?.setId ?? carriesOn);
            // A cancel stops the run before each batch, with what the batches
            // before it masked counted. The first batch included, as in the
            // writer Sync writes through: the run looks at the cancel once the
            // page is read, and nothing between that and the first batch waits
            // today, but a cancel that came between them would still send two
            // hundred records.
            if (stop.signal.aborted) {
              cancelled = true;
              return true;
            }
            if (usageAtStop()) return true;
            const batch = payloads.slice(bi, bi + MASKING_BATCH_SIZE);
            const kept = keptOfBatch({ tally, progress }, batch);
            // The waiver the restore's upsert sends: a duplicate rule can block
            // an edit as it blocks a create, and a masked record that the rule
            // refuses keeps its real values.
            const call = async (
              rows: Array<Record<string, unknown>>,
              condition?: WriteCondition,
            ): Promise<UpdateAnswer[]> => {
              // When it went out: the org's clock, read once the org saved a
              // record of an object a duplicate rule covers, is dated back to
              // it, and what the rule writes from then on is read as the run ends.
              watch.beforeWrite(safeObj);
              firstWrite?.before();
              // The whole batch, as it stands: killed here, a resume reads each row of it back.
              journal?.sent(progress, batch, kept.without);
              const update = rows as Array<Record<string, unknown> & { Id: string }>;
              const sent = {
                orgId: payload.orgId,
                runId: operationId,
                objectApiName: safeObj,
                rows,
              };
              const answered = (await this.journals.calls.through(sent, () =>
                conn.sobject(objectName).update(update, {
                  headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
                }),
              )) as unknown as UpdateAnswer | UpdateAnswer[];
              noteApiUsage(`dataops:anonymize update ${safeObj}`);
              return Array.isArray(answered) ? answered : [answered];
            };
            const send = (rows: Array<Record<string, unknown>>) => texts.send(rows, call);
            let answers: UpdateAnswer[] = [];
            /** Why a refused phone or email could not be sent again: said once the batch is counted. */
            let unsent: { err: unknown } | undefined;
            try {
              answers = await send(batch);
              const originals = new Map(records.map((record) => [record.Id, record]));
              const originalOf = (id: unknown): Record<string, unknown> | undefined =>
                originals.get(id);
              await contactPoints.sendAgain(batch, answers, originalOf, send, spent, tally);
            } catch (err: unknown) {
              // The request went out and no answer came: the org may have
              // masked any row of it, each committed on its own, and a resume
              // that sent them again would mask those a second time, another
              // way. What was sent is kept, as a digest, for the resume to
              // read back first. A call the org never had, or refused whole,
              // wrote nothing, and is sent again as it was. A duplicate rule
              // may have reported the rows it saved: they are read for.
              if (whatTheWriteLeft(err) === 'may-have-written') {
                tally.unanswered += batch.length;
                onUnanswered(batch, kept.unanswered());
                watch.wrote(
                  safeObj,
                  batch.map((row) => row.Id),
                );
                throw err;
              }
              if (answers.length === 0) throw err;
              unsent = { err };
            }
            // Same dropped count as the restore: a record the org refuses keeps
            // its real PII, and reporting only the successes hid exactly that.
            const refusedIds: string[] = [];
            watch.wrote(
              safeObj,
              answers.flatMap((r, i) => (r.success ? [batch[i]?.Id] : [])),
            );
            answers.forEach((r, i) => {
              if (r.success) {
                tally.masked++;
                return;
              }
              // A row of a slice's snapshot the org deleted since holds nothing
              // to mask: it is neither refused nor left.
              if (sliceSet && deletedSinceSnapshot(r.errors)) {
                tally.deletedSince = (tally.deletedSince ?? 0) + 1;
                return;
              }
              tally.refused++;
              const id = batch[i]?.Id;
              noteRefused(tally, id, r.errors);
              if (typeof id === 'string' && RECORD_ID.test(id)) refusedIds.push(id);
              collectDmlError(maskErrors, safeObj, r.errors);
            });
            // Its lines of field history are deleted once this write is over.
            purge?.add(
              safeObj,
              answers.flatMap((r, i) => (r.success ? [String(batch[i]?.Id)] : [])),
            );
            keepWithProgress({ tally, progress });
            onAnswered(batch, refusedIds);
            journal?.answered(progress, batch, refusedIds);
            reportProgress(objectName, tally);
            if (unsent) throw unsent.err;
          }
          // Rows that held nothing to mask are done with all the same.
          if (payloads.length === 0) reportProgress(objectName, tally);
          // The field history of what it masked, deleted after each page: a
          // stop keeps what it did not reach for a resume.
          await purge?.flush(safeObj, purgeStops);
          return false;
        };

        // A resume first reads back, by Id, the rows of the update whose
        // answer never came: those that hold what it sent were masked, and
        // are done with; the others hold their values, and are tried again
        // first, so a kill after that call leaves no more refused rows than a
        // checkpoint keeps. Sent again unread, a masked row was masked twice.
        const unconfirmed = progress.unconfirmed ?? [];
        for (let i = 0; i < unconfirmed.length; i += MASKING_BATCH_SIZE) {
          if (stop.signal.aborted) {
            cancelled = true;
            break;
          }
          if (usageAtStop() || outOfRoom(1, false)) break;
          const part = unconfirmed.slice(i, i + MASKING_BATCH_SIZE);
          tally.readBack = (tally.readBack ?? 0) + part.length;
          const ids = part.map((row) => `'${row.id}'`).join(', ');
          const rows = await rowsById(
            conn,
            safeObj,
            `SELECT ${fields} FROM ${safeObj} WHERE Id IN (${ids})`,
          );
          noteApiUsage(`dataops:anonymize query ${safeObj}`);
          const read = new Map(rows.map((row) => [String(row.Id), row]));
          const original: string[] = [];
          for (const sent of part) {
            const row = read.get(sent.id);
            // A row deleted since holds nothing left to mask.
            if (row === undefined) tally.total -= 1;
            else if (sentValuesDigest(row, sent.fields) === sent.digest) {
              tally.nothingToMask++;
              tally.alreadyMasked = (tally.alreadyMasked ?? 0) + 1;
              noteReadBack(tally, sent, maskedRules);
              // Masked by the run it resumes: its history is deleted with the rest.
              purge?.add(safeObj, [sent.id]);
            } else original.push(sent.id);
          }
          keepWithProgress({ tally, progress });
          const checked = new Set(part.map((row) => row.id));
          const left = (progress.unconfirmed ?? []).filter((row) => !checked.has(row.id));
          if (left.length > 0) progress.unconfirmed = left;
          else delete progress.unconfirmed;
          progress.refused.unshift(...original);
        }
        if (cancelled || usageAtStop() || sliceStop) break;

        // A resume then tries again, by Id, the rows the org refused last
        // time: they hold their original values, and lie behind where the run
        // it resumes stopped, so reading on from there never reaches them.
        const retry = [...progress.refused];
        for (let i = 0; i < retry.length; i += MASKING_BATCH_SIZE) {
          if (stop.signal.aborted) {
            cancelled = true;
            break;
          }
          if (usageAtStop() || outOfRoom(2 + (await people.readsPerBatch(safeObj)), false)) break;
          const ids = retry.slice(i, i + MASKING_BATCH_SIZE);
          texts.reading();
          const rows = await rowsById(
            conn,
            safeObj,
            `SELECT ${fields} FROM ${safeObj} WHERE Id IN (${ids.map((id) => `'${id}'`).join(', ')})`,
          );
          noteApiUsage(`dataops:anonymize query ${safeObj}`);
          // A row deleted since holds nothing left to mask.
          tally.total -= ids.length - rows.length;
          const refusedAgain: string[] = [];
          const stopped = await writeBack(
            rows,
            (_batch, refused) => refusedAgain.push(...refused),
            (_batch, sent) => {
              // No longer known to hold their original values: read back first.
              const unsure = new Set(sent.map((row) => row.id));
              progress.refused = progress.refused.filter((id) => !unsure.has(id));
              progress.unconfirmed = [...(progress.unconfirmed ?? []), ...sent];
            },
          );
          if (stopped) break;
          const tried = new Set(ids);
          progress.refused = [...progress.refused.filter((id) => !tried.has(id)), ...refusedAgain];
        }
        if (cancelled || usageAtStop() || sliceStop) break;
        if (sliceSet) {
          const ended = await maskSlicesOf({
            objectName,
            safeObj,
            fields,
            tally,
            progress,
            texts,
            writeBack,
          });
          if (ended !== 'done') break;
          continue;
        }
        if (progress.done) {
          tally.done = true;
          continue;
        }

        // Page after page to the object's last row, each written back before
        // the next is read, so the run holds one page whatever the object's
        // size. A cancel, or the org's API usage passing the line, is honoured
        // before the next page, and before each batch of this one. A resume
        // reads on from the last row the run it resumes handled.
        let afterId: string | undefined = progress.afterId;
        const pageFields = (await meanwhile?.select(safeObj, fields)) ?? fields;
        for (;;) {
          if (stop.signal.aborted) {
            cancelled = true;
            break;
          }
          if (usageAtStop()) break;
          texts.reading();
          const page = await maskingPage(conn, safeObj, pageFields, pageSize, afterId, objectWhere);
          noteApiUsage(`dataops:anonymize query ${safeObj}`);
          meanwhile?.pageRead(progress, page.records);
          if (page.records.length === 0) {
            tally.done = true;
            progress.done = true;
            break;
          }
          // Where the next page starts, taken before this one is written: a
          // page that does not end past the one before it is not written twice.
          const nextAfterId = page.truncated ? pageEnd(page.records, afterId, safeObj) : undefined;

          // Reading a page takes a while: a cancel that came meanwhile is
          // honoured before any of it is written.
          if (stop.signal.aborted) {
            cancelled = true;
            break;
          }

          // Every row of the page up to the last of a batch the org answered
          // is done with: a run that stops between two batches resumes after it.
          // A batch whose answer never came is gone past as well: a resume
          // reads its rows back by Id rather than send them again.
          const passBatch = (batch: ReadonlyArray<Record<string, unknown>>): void => {
            const lastId = batch[batch.length - 1]?.Id;
            if (typeof lastId === 'string' && RECORD_ID.test(lastId)) progress.afterId = lastId;
          };
          const stopped = await writeBack(
            page.records,
            (batch, refused) => {
              progress.refused.push(...refused);
              passBatch(batch);
            },
            (batch, sent) => {
              progress.unconfirmed = [...(progress.unconfirmed ?? []), ...sent];
              passBatch(batch);
            },
          );
          if (stopped) break;
          // A page that came back short was the last one.
          if (nextAfterId === undefined) {
            tally.done = true;
            progress.done = true;
            break;
          }
          afterId = nextAfterId;
          progress.afterId = nextAfterId;
        }
        if (cancelled || usageAtStop()) break;
        copies?.toItsEnd(tally);
      }

      const stoppedShort = cancelled || usageAtStop() !== undefined;
      const stopped = stoppedShort && rowsToResume(tallies) > 0;
      const notLookedFor = (await meanwhile?.count(work, stopped)) ?? [];
      for (const { objectApiName, why } of notLookedFor) {
        this.deps.log(
          `[WARN] dataops:anonymize ${operationId}: the ${objectApiName} records created during ` +
            `it were not looked for: ${why}`,
        );
      }
      const unreadAgain = await filledSince(sliceSet ? [] : work, {
        stopped,
        copies,
        keeps: payload.snapshot === true,
        late,
        page: (w, afterId, read) => idsOf(w, afterId !== undefined ? { afterId } : {}, read),
      });
      const readsOf = (w: MaskingWork): LeftBeforeReads => ({
        fields: () => maskedOf(w.tally.objectApiName),
        rows: async (soql) => {
          const rows = await rowsById(conn, w.tally.objectApiName, soql);
          noteApiUsage(`dataops:anonymize query ${w.tally.objectApiName}`);
          return rows;
        },
        stopped: halted,
        log: this.deps.log,
      });
      const told = notLookedFor.length === 0;
      const leftNotKept = await copies?.end(work, stoppedShort, readsOf, told);

      // What field history is still to delete — the resume's, of the run it
      // resumes — once every object was written, unless a stop came first.
      await purge?.flushAll(purgeStops);
      if (unreadAgain !== undefined) {
        throw Object.assign(new Error(unreadAgain), { code: COUNT_FAILED });
      }

      // A run in slices that read every object to its end counts what was
      // created meanwhile in a range a slice masked, or past its last slice:
      // no snapshot holds those rows, so they are left, and said.
      if (sliceSet) {
        const { objects } = sliceSet;
        if (!cancelled && !usageAtStop() && !sliceStop) {
          if (!noRoomFor(LAST_CHECK_REQUESTS * objects.length)) {
            lateUnread = await countLateRows(sliceSet, lateReads, tallies);
          }
        }
        // Every record gone through, what the run stopped before is its last check.
        const through = tallies.every((t) => doneWith(t) >= t.total);
        if (sliceStop?.budget && through && !shortOfSet(sliceSet).notReached) {
          const left = await toLastCheck(sliceSet, {
            before: sentBeforeWrite,
            lease,
            pageSize,
            purge,
            besideOf: async (name) => ({
              duplicateRule: watch.covers(name),
              peopleReads: await people.readsPerBatch(name),
            }),
          });
          const { resume } = this.words.ways(replies.voice);
          sliceStop = lastCheckLeft({ why: sliceStop.budget, resume }, left);
        }
        for (const t of tallies) {
          const entry = sliceSet.objects.find((o) => o.objectApiName === t.objectApiName);
          const late = t.done && entry ? lateRowsOf({ objects: [entry] }) : 0;
          if (late > 0) t.late = late;
        }
        // A row masked but for a field is done with: a resume of the set would not write it.
        if (rowsToResume(tallies) === 0 && maskedWhole(sliceSet)) {
          sliceSet.state = 'done';
        }
        if (slicesOf(sliceSet).length === 0 && sliceSet.state === 'open') {
          // No slice was taken: nothing to resume that a new run, with a
          // smaller size, would not do better. The set goes.
          sliceSet.state = 'abandoned';
          this.sliceSets.delete(sliceSet.setId);
        } else {
          keepSlicePosition();
        }
        if (sliceSet.state !== 'open') {
          const setId = sliceSet.setId;
          await this.runKeys?.delete(setId).catch((err: unknown) => {
            this.deps.log(
              `[WARN] dataops:anonymize ${operationId}: the key of set ${setId} was not ` +
                `deleted: ${extractErrorMessage(err)}`,
            );
          });
        }
      }

      const unkept = leftNotKept !== undefined || heldOpen(sliceSet) || !told;
      const lateNotCounted = notLookedFor.map(({ objectApiName }) => objectApiName);
      const namesNotRead = people.notRead;
      noteGivenApart(tallies, engine.givenApart());
      const status = maskingStatus(tallies, cancelled, unkept || namesNotRead.length > 0);
      const { recordsProcessed, recordsFailed, recordsNotMasked } = maskingTotals(tallies);
      // The org's day stopped nothing of a run whose last request reached the line.
      const limitHit = stillToMask(tallies) > 0 || unkept ? usageAtStop() : undefined;
      const left = leftByObject(tallies);
      unrecorded = false;
      const historyEnd = purge?.result();
      const historyCounts: Record<string, number> = historyEnd
        ? {
            historyDeleted: historyEnd.reduce((sum, o) => sum + (o.deleted ?? 0), 0),
            historyRefused: historyEnd.reduce((sum, o) => sum + (o.refused ?? 0), 0),
            historyLeft: historyEnd.reduce((sum, o) => sum + (o.left ?? 0), 0),
          }
        : {};
      const heldTo = copies?.snapshotId;
      const keptIn = valuesKeptIn({ own: snapshot?.operationId, setId: sliceSet?.setId, heldTo });
      recordWriteRun(this.deps, {
        ...run,
        ...maskingAuditOutcome(tallies, status, cancelled),
        objects: maskingAuditCounts(tallies),
        details: {
          // Which org it ran on, and the run it carries on: Back into service
          // reads them once the snapshot is deleted, and of a resume.
          ...maskingRunDetails(dataChangeOrgOfRegistry(this.deps, payload.orgId), carriesOn),
          ...keptNoValuesDetail(keptIn),
          ...(sliceSet
            ? {
                setId: sliceSet.setId,
                sliceSize: sliceSet.size,
                ...(slicesMaskedNow.length > 0 ? { slices: slicesMaskedNow.join(',') } : {}),
              }
            : {}),
          ...historyCounts,
          ...notInSnapshotOf(tallies),
          ...(leftNotKept !== undefined ? { leftNotKept: true } : {}),
          ...(told ? {} : { lateNotCounted: lateNotCounted.join(', ') }),
          ...(namesNotRead.length > 0 ? { namesNotRead: namesNotRead.join(', ') } : {}),
        },
      });
      const historyWords = historyEnd ? historyRunSentence(historyEnd) : '';
      if (historyWords) this.deps.log(`[INFO] dataops:anonymize ${operationId}: ${historyWords}`);
      if (!sliceSet && rowsToResume(tallies) > 0) await nameFoundEmpty();
      const resumable = settleCheckpoint();
      if (recordsNotMasked > 0) {
        const why = cancelled
          ? 'cancelled'
          : limitHit
            ? `stopped at ${limitHit.usagePercent}% of the org's API requests`
            : recordsFailed > 0
              ? 'refused by the org'
              : rowsToResume(tallies) > 0
                ? 'not reached'
                : tallies.some((t) => t.values?.keep)
                  ? 'masked but for a value the org took no other of'
                  : 'left without a copy';
        this.deps.log(
          `[WARN] dataops:anonymize ${operationId} ${why}: ${recordsNotMasked} record(s) ` +
            `not masked — ${left}`,
        );
      }
      await giveBack();
      // What the duplicate rules wrote for the records it masked, once their
      // reports had time to land: said, and kept.
      const duplicates = await duplicatesOfRun();
      if (cancelled) {
        // Ended the way a cancelled Sync or Seed ends: aborted in the registry
        // — already, when the cancel came through it — and posted as a
        // completion that says so, with what it masked before it stopped.
        this.deps.infraServices?.backgroundRegistry?.abort(operationId);
        sendOperationCompleted(this.deps, operationId, {
          aborted: true,
          totalProcessed: recordsProcessed,
          totalFailed: recordsFailed,
          totalNotMasked: recordsNotMasked,
        });
        live?.cancel(went());
      } else {
        sendOperationCompleted(this.deps, operationId, {
          status,
          totalProcessed: recordsProcessed,
          totalFailed: recordsFailed,
          totalNotMasked: recordsNotMasked,
        });
        const why = `The org refused the ${recordsFailed} record(s)`;
        if (status === 'failure') live?.fail(why, went());
        else if (status === 'partial') live?.partial(went());
        else live?.complete(went());
      }

      const ranMessage = ranSentence(tallies, { status, cancelled, limit: limitHit, resumable });
      const resumeHint = resumeSentence(tallies, resumable);
      const duplicatesSaid = maskingDuplicatesSentence(duplicates, this.orgNameOf(payload.orgId));
      const slicesSaid = sliceSet
        ? this.words.ended(
            sliceSet,
            sliceStop,
            replies.voice,
            rowsToResume(tallies) > 0,
            lateUnread,
          )
        : '';
      const whole = !resumed && where === undefined && status === 'success';
      const others = beside.atEnd({
        id: carriesOn ?? operationId,
        setId: sliceSet?.setId,
        ...(whole
          ? { whole: { rules: rulesOfRun, objects: plannedObjects, purged: purge !== undefined } }
          : {}),
      });
      const message =
        ranMessage +
        resumes.alreadyMaskedSentence(tallies) +
        createdMeanwhileSentence(work, notLookedFor, resumable) +
        recognizedSinceSentence(since, this.applyWord()) +
        (slicesSaid
          ? ` ${slicesSaid}${refusedAgainSentence(tallies)}`
          : filledSinceSentence(work, resumable) + resumeHint) +
        snapshotSentence(tallies, copies?.snapshotId) +
        createdByRunUserSentence(tallies, gated.muteWay, replies.voice) +
        contactPointsSentence(tallies) +
        maskedValuesSentence(tallies) +
        stillHoldSentence(tallies) +
        (copies ? leftNotKeptSentence(copies.snapshotId, leftNotKept) : '') +
        people.notReadSentence(copies?.snapshotId ?? sliceSet?.setId) +
        (duplicatesSaid ? ` ${duplicatesSaid}` : '') +
        (historyWords ? ` ${historyWords}` : '') +
        othersAtEndSentence(others, waitingWays(replies.voice, this.onCommandLine));
      replies.ended({
        templateId: payload.templateId,
        ...others,
        anonymizationMode: automatic ? 'everything' : 'standard',
        ...(automatic ? { automatic } : {}),
        ...since,
        status,
        recordsProcessed,
        recordsFailed,
        recordsNotMasked,
        ...notInSnapshotOf(tallies),
        ...(leftNotKept !== undefined ? { leftNotKept: true } : {}),
        ...(told ? {} : { lateNotCounted }),
        ...(namesNotRead.length > 0 ? { namesNotRead } : {}),
        ...resumes.alreadyMaskedOf(tallies),
        objects: maskingResultObjects(tallies),
        message,
        errors: maskErrors,
        ...(cancelled ? { cancelled: true } : {}),
        ...(limitHit ? { stoppedAtApiLimit: true } : {}),
        ...(snapshot ? { snapshot } : {}),
        valuesKeptIn: keptIn,
        ...(held ? { mutedAutomation: held.outcome } : {}),
        ...(duplicates ? { duplicates } : {}),
        ...(sliceSet
          ? {
              slices: sliceSetResultOf(sliceSet, {
                requestsSpent: requests.sent(),
                stoppedOnBudget: sliceStop?.budget !== undefined,
                lastCheck: sliceStop?.lastCheck,
              }),
            }
          : {}),
        ...historySaid(),
      });
    } catch (err: unknown) {
      // An error the org answered while a cancel was pending is still the
      // run's failure: only the loop, stopping at the cancel, says a run was
      // cancelled. Dual channel, single display (see handleBackup). What its
      // duplicate rules wrote for the records it masked before it failed is
      // read, once its lease is given back, as a run that ended reads it.
      await giveBack();
      if (!begun && requests.cut) return refuseTooLow();
      const duplicates = await duplicatesOfRun().catch(() => undefined);
      failRun(err, true, duplicates);
    } finally {
      const released = await giveBack();
      if (released) replies.muted?.(released);
      // A run that threw after it started: recorded with what it masked — partial once it wrote a row,
      // failed otherwise — and, per object, the rows it never reached.
      if (unrecorded) {
        const wrote = tallies.some((t) => t.masked > 0);
        recordWriteRun(this.deps, {
          ...run,
          outcome: wrote ? 'partial' : 'failure',
          objects: counted ? maskingAuditCounts(tallies) : [],
        });
      }
      // And where it got is kept for a resume, as for a run that ended on its own.
      if (begun && !checkpointSettled) {
        try {
          keepSlicePosition();
        } catch (err: unknown) {
          this.deps.log(
            `[WARN] dataops:anonymize ${operationId}: its set of slices was not kept: ` +
              extractErrorMessage(err),
          );
        }
        settleCheckpoint();
      }
      if (holdsLock) {
        this.activeOrgOperations.delete(`backup:${payload.orgId}`);
        this.sliceRunsOn.delete(payload.orgId);
      }
      room.close();
      noted.ended();
      // However it ended, what it wrote over is kept for the org's
      // checkpoints: a rewind to one taken before sets it aside unless asked.
      await forCheckpoints.ended(counted ? tallies : [], sliceSet?.setId ?? carriesOn);
      settleRun(runError);
      pending?.release();
      signal?.removeEventListener('abort', onStepAbort);
      // Answered last, its lease given back and its entries settled: an
      // answer that cannot be posted leaves nothing of the run unsettled.
      deferred.answer?.(released);
    }
  }

  private handleAnonymizationTemplates(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const templates = this.listedTemplates();
    const response = buildResponse(this.deps, msg, 'dataops:anonymization-templates:response', {
      templates,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] dataops:anonymization-templates:response`);
  }

  /** Every template the page lists: those that ship, then those the user saved. */
  private listedTemplates(): ListedAnonymizationTemplate[] {
    return [...ANONYMIZATION_TEMPLATES, AUTO_PERSONAL_TEMPLATE, ...this.savedTemplates.listed()];
  }

  /**
   * Answer `backup:objects`: the objects Create backup reads before a
   * masking run — those a masking run of the template picked plans in the org,
   * or of every template listed when none is picked, in the order their rules
   * first name them (`plannedAnonymizeObjects`). The tab read the objects the
   * rules name, so a template masking contacts in an org with person accounts
   * took no backup of the accounts the run masks too, which the run's own
   * snapshot holds. Whether the org has person accounts is asked once, and
   * only for a template that needs it. Read-only.
   */
  private async handleBackupObjects(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsBackupObjectsPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const picked =
      parsed.templateId !== undefined ? this.findTemplate(parsed.templateId) : undefined;
    if (parsed.templateId !== undefined && !picked) {
      this.refuseUnknownTemplate('backup:objects', msg, parsed.templateId);
      return;
    }
    try {
      let persons: Promise<boolean> | undefined;
      const personAccounts = (): Promise<boolean> =>
        (persons ??= getJsforceConnection(
          parsed.orgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        ).then((conn) => orgHasPersonAccounts(conn, this.deps.log)));
      // The automatic template masks the objects the others mask and those the
      // org classifies a field of, as its run plans them: read once.
      let automatic: Promise<string[]> | undefined;
      const automaticObjects = (): Promise<string[]> =>
        (automatic ??= getJsforceConnection(
          parsed.orgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        ).then(
          async (conn) =>
            (
              await automaticObjectsOf(
                orgSession(conn, 'backup:objects'),
                toolingReadOf(conn),
                defaultAutomaticObjects(ANONYMIZATION_TEMPLATES),
              )
            ).objects,
        ));
      const objects: string[] = [];
      for (const template of picked ? [picked] : this.listedTemplates()) {
        const withPersons = personRowsOnly({}, template, ACCOUNT) && (await personAccounts());
        const planned = isAutomaticTemplate(template)
          ? await automaticObjects()
          : plannedAnonymizeObjects({}, template, withPersons);
        for (const name of planned) {
          // A wildcard rule names no object a backup can read.
          if (name !== '' && name !== '*' && !objects.includes(name)) objects.push(name);
        }
      }
      const response = buildResponse(this.deps, msg, 'backup:objects:response', { objects });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} objects=${objects.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'backup:objects', 'dataops:error', msg, err);
    }
  }

  /**
   * The objects a coverage or a preview reads for a request, as the run it
   * stands for plans them (`plannedAnonymizeObjects`): Account among them in
   * an org with person accounts, which is asked only when it decides.
   */
  private async plannedObjectsIn(
    conn: { describe: (objectApiName: string) => Promise<{ fields: MaskableField[] }> },
    payload: { objects?: string[] },
    template: ListedAnonymizationTemplate,
  ): Promise<string[]> {
    const persons =
      personRowsOnly(payload, template, ACCOUNT) &&
      (await orgHasPersonAccounts(conn, this.deps.log));
    return plannedAnonymizeObjects(payload, template, persons);
  }

  /**
   * Answer `dataops:anonymize:coverage`: before an Anonymize, how many rows of
   * each object the template masks the org holds, and how many of them its
   * latest backup holds — what a restore can bring back once the run has
   * masked them all.
   *
   * A backup reads each object up to a cap of rows the user sets
   * (`sandforge.backup.maxRecordsPerObject`), and a masking run masks every
   * row: a backup taken just before an Anonymize of an object larger than the
   * cap brings back that many rows and leaves the rest masked, and nothing
   * said so. Each object says whether its backup stopped at the cap, or on a
   * read that failed. Read-only: one count per object, and the backups kept
   * on this machine. An object the org will not count is listed with no count
   * rather than failing the answer.
   *
   * Asked with the objects and the filter a run would be given, it counts
   * what that run would mask, and finds the checkpoint that run would resume:
   * an object the template has no rule for is not listed, as the run masks
   * nothing there.
   */
  private async handleAnonymizeCoverage(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsAnonymizeCoveragePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    let template = this.findTemplate(parsed.templateId);
    if (!template) {
      this.refuseUnknownTemplate('dataops:anonymize:coverage', msg, parsed.templateId);
      return;
    }
    try {
      const backup = this.latestBackup(parsed.orgId);
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // The set of slices of this template left open on the org: a run is
      // refused while it is, and resumed or given up.
      const openSet = this.sliceSets.openFor(parsed.orgId, parsed.templateId);
      const asResume = parsed.resume === true || openSet !== undefined;
      // The automatic template's rules, as Preview showed them or the org gives them now; of
      // the run that stopped, those a resume masks with.
      const ofLast = isAutomaticTemplate(template)
        ? this.automaticPlans.frozen(parsed.orgId, parsed)
        : undefined;
      let automatic: AutomaticMaskingPlan | undefined;
      if (isAutomaticTemplate(template)) {
        const plans = this.automaticPlans;
        const resumes = asResume ? parsed : undefined;
        const planned = await plans.of(parsed.orgId, parsed.objects, 'kept', resumes);
        template = planned.template;
        automatic = planned.plan;
      }
      // Of a command, what it sent before; and one answer per object for all of it.
      const command = tallyInForce();
      const requests = command ?? new RequestTally();
      requests.count(conn);
      const described = describedOnce(conn);
      const objects: AnonymizeCoverageObject[] = [];
      const planned = await this.plannedObjectsIn(described, parsed, template);
      /** What a plan in slices reads of each object: its rows, counted or the org's figure, and its fields. */
      const toPlan: Array<{ objectName: string; rows?: number; approximate?: true }> = [];
      for (const objectName of planned) {
        if (!masksObject(template, objectName)) continue;
        const objectApiName = sanitizeSoqlObjectName(objectName);
        const where = whereOfObject(parsed, template, objectName);
        let count: number | null = null;
        let figure: number | undefined;
        try {
          count = await this.countRows(conn, objectApiName, undefined, where);
        } catch (err: unknown) {
          this.deps.log(
            `[WARN] dataops:anonymize:coverage: ${objectApiName} not counted: ${extractErrorMessage(err)}`,
          );
          figure = await this.approximateCount(conn, objectApiName, err);
        }
        toPlan.push({
          objectName,
          ...(count !== null ? { rows: count } : figure !== undefined ? { rows: figure } : {}),
          ...(count === null && figure !== undefined ? { approximate: true as const } : {}),
        });
        const held = backup?.objects.find(
          (o) => o.objectApiName.toLowerCase() === objectApiName.toLowerCase(),
        );
        // A backup held to a filter holds the rows under it, not the object:
        // it covers a run held to that filter, and no other.
        const filtered = held?.where !== undefined && held.where !== where;
        // Said before the run writes them: a query typed in the org leaves them out.
        const archived = await countArchived(conn, objectApiName, where);
        objects.push({
          objectApiName,
          count,
          ...(archived !== undefined ? { archived } : {}),
          backedUp: filtered ? 0 : (held?.recordCount ?? 0),
          truncated: !filtered && held?.truncated === true,
          ...(held?.stoppedAt && !filtered ? { stoppedAt: held.stoppedAt } : {}),
          ...(filtered ? { filtered: true as const } : {}),
        });
      }
      const size = openSet?.size ?? this.backupCap();
      // Planned in slices when asked, or when an object holds more rows than
      // a snapshot does: what the run would cost, the org's day among it.
      let planOnce: (() => Promise<SlicePlan>) | undefined;
      if (
        parsed.slices === true ||
        openSet !== undefined ||
        toPlan.some((o) => (o.rows ?? 0) > this.backupCap())
      ) {
        const { people } = await this.peopleOf(
          this.historyWork(parsed, template, planned),
          described,
          { conn, engine: { anonymizeAhead: (row) => row }, about: 'dataops:anonymize:coverage' },
        );
        // A command asks what the org runs before its question: read here, it
        // is the same read, and the plan knows its cost and its duplicate rules.
        const written = toPlan.filter((o) => (o.rows ?? 0) > 0);
        const names = written.map((o) => sanitizeSoqlObjectName(o.objectName));
        const automation =
          command && names.length > 0
            ? await this.automationRead(parsed.orgId, names).catch(() => undefined)
            : undefined;
        const ruled = duplicateRulesOn(automation, names).map((on) => on.objectApiName);
        const inputs = [];
        const ahead: SliceAhead[] = [];
        const left = [];
        const toVerify: ObjectToVerify[] = [];
        for (const o of toPlan) {
          if (o.rows === undefined) continue;
          const objectRules = rulesOfObject(template, o.objectName);
          const personRules = personRulesOfObject(template, o.objectName);
          // The fields its snapshots keep weigh only on the disk: a describe
          // the org refuses leaves the template's own count of them.
          const masked = await this.maskedFields(
            described,
            sanitizeSoqlObjectName(o.objectName),
            this.maskingRules(o.objectName, objectRules),
            this.maskingRules(o.objectName, personRules),
          ).then(
            ({ select }) => select.split(',').map((field) => field.trim()),
            () => undefined,
          );
          const fields = masked?.length ?? objectRules.length + personRules.length + 1;
          const objectApiName = sanitizeSoqlObjectName(o.objectName);
          const input = {
            objectApiName,
            rows: o.rows,
            fields,
            duplicateRule: ruled.includes(objectApiName),
            peopleReads: await people.readsPerBatch(objectApiName).catch(() => 0),
            ...(o.approximate ? { approximate: true } : {}),
          };
          inputs.push(input);
          // Of a set left open, what a resume of it has still to mask.
          const entry = openSet?.objects.find((of) => of.objectApiName === objectApiName);
          const held = entry ? setRows({ objects: [entry] }) : 0;
          const past = entry?.done ? 0 : Math.max(0, o.rows - held);
          const rows = past + (entry ? rowsLeftInSlices(entry) : 0);
          if (masked) {
            const slices = slicesHeld(entry?.slices ?? [], past, size);
            const describe = await described.describe(objectApiName);
            toVerify.push({ objectApiName, described: describe, masked, slices });
          }
          const taken = aheadOf(entry, rows, input);
          left.push({ ...input, rows: taken.rows });
          ahead.push(taken);
        }
        const cost = planSlices(inputs, size, this.pageSizeFor(parsed.orgId), 'masking');
        for (const object of objects) {
          const slicePlan = cost.objects.find((o) => o.objectApiName === object.objectApiName);
          if (slicePlan) object.slicePlan = slicePlan;
        }
        const pageSize = this.pageSizeFor(parsed.orgId);
        const toSend = openSet ? planSlices(left, size, pageSize, 'masking') : cost;
        const diskFree = await this.freeBytes();
        // Once the coverage read all it reads: a command's run sends it first.
        planOnce = async () => {
          const readsLimits = 1;
          const before =
            requests.sent() + readsLimits + (command ? 0 : AUTOMATION_READ_ABOUT - ahead.length);
          const run = { size, pageSize, resumes: openSet !== undefined, before };
          const sent = withReadsBefore(toSend, ahead, run);
          return {
            ...sent,
            bulkBatches: 0,
            diskBytes: toSend.diskBytes,
            ...(diskFree !== undefined ? { diskFree } : {}),
            seconds: toSend.seconds,
            verify: verificationRequests(toVerify),
            apiBudget: await this.apiBudgetFor(conn, sent.requests),
          };
        };
      }
      // What field history keeps of the fields the run writes, said before it writes them.
      const written = this.historyWork(parsed, template, planned);
      const history = await this.maskingHistoryOf(conn, described, written, {
        count: true,
        // The rules the org does not take on every record are said there too.
        onRules: (name, rules) => sayValuesAhead(objects, name, rules),
      });
      // What the run is refused over before it writes, said by what asks before it.
      const empty = new Set(objects.filter((o) => o.count === 0).map((o) => o.objectApiName));
      const encrypted = await this.encryptedNotKept(
        conn,
        described,
        written.filter((w) => !empty.has(sanitizeSoqlObjectName(w.objectName))),
        !this.onCommandLine,
      );
      const offered = await this.resumeOfferOf(
        conn,
        described,
        parsed,
        ofLast ?? { template },
        openSet,
      );
      const plan = await planOnce?.();
      const waiting = this.waiting.saidOn(parsed.orgId);
      const response = buildResponse(this.deps, msg, 'dataops:anonymize:coverage:response', {
        templateId: parsed.templateId,
        ...(waiting.length > 0 ? { waiting } : {}),
        ...(backup
          ? { backup: { operationId: backup.operationId, timestamp: backup.timestamp } }
          : {}),
        objects,
        ...offered,
        ...(plan ? { plan } : {}),
        ...(openSet ? { sliceSet: sliceSetOpenOf(openSet) } : {}),
        ...(history.length > 0 ? { history: history.map(saidOfHistory) } : {}),
        ...(encrypted !== undefined ? { encryptedNotKept: encrypted } : {}),
        ...(automatic ? { automatic } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} objects=${objects.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:anonymize:coverage', 'dataops:error', msg, err);
    }
  }

  /**
   * What a coverage says of the last run of its template on its org: the
   * resume it offers, or why it offers none (`offerResume`). Of the automatic
   * template, what a resume leaves that a run would mask today, too.
   *
   * @param by - The rules a resume masks with, and their plan when drawn from the org.
   */
  private async resumeOfferOf(
    conn: Connection,
    described: ReturnType<typeof describedOnce>,
    asked: { orgId: string; templateId: string; objects?: string[]; where?: string },
    by: { template: ListedAnonymizationTemplate; plan?: AutomaticMaskingPlan },
    openSet: BackupSet | undefined,
  ): Promise<ResumeOffer> {
    const { template, plan } = by;
    const planned = await this.plannedObjectsIn(described, asked, template);
    const where = filterOf(asked);
    const offer = await offerResume(
      {
        ...asked,
        rules: template.rules,
        objects: planned,
        ...(where !== undefined ? { where } : {}),
        ...(openSet ? { openSet } : {}),
      },
      {
        reading: this.journals.reading(asked.orgId, asked.templateId, [
          maskingLineOf(planned, where),
        ]),
        lost: (checkpoint) => this.valuesLost(checkpoint, openSet),
        // An org that would not say of a field says it to the resume itself.
        stopped: (objects) =>
          this.resumeStopped(described, template, planned, objects, openSet).catch(
            (err: unknown) => {
              this.deps.log(
                `[WARN] dataops: a resume was not checked: ${extractErrorMessage(err)}`,
              );
              return undefined;
            },
          ),
        // Past where it stopped, the rows a resume reads, counted as the run counts them.
        countPast: (name, after) =>
          this.countRows(conn, name, after, whereOfObject(asked, template, name)).catch(() => null),
        heldOf: (name, rows) => resumes.heldInOrg((soql) => rowsById(conn, name, soql), name, rows),
      },
    );
    if (!offer.checkpoint || !plan) return offer;
    const since = await this.automaticPlans.since(asked.orgId, asked.objects, { template, plan });
    return { ...offer, checkpoint: { ...offer.checkpoint, automatic: plan, ...since } };
  }

  /** Why no resume carries a run on, for what it kept: a snapshot, a slice's or its key, lost. */
  private async valuesLost(
    checkpoint: MaskingCheckpoint,
    openSet: BackupSet | undefined,
  ): Promise<ResumeRefused | undefined> {
    if (!openSet || checkpoint.setId === undefined) return this.snapshotLost(checkpoint);
    const voice = this.onCommandLine ? undefined : 'page';
    if ((await this.keyOfSet(openSet)) === undefined) {
      return { code: SLICE_REFUSAL.keyLost, message: this.words.keyLost(openSet, voice) };
    }
    const rowsOf = (name: string): SliceRows => this.sliceRowsOf(name, voice);
    const message = await slicesLost(openSet, checkpoint.objects, rowsOf);
    return message === undefined ? undefined : { code: SNAPSHOT_DAMAGED, message };
  }

  /**
   * Why the run a resume would be is refused before it writes: a field its
   * rules mask that the org hides, or one the user may not edit, of an object
   * it has records left to mask of.
   */
  private async resumeStopped(
    described: ReturnType<typeof describedOnce>,
    template: ListedAnonymizationTemplate,
    planned: readonly string[],
    objects: readonly MaskingResumeObject[],
    openSet: BackupSet | undefined,
  ): Promise<ResumeRefused | undefined> {
    const work = writtenByResume(objects).map((objectApiName) => ({
      objectName: objectApiName,
      objectRules: rulesOfObject(template, objectApiName),
      personRules: personRulesOfObject(template, objectApiName),
      tally: { objectApiName, total: 1 },
    }));
    if (work.length === 0) return undefined;
    const carriesOn = openSet ? 'set' : 'run';
    const uncovered = await this.uncoveredBy(described, template, planned, work, carriesOn);
    if (uncovered) return { code: uncovered.code, message: uncovered.message };
    const denials = await maskingWritesDenied(
      described,
      work.map((w) => ({
        objectApiName: w.objectName,
        rules: [...w.objectRules, ...w.personRules],
      })),
    );
    return denials.length > 0
      ? { code: CRUD_FLS_DENIED, message: crudFlsDenials(denials) }
      : undefined;
  }

  /**
   * The objects a masking run of `template` writes, as its history is read
   * for them: each with the filter its rows are held to, and its rules.
   */
  private historyWork(
    scope: { objects?: string[]; where?: string },
    template: ListedAnonymizationTemplate,
    planned: readonly string[],
  ): HistoryWork[] {
    return planned
      .filter((objectName) => masksObject(template, objectName))
      .map((objectName) => {
        const where = whereOfObject(scope, template, objectName);
        return {
          objectName,
          ...(where !== undefined ? { where } : {}),
          objectRules: rulesOfObject(template, objectName),
          personRules: personRulesOfObject(template, objectName),
        };
      });
  }

  /**
   * What field history keeps of the fields a masking run writes, object by
   * object (`readMaskingHistory`): the fields it writes as the run resolves
   * them, its person accounts' on Account among them, and the records it is
   * for. Nothing here stops anything: a read the org refuses is logged, and
   * the history said unread on the object it was for, or not said at all.
   */
  private async maskingHistoryOf(
    conn: Connection,
    described: MaskingDescribes & { describe: (name: string) => Promise<unknown> },
    work: readonly HistoryWork[],
    options: { count: boolean; onRequest?: (what: string) => void; onRules?: OnRules },
  ): Promise<HistoryOfObject[]> {
    const targets: HistoryTarget[] = [];
    for (const w of work) {
      if (w.objectRules.length === 0 && w.personRules.length === 0) continue;
      const objectApiName = sanitizeSoqlObjectName(w.objectName);
      const fields = await this.maskedFields(
        described,
        objectApiName,
        this.maskingRules(w.objectName, w.objectRules),
        this.maskingRules(w.objectName, w.personRules),
      ).then(
        ({ rules }) => {
          options.onRules?.(objectApiName, rules);
          return rules
            .map((r) => r.fieldApiName)
            .filter((f, i, all) => f !== 'Id' && f !== '*' && all.indexOf(f) === i);
        },
        () => [] as string[],
      );
      targets.push({
        objectApiName,
        fields,
        records: w.where !== undefined ? { where: w.where } : { all: true },
      });
    }
    try {
      return await readMaskingHistory(
        historyOrgOf(conn, options.onRequest, (name) => described.describe(name)),
        targets,
        options,
      );
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops:anonymize: the field history of what it writes was not read: ` +
          extractErrorMessage(err),
      );
      return [];
    }
  }

  /**
   * Answer `dataops:anonymize:preview`: before an Anonymize, the first rows of
   * each object the template masks, each masked field as the org holds it
   * and as Apply would write it.
   *
   * Read-only: a describe and one page of {@link PREVIEW_ROWS} rows per object,
   * the page a run reads first, and no update — so neither the guard nor the
   * org lock stands in its way. The panel offered a Preview that ran the
   * irreversible mutation itself, and then none: Apply masked every row of
   * the org with nothing shown before.
   *
   * The rows are masked as a run of this window masks them: the same rules,
   * settings and key, one engine across the objects in the run's order. A
   * digest, a mask, a constant or a truncation is what Apply writes. A made-up
   * name is too on the first object; on the next ones Apply may draw another
   * for a record whose name an earlier record of the run already took, which
   * only a run through every record before it can tell. An object the org will
   * not describe or read is listed with what it said rather than failing the
   * answer. Asked with the objects and the filter a run would be given, it
   * shows the first rows that run would mask.
   *
   * It says what Apply would be refused for (`uncoveredBy`, and what the
   * user may not edit, `maskingWritesDenied`), and nothing Apply would not: a
   * hidden field of an object with no row stops no run, so it is not named.
   */
  private async handleAnonymizePreview(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      dataOpsAnonymizePreviewPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    let template = this.findTemplate(parsed.templateId);
    if (!template) {
      this.refuseUnknownTemplate('dataops:anonymize:preview', msg, parsed.templateId);
      return;
    }
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // The automatic template's rules, read from the org again: what Apply masks with.
      let automatic: AutomaticMaskingPlan | undefined;
      if (isAutomaticTemplate(template)) {
        const planned = await this.automaticPlans.of(parsed.orgId, parsed.objects, 'again');
        template = planned.template;
        automatic = planned.plan;
      }
      const { AnonymizationEngine } = await import('../../modules/dataops/AnonymizationEngine.js');
      // The window's key, as Apply's engine is given: see `maskingKey`.
      const engine = new AnonymizationEngine(undefined, this.maskingKey, automatic !== undefined);
      const objects: AnonymizePreviewObject[] = [];
      const fieldsNotFound: Array<{ objectApiName: string; fieldApiName: string }> = [];
      // Its fields and the user's access to them read from one describe, as a run reads them.
      const described = describedOnce(conn);
      const planned = await this.plannedObjectsIn(conn, parsed, template);
      const { people, inOrder } = await this.peopleOf(
        this.historyWork(parsed, template, planned),
        described,
        { conn, engine, about: 'dataops:anonymize:preview' },
      );
      for (const { objectName, objectRules, personRules } of inOrder) {
        const objectApiName = sanitizeSoqlObjectName(objectName);
        try {
          const { rules, select, missing, rulesOf, lengths } = await this.maskedFields(
            described,
            objectApiName,
            this.maskingRules(objectName, objectRules),
            this.maskingRules(objectName, personRules),
          );
          const page = await maskingPage(
            conn,
            objectApiName,
            select,
            PREVIEW_ROWS,
            undefined,
            whereOfObject(parsed, template, objectName),
          );
          checkApiLimits(conn.limitInfo, `dataops:anonymize:preview ${objectApiName}`);
          const holdsRows = page.records.length > 0;
          if (holdsRows) {
            fieldsNotFound.push(
              ...missing.map((fieldApiName) => ({ objectApiName, fieldApiName })),
            );
          }
          // What Apply's own check refuses, `CRUD_FLS_DENIED`, said before the click.
          const [denied] = holdsRows
            ? await maskingWritesDenied(described, [
                { objectApiName, rules: [...objectRules, ...personRules] },
              ])
            : [];
          // Each row by the rules its kind of account can hold, as Apply masks it.
          const rulesOfEach = page.records.map(rulesOf);
          const around = await people.of(objectApiName, page.records, rulesOf);
          const masked = page.records.map(
            (record, index) =>
              engine.anonymize([record], rulesOfEach[index], lengths, around?.(record))[0],
          );
          const fields = rules
            .map((r) => r.fieldApiName)
            .filter((field, i, all) => field !== 'Id' && all.indexOf(field) === i);
          objects.push({
            objectApiName,
            fields,
            ...(holdsRows && rules.length === 0 ? { notCovered: true as const } : {}),
            ...(denied ? { writeDenied: { deniedFields: [...denied.deniedFields] } } : {}),
            methods: Object.fromEntries(rules.map((r) => [r.fieldApiName, r.method])),
            rows: page.records.slice(0, PREVIEW_ROWS).map((original, index) => {
              const before: Record<string, AnonymizePreviewValue> = {};
              const after: Record<string, AnonymizePreviewValue> = {};
              const applied = new Set(rulesOfEach[index].map((rule) => rule.fieldApiName));
              for (const field of fields) {
                before[field] = previewValue(original[field]);
                // An empty field is left as it is: Apply writes nothing into it,
                // nor into a field the row's kind of account cannot hold.
                after[field] =
                  isFilledValue(original[field]) && applied.has(field)
                    ? previewValue(masked[index][field])
                    : before[field];
              }
              return { id: String(original.Id ?? ''), before, after };
            }),
          });
        } catch (err: unknown) {
          const reason = extractErrorMessage(err);
          this.deps.log(`[WARN] dataops:anonymize:preview: ${objectApiName} not read: ${reason}`);
          objects.push({ objectApiName, fields: [], rows: [], error: reason });
        }
      }
      const response = buildResponse(this.deps, msg, 'dataops:anonymize:preview:response', {
        templateId: parsed.templateId,
        objects,
        fieldsNotFound,
        ...(automatic ? { automatic } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} objects=${objects.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:anonymize:preview', 'dataops:error', msg, err);
    }
  }

  /**
   * The newest backup kept for an org, as its metadata records it, or
   * undefined when none is. Keys as `pruneBackups` reads them.
   */
  private latestBackup(orgId: string): KeptBackup | undefined {
    let latest: KeptBackup | undefined;
    for (const key of this.deps.configStore.getKeysByPrefix('backup:')) {
      const operationId = key.slice('backup:'.length);
      if (operationId.includes(':')) continue;
      const meta = this.deps.configStore.get<{
        orgId?: string;
        timestamp?: string;
        objects?: KeptBackup['objects'];
        origin?: BackupMeta['origin'];
      }>(key);
      if (meta?.orgId !== orgId) continue;
      // A slice holds part of its set: the coverage names the set apart.
      if (meta.origin === 'slice') continue;
      const timestamp = meta.timestamp ?? '';
      if (latest && latest.timestamp.localeCompare(timestamp) >= 0) continue;
      latest = { operationId, timestamp, objects: meta.objects ?? [] };
    }
    return latest;
  }

  /**
   * Save the rules the page sends as a template of the user's.
   *
   * The library used to be the four templates that ship: nothing could be
   * added to it, and the Create Template button said so. A name any template
   * already goes by is refused, since the picker lists templates by name.
   */
  private handleTemplateSave(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      anonymizationTemplateSavePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const name = parsed.name.trim();
      const taken = this.listedTemplates().some(
        (t) => t.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (taken) {
        sendHandlerError(
          this.deps,
          'dataops:anonymization-template:save',
          'dataops:error',
          msg,
          new Error(`A template named "${name}" already exists. Pick another name.`),
          { code: 'DUPLICATE_NAME' },
        );
        return;
      }
      const template = this.savedTemplates.create(name, parsed.rules);
      const response = buildResponse(
        this.deps,
        msg,
        'dataops:anonymization-template:save:response',
        { template },
      );
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:anonymization-template:save', 'dataops:error', msg, err);
    }
  }

  /** Delete a template the user saved. One that ships is code, and is refused. */
  private handleTemplateDelete(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      anonymizationTemplateDeletePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const { templateId } = parsed;
    if ([...ANONYMIZATION_TEMPLATES, AUTO_PERSONAL_TEMPLATE].some((t) => t.id === templateId)) {
      sendHandlerError(
        this.deps,
        'dataops:anonymization-template:delete',
        'dataops:error',
        msg,
        new Error(`Template "${templateId}" ships with SandForge and cannot be deleted.`),
        { code: 'BUILT_IN' },
      );
      return;
    }
    try {
      const inUse = this.sliceSets.openFor(undefined, templateId);
      const kept = inUse && this.savedTemplates.load(templateId);
      if (kept) {
        sendHandlerError(
          this.deps,
          'dataops:anonymization-template:delete',
          'dataops:error',
          msg,
          new Error(
            templateInUseMessage(
              kept.name,
              { setId: inUse.setId, orgName: this.orgNameOf(inUse.orgId) },
              this.onCommandLine ? undefined : this.words.ways(undefined),
            ),
          ),
          { code: SLICE_REFUSAL.runOpen },
        );
        return;
      }
      const deleted = this.savedTemplates.delete(templateId);
      const response = buildResponse(
        this.deps,
        msg,
        'dataops:anonymization-template:delete:response',
        { templateId, deleted },
      );
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(
        this.deps,
        'dataops:anonymization-template:delete',
        'dataops:error',
        msg,
        err,
      );
    }
  }
}
