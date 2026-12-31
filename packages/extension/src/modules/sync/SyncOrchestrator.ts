import type {
  ConflictRecord,
  RecordTypeGiven,
  SyncConfig,
  SyncConflictsSettled,
  SyncDeltaOutcome,
  SyncExecutionResult,
  SyncFieldsSince,
  SyncObjectConfig,
  SyncLinkedToCopies,
  SyncObjectResult,
  SyncObjectSimulation,
  SyncPersonContacts,
  SyncSimulationResult,
  SyncValidationRule,
  SyncWriteCheck,
  SyncWriteOrder,
  GrappeConfig,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_OBJECT,
  SF_LIMITS,
  TRANSFORM_RULE_BAD_PATTERN,
  TRANSFORM_RULE_NO_FIELD,
  fileCopyRefusal,
  fieldlessTransformRefusal,
  fieldlessTransformRules,
  sanitizeSoqlObjectName,
  syncMatchKeyOf,
  unreadablePatternRefusal,
  unreadablePatternRules,
} from '@sandforge/shared';
import {
  buildObjectResult,
  linkedRecordOf,
  notReachedOf,
  unsetOf,
  withCurrencies,
  withMatchKey,
  type DataSync,
  type LookupsSet,
  type OperationOutcome,
  type PendingLookup,
} from './DataSync.js';
import { PairsNotedByCall } from './callPlaces.js';
import {
  LookupsOwedByRun,
  owedFell,
  owedLookupsLines,
  owedAtTheGate,
  payOwedLookups,
  simulateOwedLookups,
  withWhatRunAgainDoes,
  type OwedLookupsPaid,
} from './owedLookups.js';
import { SYNC_EARLIER_RUN_OPEN, earlierRunOpenOf, type EarlierRuns } from './earlierRunOpen.js';
import { EarlierKeys, SYNC_KEY_ANONYMIZED } from './earlierKeys.js';
import { CLASSIFICATION_UNREAD } from '../../core/precheck/unreadClassification.js';
import { syncClassificationRefusal } from './syncClassificationRefusal.js';
import type { KeysToLeave } from './keysAsRead.js';
import { EarlierCopies, copiesHoldingValues } from './linkedToCopies.js';
import { SYNC_ALREADY_RUNNING, type SyncRunLock } from './syncRunLock.js';
import type {
  SyncCopyReplaced,
  SyncIdMapStore,
  SyncLinkPair,
  SyncOwedLookup,
} from './SyncIdMap.js';
import type { ConflictResolver } from './ConflictResolver';
import { fieldsFilledFrom, type FieldMappingService } from './FieldMapping.js';
import type { TransformPipeline } from './TransformPipeline';
import type { CoreServices } from '../../services.js';
import type { PauseGate } from './PauseGate.js';
import {
  matchKeyFieldsOf,
  targetAccessOf,
  targetRefusalMessage,
  withFieldsOfItsQuery,
  withKeyAsTargetNamesIt,
  type MatchKeyField,
  type TargetRefusal,
  type TargetWriteFields,
} from './targetWriteFields.js';
import {
  MatchKeyReadCancelled,
  matchKeyNotReadMessage,
  matchKeyRefusedReadMessage,
  matchKeySimulatedRefusals,
  resolveMatchKeys,
  type MatchKeyResolution,
} from './syncMatchKeys.js';
import { parentReadsOf, parentsNotAskedNotes, refuseParentsNotHeld } from './matchKeyParents.js';
import type { LookBefore } from '../../core/removal/unlessChanged.js';
import { asThePlatformLeft, type WhereLeft } from '../../core/common/fillWhereLeft.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { OwnRecords, takenOf, type OwnRecordUpdated } from '../../core/common/ownRecords.js';
import { askedWithArchived } from '../dataops/archivedActivities.js';
import { overwriteKeyOf, stampsBeforeDelete, type OverwriteKeyShape } from './syncOverwrites.js';
import { deletionsKeptWords, type HangingUnder, type NotCarriedBecause } from './deletionsKept.js';
import {
  GoneAlong,
  wentAlongWords,
  wouldGoAlongWords,
  type GoneAlongReads,
  type GoneAlongSaid,
} from './goneAlong.js';
import {
  DeletionsCarried,
  type DeletionsAnswered,
  type DeletionsCarriedDeps,
} from './deletionsCarried.js';
import { foreseeNeverBack, foreseenWords, idKey } from './deletionTies.js';
import {
  DeletionsSimulated,
  deletionOrder,
  keptKeys,
  stillHanging,
  type HangingInput,
  type StillHanging,
} from './hangingUnder.js';
import { LateEdits } from './lateEdits.js';
import { lookupsNotHeld, lookupsToCount } from './lookupsNotHeld.js';
import {
  createOnlyKeptOf,
  createOnlyReadOf,
  RecordsStoodFor,
  stoodUnder,
  withCreateOnlyKept,
  type CreateOnlyReads,
} from './createOnlyKept.js';
import { withListPricesLeftOut } from '../../core/common/orderLineListPrices.js';
import {
  standardAmountsUnreadNotes,
  withPricesAtStandard,
} from '../../core/common/standardPriceAmounts.js';
import { withReplacedOrgs, type OrganizationIds } from './replacedOrgs.js';
import { conflictsSettledBy, withConflictsSettled } from './syncConflicts.js';
import {
  ACCOUNT_FIELD,
  directRelationsAtTheGate,
  directRelationsFell,
  directRelationsNotes,
  directRelationsOf,
  directRelationsUnreadNote,
  giveDirectRelations,
  givenFieldsOf,
  mayMeetDirectRelations,
  relationsThePlatformMayMake,
  simulatedDirectRelations,
  withDirectRelations,
  withoutTaken,
  writtenContactOf,
  type DirectRelation,
  type DirectRelationsSaid,
  type RelationRow,
} from './directRelations.js';
import {
  accountUpdateOf,
  accountWrittenBy,
  accountsGiven,
  accountsStillWithout,
  deletedWithTheirAccount,
  filledSince,
  isContact,
  mayHoldPersonContacts,
  noteAccountsWritten,
  personContactsAtTheGate,
  personContactsNotes,
  personContactsOf,
  withPersonContacts,
  type PersonAccountGiven,
  type PersonContactTie,
  type PersonContactsCounted,
} from './personContacts.js';
import {
  contactsNamed,
  personLookupsLeftEmpty,
  tiePersonContactsNamed,
  type PersonContactReads,
  type PersonLookupsLeftEmpty,
} from './namedPersonContacts.js';
import {
  emailRelationNotes,
  leavesOutTheirAddress,
  tieEmailRelations,
  withEmailRelations,
  writesEmailRelations,
  type LinkedSaid,
} from './syncEmailRelations.js';
import { linkFeedPosts, writesFeedPosts } from './syncFeedPosts.js';
import { SyncEmailTasks, tasksLinkedNote, tasksThePlatformMayWrite } from './syncEmailTasks.js';
import {
  SyncLateTies,
  emailsOfEarlierRuns,
  emailsTiedLate,
  emailsTiedLateAtMost,
  emailsTiedLateNote,
  withLateTies,
  type SyncLateTiesSettled,
} from './syncLateTies.js';
import { mayHaveWrittenOf } from '../../core/engine/brokenCall.js';
import { EmailsAsSent } from '../../core/common/emailsAsSent.js';
import { relationsOfEmails } from '../../core/common/emailTasks.js';
import { TIED_TO } from '../../core/common/emailRelations.js';
import type { TargetByKeyFn } from './targetByKey.js';
import { SyncRunFailure, SyncRunRefused, SyncRunUncounted } from './SyncRunFailure.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import type {
  SyncCountedObject,
  SyncCountedWrite,
  SyncDeletionsForeseen,
  SyncWriteGate,
} from './SyncRunGate.js';
import { lookupsOf, orderSyncObjects, type WriteLookup } from './syncWriteOrder.js';
import { heavyReadAdvice } from './syncReadCap.js';
import { uncountedWords } from './syncUncounted.js';
import { RUN_NOTES } from './runNotes.js';
import type { SyncObjectBegun } from './syncRunProgress.js';
import { encryptedUnreadOf, type MaskedFieldsOf } from './encryptedFields.js';
import { heldBackOf, type SyncHeldBackObject } from './syncHeldBack.js';
import { ChangedBefore } from '../forge/changedBefore.js';
import { contactPointFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import { contactPointsReadBy } from '../forge/stages/contactPointForms.js';
import {
  askedByKey,
  REFUSED_BY_THE_TARGET,
  keysCarried,
  refusedOnTheirFields,
  refusedOnUniqueValues,
  repeatedKeysOf,
  simulateObjectOutcome,
  simulateRecord,
  simulationKey,
  targetKeyOf,
  writeCallsOf,
  type SimulatedRecord,
} from './SyncSimulation.js';
import {
  SyncRunLinks,
  namedTargetRecordTypes,
  prepareSyncRows,
  recordTypeGivenOfRows,
  type CreatedWithoutRecordType,
  type PreparedSyncRows,
  type SyncWriteRun,
} from './syncRowPreparation.js';
import {
  recordTypeReadBackSoql,
  recordTypesReadBack,
} from '../../core/metadata/recordTypeGiven.js';
import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import type { ForgeWriteGateAnswer } from '../forge/ForgeExecutor.js';
import { PricesHeld, pricesLinkedAtTheGate, pricesLinkedNotes } from './pricesHeld.js';
import {
  namesAPricebook,
  pricesHeldWithTheirs,
  pricesHeldWithTheirsNote,
  settleSyncPrices,
  STANDARD_PRICEBOOK_MATCHED_NOTE,
  withPricesSettled,
  type SettledSyncRows,
  type StandardPricebooks,
} from './syncPrices.js';
import { describeSettledPrices } from '../forge/stages/PriceCurrencies.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import { emptiedSince, RequiredLists } from '../forge/stages/requiredLists.js';
import { fillEmptiedLists, givenStillHeld } from './emptiedLists.js';
import { valuesNotListed } from './valuesNotListed.js';
import {
  contactPointsOfResult,
  contactPointsOfRun,
  neutralizeSyncRows,
} from './syncContactPoints.js';
import {
  SyncRunAnonymizer,
  syncAnonymizes,
  syncMatchedOn,
  type SyncAnonymizationDeps,
  type TextsUnsure,
} from './syncAnonymization.js';
import { NamesAwaited } from './namesAwaited.js';
import { settleTextsOwed, textsOwedAfter } from './textsOwed.js';
import { ownFieldsOfRow } from './ruledRowLink.js';
import { leaveTextsOut, requiredTextsOf, type TextsLeftOut } from './textsLeftOut.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { SyncRecordTypes } from './syncRecordTypes.js';
import {
  CURRENCY_FIELD,
  describeCurrencyReplaced,
  type CurrencyChange,
  type RunCurrencies,
} from '../../core/common/recordCurrencies.js';
import { lettingOthersAnswer } from '../../core/common/recordByRecord.js';
import { currencyOfNewRelations } from '../../core/common/relationCurrency.js';
import {
  anonymizedWithOf,
  changedSinceLiteral,
  deletionKeyOf,
  deletionsUnreadWords,
  deletionNotes,
  deletionsFrom,
  deltaOutcomeOf,
  fieldsKept,
  planObjectRead,
  emptiedUntold,
  wholeWhereEmptied,
  sourceReadWhere,
  tallyDeletions,
  type DeletionTally,
  type ObjectReadPlan,
  type SyncDeltaLoad,
  type SyncDeltaReads,
  type SyncDeltaStore,
} from './SyncDelta.js';
import {
  ACCOUNT,
  CONTACT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  EMAIL_MESSAGE,
  OPPORTUNITY_CONTACT_ROLE,
  PERSON_ACCOUNT_FLAG,
  RowsLeftToThePlatform,
  type RowsLeftOut,
  TASK,
  TASK_RELATION,
  isPersonAccountField,
  leftToThePlatformNote,
  lookupsThePlatformFills,
  rolesMadeAlikeWords,
  rolesThePlatformWrote,
  rolesThePlatformWrites,
  type PlatformRolesFound,
} from '../../core/common/platformRecords.js';
import {
  copyPlannedFiles,
  fileStorageShortfallRefusal,
  plannedFileRequests,
  planRunFiles,
  SyncFilesRefusedError,
  type SyncFileDeps,
  type SyncFilePlan,
  type TiedRecords,
} from './SyncFiles.js';
import { leavesRowsOut, rowsLeftOutOf } from './rowsLeftOut.js';
import {
  askedAndNotSent,
  leftToThePlatformSaid,
  lessHeldBack,
  rowsIn,
  rowsNotSentAtTheGate,
  type RowsNotSent,
} from './rowsNotSentAtTheGate.js';
import { filterNotFollowed, type FilterField } from './filterNotFollowed.js';
import { fieldsSent, fieldsSinceWhole, type SourceField } from './fieldsSince.js';
import { linksWithMatched, matchParents, type MatchedParents } from './matchedParents.js';
import { RelatedDeletions } from './relatedDeletions.js';
import {
  narrowedReads,
  readsRelatedOnly,
  relatedRecordsOf,
  type RelatedRecords,
} from './relatedRecords.js';
import type { SourceRowsFn } from './sourceLookups.js';
import {
  OwnWritesOfRun,
  ownWritesOf,
  settlesByDate,
  writesOverHeld,
  type SyncOwnWritesStore,
} from './ownWrites.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import {
  afterTheLines,
  createdUnkeptWords,
  fileStoppedResult,
  unkeptResult,
  type HeldStamp,
  type SyncCreationRecorder,
} from './SyncRunCreations.js';
import { createdIds } from './BulkDataWriter.js';

/** How a source read of one object is asked, beyond the object's own filter. */
export interface SourceRead {
  /**
   * On a delta read: only the records whose `SystemModstamp` is after this
   * SOQL datetime, as `sourceReadWhere` combines it with the filter.
   */
  changedSince?: string;
  /** Only the records of these ids, quoted and joined, as `sourceReadWhere` takes them. */
  among?: string;
  /**
   * Set on a count of some of the records the run reads, which the object's
   * filter is narrowed to: known from no list of the ids it reads.
   */
  narrowed?: true;
  /**
   * Told when a bound stopped the read before the source was exhausted, and
   * whether a higher one would read more (`higherBoundReadsMore`).
   */
  onBoundReached?: (raisable: boolean) => void;
}

/** Function to query records from an org */
export type OrchestratorQueryFn = (
  orgId: string,
  objectConfig: SyncObjectConfig,
  read?: SourceRead,
) => Promise<Record<string, unknown>[]>;

/** Function counting the records a query of an object would return */
export type OrchestratorCountFn = (
  orgId: string,
  objectConfig: SyncObjectConfig,
  read?: SourceRead,
) => Promise<number>;

/**
 * How many records of an object an org holds with each of `keys` in
 * `keyField`, by the key as `simulationKey` gives it. What a simulation asks
 * the target in place of the write: an upsert updates the one record its key
 * matches, creates one where it matches none and is refused where it matches
 * several; an update and a delete find their record by `Id` or fail.
 */
export type OrchestratorFindFn = (
  orgId: string,
  objectConfig: SyncObjectConfig,
  keyField: string,
  keys: readonly (string | number | boolean)[],
) => Promise<ReadonlyMap<string, number>>;

/** Grappe event emitted during partitioned sync execution */
export interface SyncGrappeEvent {
  type: 'grappe:started' | 'grappe:partitionProgress' | 'grappe:completed';
  payload: Record<string, unknown>;
}

/** Dependencies required by the SyncOrchestrator */
export interface SyncOrchestratorDeps {
  dataSync: DataSync;
  conflictResolver: ConflictResolver;
  fieldMapping: FieldMappingService;
  transformPipeline: TransformPipeline;
  querySource: OrchestratorQueryFn;
  /**
   * The records the target holds under the keys of the rows about to be
   * written, whatever filter and bound the source read keeps to: what a
   * bidirectional run compares its rows with (`targetByKey`).
   */
  queryTarget: TargetByKeyFn;
  /**
   * The classic encrypted fields of an object that the user the source is
   * read as reads masked (`maskedEncryptedFields`): taken out of every record
   * the read returns, before it is mapped, and named in the object's result
   * (`encryptedLeftOut`). Read masked, the value a run copied was the mask
   * itself. Without it, every field read goes on to the write.
   */
  maskedSourceFields?: MaskedFieldsOf;
  /**
   * The source's describe of an object, for the formulas a delta read's
   * filter names (`filterNotFollowed`). Without it, or where it fails, the
   * filter is told from its words alone.
   */
  sourceFields?: (
    objectApiName: string,
  ) => Promise<{ fields: ReadonlyArray<FilterField & SourceField> }>;
  grappeConfig?: GrappeConfig;
  onGrappeEvent?: (event: SyncGrappeEvent) => void;
  /**
   * Counts the source records of an object before anything is read: what a
   * run is held to before its first write (`writeGate`), and to
   * `grappeConfig.autoActivateThreshold` like Seed and Autopilot. Without it,
   * neither is measured; with no gate, a count that fails leaves the run
   * sequential, reporting nothing to the Grappe view — grappe mode must never
   * turn itself on.
   */
  countSource?: OrchestratorCountFn;
  /**
   * Of an account's or a contact's records under the object's filter, those
   * of person accounts: what their data storage is sized by, at 4 KB an
   * account and nothing a contact. None in an org without person accounts.
   */
  countPersonAccounts?: (objectConfig: SyncObjectConfig, read?: SourceRead) => Promise<number>;
  /**
   * The ids the read of an object returns, asked for alone, under the same
   * filter: what finds, before the first write, the records an insert of a
   * saved configuration leaves as they are, because an earlier run of it
   * copied them (`idMap`). Without it, or `findInTarget`, an insert writes
   * every record it reads.
   */
  readSourceIds?: (objectConfig: SyncObjectConfig) => Promise<string[]>;
  /**
   * The rows a statement over the source returns, to the bound the run reads
   * to: which records the lookups name of the objects it matches and never
   * writes (`SyncConfig.matched`), and their keys. Without it, a run of such
   * a configuration fails before its first write.
   */
  readSourceRows?: SourceRowsFn;
  /**
   * The most records of one object the source is read to, and what is told
   * of an object whose related records (`SyncObjectConfig.relatedOnly`)
   * passed it: its reads, by their ids, stop at none.
   */
  sourceBound?: { records: number; onCut: (objectApiName: string, read: number) => void };
  /**
   * What a run is held to before its first write: the records it writes,
   * counted under each filter (`countSource`), against the data storage the
   * target has left, its daily emails and the volume past which the user is
   * asked (`SyncRunGate`). A simulation is measured by it and asks nobody.
   * Without it, or `countSource`, nothing is measured.
   */
  writeGate?: SyncWriteGate;
  /**
   * The run's cancel: Live Operations' Cancel, through the registry the run
   * is listed in. Honoured before each object and between an object's reads
   * and its write, and by the writer, which aborts a Bulk API upload while its
   * job is still open and stops a REST write before each of its batches. A
   * write already sent is not taken back, and a closed Bulk API job runs to
   * its end; the objects after it are not synced, and the run answers with
   * the ones it reached and what the stopped one wrote, `cancelled` set.
   */
  signal?: AbortSignal;
  /**
   * The run's pause, asked from the Sync page. Waited on before each object
   * and before an object's write, as the writer waits on it before each batch
   * or job it opens; a cancel ends the wait. See {@link PauseGate}.
   */
  pauseGate?: PauseGate;
  /**
   * What the target holds: what a simulation asks in place of the write
   * (required there), and what a run asks of the copies an earlier run of a
   * saved configuration made, before it leaves their records as they are.
   */
  findInTarget?: OrchestratorFindFn;
  /**
   * The record count past which the run's writer sends an object's records
   * as a Bulk API job rather than in REST calls of its batch size
   * (`BulkApiExecutor`'s threshold): what tells a simulation which records
   * of an upsert go in one call (`writeCallsOf`). The writer's default when
   * absent.
   */
  bulkThreshold?: number;
  /**
   * What the target lets a write carry, the describe the write reads too: the
   * lookups of each object, which the run and a simulation write the parents
   * of first (`syncWriteOrder`), and for a simulation the fields a write
   * would carry. Without it the objects go in the configuration's order, and
   * a simulation takes every field the records carry as written.
   */
  describeTargetFields?: (objectApiName: string) => Promise<TargetWriteFields>;
  /**
   * The same, read again from the target rather than from what the run
   * holds: asked of the objects a run creates records of once the mute's
   * lease assigned a permission set (`leaseOfTheGate`), which may have opened
   * record types to the user the run writes as. Absent, such a run says what
   * the describe it holds gives a record created without a record type, and
   * reads back what the target gave all the same.
   */
  describeTargetFieldsAgain?: (objectApiName: string) => Promise<TargetWriteFields>;
  /**
   * The target's objects a person works with, by name (`workedObjects`): of
   * which a run that carries deletions counts what goes along with them.
   * Absent, it says nothing of it.
   */
  targetObjects?: GoneAlongReads['objects'];
  /**
   * The lease of the target's automation mute the run's gate took as it let
   * the run write (`mutingSyncWriteGate`), asked once the gate has answered:
   * how many permission sets it assigned the user the run writes as, and how
   * to give it back. The run gives it back once its last write is through,
   * before it reads back the record types the target gave: the bypass is
   * held no longer than the writes. Whoever took it gives it back again as
   * the run ends, however it ends; given back twice, a lease answers the
   * same. Absent, or answering nothing, the run took no lease.
   */
  leaseOfTheGate?: () => ForgeWriteGateAnswer['lease'];
  /**
   * The rows a statement over the target returns: what reads back, once the
   * run's writes are through, the record types the target gave the records
   * it created without one (`recordTypeReadBackSoql`), one request an object.
   * Without it, the run says what the describe says the target gives them,
   * and reads nothing back. With `scanAll`, through the org's `queryAll`.
   */
  queryTargetRows?: (soql: string, options?: { scanAll?: boolean }) => Promise<readonly unknown[]>;
  /**
   * The target's clock, which what the run gives its own records once they
   * are in is held to: what someone types on one between its read and its
   * call stays (`OwnRecords`). Without it, those are held to that read alone.
   */
  targetClock?: OrgClock;
  /**
   * What the record types of the target take of its lists, for a simulation
   * to say the value a write gives a field the target requires. Without it,
   * the first of the field's own list.
   */
  refusalReads?: Pick<RefusalReads, 'recordTypePicklists'>;
  /**
   * Keeps what the relations of contacts to other accounts hold before the
   * run's deletions take them (`relationsKeptIn`): its removal makes again
   * those Salesforce restores no more. Without it, they are said to be lost.
   */
  keepRelations?: DeletionsCarriedDeps['keepRelations'];
  /**
   * Tells, before a record the run deletes takes others of its deletions
   * along, which of them someone changed since the run read the target
   * (`unlessChanged.ts`): they stay, with it. Without it, they go.
   */
  look?: LookBefore;
  /**
   * The id of the user the run writes to the target as: what a simulation
   * reads the currency of the relations the platform makes from, and what
   * tells, of a record an upsert matched, whether someone wrote to it since.
   * Without it, a simulation names no currency among what an update gives
   * those relations, and a lookup such a record holds stays.
   */
  runningUser?: () => Promise<string | undefined>;
  /**
   * The same over the source: what tells which of the contacts a run's
   * records name are of person accounts (`namedPersonContacts`). Without it,
   * one the run does not read is written as any record the target may lack.
   */
  querySourceRows?: (soql: string) => Promise<readonly unknown[]>;
  /**
   * Told once, before the first write of a run that anonymizes, the fields it
   * leaves as the source holds them since it finds records by them
   * (`keysToLeaveLines`): their values are not read yet.
   */
  onKeysToLeave?: (keys: KeysToLeave) => void;
  /** Told of each object the run writes as it begins, before it is read. */
  onObjectBegun?: (begun: SyncObjectBegun) => void;
  /** For {@link SyncOrchestrator.simulate}: called before each object is read. */
  onSimulationProgress?: (done: number, total: number, objectApiName: string) => void;
  /**
   * Where a delta configuration's watermarks are kept, and what it asks the
   * orgs beside its reads: see `SyncDelta`. Without both, a configuration in
   * delta mode reads every object whole and says it was not run as a saved
   * one, since no watermark can be kept for it.
   */
  deltaStore?: SyncDeltaStore;
  deltaReads?: SyncDeltaReads;
  /**
   * Where a saved configuration that settles by date keeps when its runs
   * wrote (`ownWrites`): what its next run never takes for an edit made in
   * the target. Without it, or without `queryTargetRows`, newest wins
   * compares the two dates alone.
   */
  ownWrites?: SyncOwnWritesStore;
  /**
   * The user the run writes as, once the target said (`keepRunUser`): what
   * tells, under newest wins, a value the run's own writes set off in the
   * target from an edit made there while it goes (`LateEdits`). Without it,
   * the later date wins, whoever made the change.
   */
  runUser?: () => Promise<string | undefined>;
  /**
   * What a configuration that copies files reads and writes beside its
   * records, and where it keeps which file it copied where: see `SyncFiles`.
   * Without it, such a configuration is refused before anything is read.
   */
  files?: SyncFileDeps;
  /**
   * Where the run keeps what it creates in the target, as it writes it: the
   * records it inserted, or upserted where the target held none, and the
   * files it created. What a removal of the run takes back, and nothing else:
   * a record it updated was the target's before. The records it wrote over
   * are named in it by the writer's keeper (`syncOverwrites`), which kept
   * their values first, and the result counts them: a removal gives them
   * back. Without it, nothing is kept and the run cannot be taken back.
   */
  creations?: SyncCreationRecorder;
  /**
   * Tells what keeps the values the run writes over (`syncOverwrites`) that
   * records the platform made for the run are its own, before it updates them:
   * its removal deletes them, and gives them nothing back. Absent where
   * nothing is kept.
   */
  madeForTheRun?: (objectApiName: string, ids: readonly string[]) => void;
  /**
   * Where a saved configuration keeps which record of the target each source
   * record its runs wrote became (`SyncIdMap`): read before the first object,
   * so a lookup at a record an earlier run wrote names that copy, and added to
   * as each object's write answers. A simulation reads it and adds nothing.
   * Without it, a run links what it writes within itself alone.
   */
  idMap?: SyncIdMapStore;
  /**
   * The runs kept before this one, and how a refusal names the way out of
   * one (`earlierRunOpen`): a run or a simulation of a saved configuration
   * that inserts an object an earlier run of it left part way into the same
   * org — a REST call it stopped during, a Bulk API job no line answers,
   * records no pair names — is refused before its first write, under
   * `SYNC_EARLIER_RUN_OPEN`. Without it, nothing is looked at.
   */
  earlierRuns?: EarlierRuns;
  /**
   * Keeps two runs of a saved configuration that creates records apart
   * (`syncRunLock`): held from before a run reads what earlier runs copied to
   * its end, and refused, under `SYNC_ALREADY_RUNNING`, while another run
   * holds it. A simulation, which writes nothing, takes none, and says the
   * run that holds it (`runningNow`). Without it, nothing keeps them apart.
   */
  runLock?: SyncRunLock;
  /**
   * The record types of both orgs, read once a run before its first object
   * (`readSyncRecordTypes`): what a record's `RecordTypeId` is mapped with,
   * from the source's type to the target's of the same object and API name.
   * Without it, `RecordTypeId` goes as it was read, which only two orgs that
   * share their ids take.
   */
  recordTypes?: () => Promise<SyncRecordTypes>;
  /**
   * Both orgs' currencies (`readRunCurrencies`), read once a run before the
   * first object whose records carry one: a row in a currency the target
   * does not hold active is written in its corporate currency, its amounts
   * converted at the source's rates, in a simulation as in a run
   * (`prepareSyncRows`). Without it, or when either org holds one currency,
   * the row goes as read, and the target refuses its currency.
   */
  currencies?: () => Promise<RunCurrencies | undefined>;
  /**
   * Both orgs' standard price books (`readStandardPricebooks`), read once a
   * run before the first object whose records name a price book: the
   * source's is matched to the target's, which no copy can create, and the
   * prices are written as the platform takes them (`settleSyncPrices`).
   * Without it, a price of the standard book goes with the source's id of it,
   * and the target refuses it.
   */
  standardPricebooks?: () => Promise<StandardPricebooks | undefined>;
  /**
   * For {@link SyncOrchestrator.simulate}: the target's active validation
   * rules on the objects named, as Forge's pre-flight reads them
   * (`readActiveValidationRules`). A simulation cannot evaluate a rule, so it
   * lists each beside the object it predicts for — but, for an object it only
   * inserts, a rule marked `onChangeOnly`, which no insert meets. Without it,
   * none is listed.
   */
  readValidationRules?: (
    objectApiNames: readonly string[],
  ) => Promise<
    ReadonlyArray<
      SyncValidationRule & { objectApiName: string; onChangeOnly?: true; reads?: string[] }
    >
  >;
  /**
   * Injected cross-cutting adapters (telemetry, storage, fs).
   * Provided by the composition root (`services.ts`). Optional to preserve
   * backward compatibility with tests that pass a narrow deps shape.
   */
  services?: CoreServices;
  /**
   * The run's mode, the salt its pseudonyms are keyed by and the source's
   * classification: what a run that anonymizes reads (`syncAnonymization`).
   * Absent, a run anonymizes only a configuration that asks it, with a salt
   * of its own.
   */
  anonymization?: SyncAnonymizationDeps;
}

/** What {@link SyncOrchestrator.syncObject} answers for an object a cancel stopped before its write. */
const NOT_WRITTEN: unique symbol = Symbol('not written');

/**
 * What one run of a delta configuration reads its objects from: the
 * watermarks the store holds — `null` when none can be kept — and what the
 * run anonymizes with (`anonymizedWithOf`), which they are read against.
 */
interface DeltaRun {
  stored: SyncDeltaLoad | null;
  anonymizedWith?: string;
  /** The Organization Ids of its two orgs, recorded with each watermark (`replacedOrgs`). */
  orgs?: OrganizationIds;
  /** By object, whether the target holds no record of it: asked once, before the run writes it. */
  emptied: Map<string, Promise<boolean>>;
  /** By object, the fields the run writes, and those of them that came since it was read whole. */
  fields: Map<string, Promise<FieldsNow>>;
}

/** The fields a delta run writes of an object, when both orgs describe it. */
interface FieldsNow {
  sent?: string[];
  since?: SyncFieldsSince;
}

/**
 * What the objects of one run, or of one simulation, share as it goes: what
 * it wrote and refused, by source id, and both orgs' record types, read the
 * first time an object's records carry one.
 */
interface RunContext {
  links: SyncRunLinks;
  /** What the run gives the records it wrote once they are in: see `SyncWriteRun.own`. */
  own?: OwnRecords;
  /** What the run leaves out of its objects, in a simulation, whose objects are read apart. */
  leftOut?: RowsLeftToThePlatform;
  /**
   * The source records earlier runs of the configuration linked to a record
   * the target held, which no run created, by the first fifteen characters
   * of their id: of those an insert leaves as they are, the ones it says
   * linked rather than copied, and which of them to a copy an earlier run
   * created (`EarlierCopies`).
   */
  earlierLinked?: EarlierCopies;
  recordTypes: () => Promise<SyncRecordTypes | undefined>;
  /** Both orgs' currencies, read the first time an object's records carry one. */
  currencies: () => Promise<RunCurrencies | undefined>;
  /** The currency change of each row sent in another currency, by its source id. */
  currencyChangesById: Map<string, CurrencyChange>;
  /** What neutralizes the run's emails and phone numbers; absent when it keeps them. */
  contactPoints?: ContactPointNeutralizer;
  /** What anonymizes the personal data of the rows before they are written; absent when it copies them as read. */
  anonymizer?: SyncRunAnonymizer;
  /** Both orgs' standard price books, read the first time an object's records name a price book. */
  standardPricebooks?: () => Promise<StandardPricebooks | undefined>;
  /**
   * Per object, the objects written after it that a cycle of lookups ties to
   * it (`laterInCycles`): what its rows' lookups at them wait for.
   */
  later?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Per object, the target's record types as a describe read again once the
   * mute's lease assigned a permission set gives them: see
   * `SyncWriteRun.recordTypesUnderTheLease`.
   */
  recordTypesUnderTheLease?: ReadonlyMap<string, readonly RecordTypeAvailability[]>;
  /**
   * The records the run created without a record type, by object, kept as
   * each write answers: what it reads back once its writes are through. A
   * simulation keeps none: it creates nothing.
   */
  createdWithoutRecordType?: Map<string, CreatedWithoutRecordType>;
  /**
   * What the gate read of each object it read (`heldBackOfRun`), kept for
   * the object's own read: see {@link GateReads}. Absent on a delta
   * configuration, whose run reads every object again.
   */
  gateReads?: GateReads;
  /** Of a simulation whose run would carry the source's deletions: what it gathers for them. */
  deletions?: DeletionsSimulated;
  /**
   * What reads the target for the key of an object matched on fields, the
   * run's and its simulation's alike (`SyncWriteRun.matchKeys`). Absent
   * without a statement over the target: such an object is then refused.
   */
  matchKeys?: SyncWriteRun['matchKeys'];
  /** Of a run that creates emails and tasks: which of these the platform writes itself. */
  emailTasks?: SyncEmailTasks;
  /** Of a run that writes relations of emails: those it ties that an earlier run copied. */
  lateTies?: SyncLateTies;
  /** Writes the tasks named by emails about to be written, which name their copies. */
  writeTasksFirst?: (ids: readonly string[]) => Promise<void>;
  /**
   * Of a simulation, the target's records those it would update by a key
   * stand for: what the lookups at them are compared as (`createOnlyKept`).
   */
  stoodFor?: RecordsStoodFor;
  /** Of a simulation, what the target holds of the prices the run would create. */
  pricesHeld?: PricesHeld;
  /** Of a simulation, the addresses of the emails and the people the run would create. */
  emailsAsSent?: EmailsAsSent;
  /**
   * What a call of a write that can create adds to the run's file and to the
   * configuration's pairs as it answers, each record by its source id
   * (`SyncWriteRun.answered`): those of the calls answered before a kill are
   * kept, and the next run of the configuration leaves their records as they
   * are. Absent for a run that keeps neither, and for a simulation.
   */
  noteLinksOfCall?: (
    objectConfig: SyncObjectConfig,
    outcomes: readonly OperationOutcome[],
    sourceIds: ReadonlyArray<string | undefined>,
  ) => void;
  /**
   * Owe the lookups a write left unset on records it wrote — its second pass
   * refused (`WriteAnswer.lookupsOwed`), or a cancel stopped it
   * (`WriteCancelledError.lookupsToSet`) —, before their pairs are noted: kept
   * with them, for the next run to set (`owedLookups`). Absent for a run that
   * keeps no pairs, and for a simulation.
   */
  oweLookups?: (
    operation: SyncObjectConfig['operation'],
    pending: readonly PendingLookup[],
  ) => void;
  /** Told the source records of each write, on a run that settles by date (`ownWrites`). */
  ownWrites?: Pick<OwnWritesOfRun, 'read' | 'wrote'>;
  /**
   * Keep the contacts of person accounts tied to the target's with the
   * configuration's pairs, each with its account. Absent for a run that keeps
   * no pairs, and for a simulation.
   */
  keepPersons?: (objectApiName: string, pairs: readonly SyncLinkPair[]) => void;
  /**
   * The run's own object of accounts, when it writes them: what the contact
   * of a person account gives its account is told beside it (`personContacts`).
   */
  account?: SyncObjectConfig;
  /**
   * What the run settled of the records it wrote that the target held with
   * other values, by object, a write a cancel stopped included. Absent for a
   * simulation, which counts what it would settle.
   */
  conflictsSettled?: Map<string, SyncConflictsSettled>;
}

/**
 * The records the gate read of each object, by API name, which the object's
 * own read takes instead of reading them again: once, then dropped. On a
 * catalog of 20 000 prices in two currencies, the gate read the price books
 * and every price, with every field, and the run then read them again.
 *
 * Kept on a full configuration alone. A delta run reads the source's clock
 * before it reads an object, and records it as the object's watermark: a
 * record the source changed between the gate's read and that clock would be
 * written as the gate read it, and never read again.
 */
type GateReads = Map<string, Record<string, unknown>[]>;

/**
 * Of an object's write, the records that wait for a lookup the cycle's pass
 * sets, which the run keeps the pairs of once that pass has run: their
 * outcomes, and the source id of each.
 */
interface WrittenHeld {
  outcomes: OperationOutcome[];
  sourceIds: Array<string | undefined>;
}

/** An active validation rule of the target as the simulation reads it. */
type ReadRule = SyncValidationRule & { onChangeOnly?: true; reads?: string[] };

/**
 * The rules a simulation lists beside an object, by what the run does with
 * it, and the names of those it leaves out: a run that only inserts meets no
 * rule whose formula holds only on a change of a record (`onChangeOnly`); one
 * that updates or upserts meets them all; one that deletes, none.
 *
 * A rule whose formula reads an email or a phone field the run makes
 * unreachable (`unreachable`, by the target's names) names it
 * (`readsUnreachable`): run into a client sandbox, a simulation said 0
 * refusals, and a rule of `\.[A-Z]{2,4}$` refused the contact's address under
 * `.invalid`, which the run then wrote without its email.
 */
function rulesFor(
  operation: SyncObjectConfig['operation'],
  read: readonly ReadRule[],
  unreachable: ReadonlyArray<{ readonly name: string; readonly kind: 'email' | 'phone' }> = [],
): { rules: SyncValidationRule[]; onChange: string[] } {
  if (operation === 'delete') return { rules: [], onChange: [] };
  const rules: SyncValidationRule[] = [];
  const onChange: string[] = [];
  for (const { onChangeOnly, reads, ...rule } of read) {
    if (onChangeOnly && operation === 'insert') {
      onChange.push(rule.name);
      continue;
    }
    const named = contactPointsReadBy(reads, unreachable).map(({ field }) => field);
    rules.push(named.length > 0 ? { ...rule, readsUnreachable: named } : rule);
  }
  return { rules, onChange };
}

/** What a simulation says of the rules it leaves out of an insert's caveat. */
export function changeOnlyRulesNote(names: readonly string[]): string {
  return (
    `${names.length} active validation rule(s) of the target left out of what may refuse ` +
    'these inserts: their formula holds only on a change of a record (ISCHANGED, ' +
    `PRIORVALUE, NOT(ISNEW())), which an insert never is — ${names.join(', ')}`
  );
}

/** The master record type, the same in every org, which no mapping holds. */
const MASTER_RECORD_TYPE = /^012000000000000(AAA)?$/;

/** Whether a record carries a record type of its own, which the write maps. */
function carriesARecordType(record: Record<string, unknown>): boolean {
  const value = record['RecordTypeId'];
  return typeof value === 'string' && value.length >= 15 && !MASTER_RECORD_TYPE.test(value);
}

/** Both orgs' currencies, read the first time they are asked for; and whether they were yet. */
type CurrenciesOnce = (() => Promise<RunCurrencies | undefined>) & { asked: () => boolean };

/** Whether a row was read with a currency of its own, in an org with several. */
function carriesACurrency(record: Record<string, unknown> | undefined): boolean {
  const value = record?.[CURRENCY_FIELD];
  return typeof value === 'string' && value !== '';
}

/** The fields of an object whose value the run makes itself on every row (`SyncWriteRun.ownFields`). */
function fieldsTheRunMakes(
  objectConfig: Pick<SyncObjectConfig, 'objectApiName' | 'addOnFields'>,
  anonymizer: SyncRunAnonymizer | undefined,
): ReadonlySet<string> {
  return new Set([
    ...(anonymizer?.fieldsOf(objectConfig.objectApiName) ?? []),
    ...objectConfig.addOnFields
      .filter((addOn) => addOn.overwriteExisting)
      .map((addOn) => addOn.fieldApiName),
  ]);
}

/**
 * What the write of one object is handed beside its records: the run's
 * links, the rows as the source read them, both orgs' record types when a
 * record carries one, both orgs' currencies when a row was read with one, and
 * the objects written after it that a cycle of lookups ties to it.
 */
async function writeRunOf(
  run: RunContext,
  records: readonly Record<string, unknown>[],
  sources: Record<string, unknown>[],
  objectApiName: string,
): Promise<SyncWriteRun> {
  const recordTypes = records.some(carriesARecordType) ? await run.recordTypes() : undefined;
  const currencies =
    sources.some(carriesACurrency) || records.some(carriesACurrency)
      ? await run.currencies()
      : undefined;
  const later = run.later?.get(objectApiName);
  const underTheLease = run.recordTypesUnderTheLease?.get(objectApiName);
  return {
    links: run.links,
    ...(run.own ? { own: run.own } : {}),
    sources,
    ...(recordTypes ? { recordTypes } : {}),
    ...(currencies ? { currencies, currencyChangesById: run.currencyChangesById } : {}),
    ...(run.contactPoints ? { contactPoints: run.contactPoints } : {}),
    ...(later && later.size > 0 ? { later } : {}),
    ...(underTheLease ? { recordTypesUnderTheLease: underTheLease } : {}),
    ...(run.createdWithoutRecordType
      ? { createdWithoutRecordType: run.createdWithoutRecordType }
      : {}),
    ...(run.matchKeys ? { matchKeys: run.matchKeys } : {}),
  };
}

/**
 * Per object of a cycle of lookups, the objects of the cycle the run writes
 * after it (`SyncWriteOrder.cycles`, each in the order written): what its
 * rows' lookups at them wait for. An object in no cycle, or written last in
 * its own, is not there.
 */
export function laterInCycles(
  order: Pick<SyncWriteOrder, 'cycles'> | undefined,
): Map<string, ReadonlySet<string>> {
  const later = new Map<string, ReadonlySet<string>>();
  for (const cycle of order?.cycles ?? []) {
    cycle.forEach((name, at) => {
      if (at < cycle.length - 1) later.set(name, new Set(cycle.slice(at + 1)));
    });
  }
  return later;
}

/**
 * An object's result with what setting the lookups its records waited for
 * came to: those set, said apart, and those left without, beside the lookups
 * it wrote them without already.
 *
 * @param after - The objects written after it whose records the lookups name.
 */
function withLookupsSet(
  result: SyncObjectResult,
  outcome: Pick<LookupsSet, 'set' | 'leftOut'>,
  after: readonly string[],
): SyncObjectResult {
  return {
    ...result,
    ...(outcome.set ? { lookupsSetAfter: { ...outcome.set, after: [...after] } } : {}),
    ...(outcome.leftOut.length > 0
      ? { lookupsLeftOut: [...(result.lookupsLeftOut ?? []), ...outcome.leftOut] }
      : {}),
  };
}

/**
 * One object's source read as it happened: asked from `changedSince` on a
 * delta read, the rows it returned, and whether a bound cut it short. Filled
 * in by {@link SyncOrchestrator.prepare}.
 */
interface ObjectRead {
  readonly changedSince?: string;
  rows: number;
  cut: boolean;
  /** On a read cut short: whether a higher bound would read more. */
  raisable?: boolean;
  /**
   * Of the records the object's write wrote, those its second pass — the
   * lookups at rows of the same write — left without some of them: the
   * watermark stays short of them, so the next run reads them again.
   */
  lookupsUnset?: number;
}

/** Why an object of a run was not read whole, as the deletions kept for it say it. */
type NotReadWhole = Extract<NotCarriedBecause, 'cut' | 'cutAtMost' | 'leftOut'>;

/** What a deletion pass carried to the target. */
interface CarriedDeletions {
  deleted: number;
  deleteFailed: number;
  error?: string;
  notes: string[];
  /** Whether the pass read every deleted row it asked for, and kept none back. */
  complete: boolean;
  /** Of `deleted`, those the removal of the run cannot bring back. */
  notComingBack: number;
  /** See `SyncDeltaOutcome.relationsNotComingBack`. */
  relationsNotComingBack?: number;
  /** What the target deleted along with them: see `GoneAlong`. */
  goneAlong?: GoneAlongSaid['delta'];
}

/** What a run is to delete of an object, before it does. */
interface DeletionsPlanned {
  /** The records of the target the source's deletions name. */
  named: readonly string[];
  /** Those to delete: the others stay, for what `error` says. */
  ids: readonly string[];
  error?: string;
  notes: string[];
  /** Whether every deleted row was read, and none kept back. */
  complete: boolean;
}

/** The source's deletions of an object, waiting for the run's last write. */
interface WaitingDeletions {
  objectConfig: SyncObjectConfig;
  plan: ObjectReadPlan;
  /** The point they are looked for from. */
  changedSince: string;
  /** The rows the object's read returned. */
  changed: number;
}

/** The configuration a delete of records of `objectApiName` is written with. */
function deleteConfigOf(objectApiName: string, of?: SyncObjectConfig): SyncObjectConfig {
  return {
    objectApiName,
    excludedFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...of,
    operation: 'delete',
    fieldMappings: [],
    transformRules: [],
    addOnFields: [],
  };
}

/** What became of the deletions planned of an object, from what the target answered. */
function deletionsOf(
  objectApiName: string,
  { error, notes, complete }: DeletionsPlanned,
  {
    outcomes,
    notes: said,
    unanswered,
    failure,
    notComingBack,
    relationsNotComingBack,
  }: DeletionsAnswered,
  along: (deleted: number) => GoneAlongSaid,
): CarriedDeletions {
  const written = buildObjectResult(objectApiName, 'delete', outcomes);
  // Before what is said gone for good, some of which went along.
  const { notes: alongSaid, delta: goneAlong } = along(written.success);
  const failed =
    failure === undefined
      ? undefined
      : `The deletion of what the source deleted of ${objectApiName} failed, some of it maybe ` +
        `done: ${failure}. The next run looks for what is left.`;
  const why = failed ?? error;
  return {
    deleted: written.success,
    deleteFailed: written.failed,
    ...(why !== undefined ? { error: why } : {}),
    notes: [
      ...(failed !== undefined ? [failed] : []),
      ...written.errors,
      ...alongSaid,
      ...said,
      ...notes,
    ],
    complete: complete && !unanswered,
    notComingBack,
    ...(relationsNotComingBack !== undefined ? { relationsNotComingBack } : {}),
    goneAlong,
  };
}

/** One object's records as the run's write would be handed them. */
interface PreparedObject {
  /** Rows the source read returned. */
  read: number;
  /** The records for the write, conflicts settled, in the order read. */
  records: Record<string, unknown>[];
  /** The source id of each of `records`, in the same order: what a record's files are found by. */
  sourceIds: Array<string | undefined>;
  /**
   * Each of `records` as the source read it, in the same order: what the
   * write reads a record's kind of account and its source id from.
   */
  sources: Record<string, unknown>[];
  /** On a bidirectional run: the records both orgs hold with different values. */
  conflicts: ConflictRecord[];
  /** The records before the strategy settled those conflicts. */
  unsettled: Record<string, unknown>[];
  /** The field the conflicts were matched on. */
  matchField: string;
  /** With conflicts: the fields the target lets a write carry, `null` when it could not say. */
  writable?: ReadonlySet<string> | null;
  /**
   * Rows read that an earlier run of the configuration copied or linked to a
   * record the target held, left out as they are.
   */
  alreadyCopied: number;
  /** Of `alreadyCopied`, those an earlier run linked rather than copied. */
  alreadyLinked: number;
  /** Of `alreadyLinked`, those linked to a copy an earlier run created, by that run. */
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
  /** The encrypted fields the source's user reads masked, taken out of every record read. */
  encryptedLeftOut?: string[];
  /** Why the org would not say whether it does, when it would not. */
  encryptedUnread?: string;
  /** Of an object matched on fields, by source id, the texts a record takes if the run creates it. */
  textsIfCreated?: SyncWriteRun['textsIfCreated'];
}

/**
 * An object's result naming the encrypted fields its records went without,
 * read masked from the source: see `SyncObjectResult.encryptedLeftOut`.
 */
function withEncryptedLeftOut<T extends { encryptedLeftOut?: string[]; encryptedUnread?: string }>(
  result: T,
  { encryptedLeftOut = [], encryptedUnread }: EncryptedLeftOut,
): T {
  if (encryptedLeftOut.length === 0) return result;
  return {
    ...result,
    encryptedLeftOut: [...encryptedLeftOut],
    ...(encryptedUnread !== undefined ? { encryptedUnread } : {}),
  };
}

type EncryptedLeftOut = Pick<PreparedObject, 'encryptedLeftOut' | 'encryptedUnread'>;

/**
 * Per object an insert of a saved configuration writes, the source records an
 * earlier run of it copied whose copy is still in the target, by the first
 * fifteen characters of their id: left as they are.
 */
type AlreadyCopied = ReadonlyMap<string, ReadonlySet<string>>;

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKeyOf(id: string): string {
  return id.slice(0, 15);
}

/**
 * An object's result with the records an earlier run copied, which it left as
 * they are, counted as skipped and said apart.
 */
/** What linking the roles the platform wrote came to: see `rolesWrittenWithTheirOpportunity`. */
interface RolesOfTheirOpportunity {
  records: number;
  given: number;
  refusal?: string;
  /** Why the roles were not looked up, and went as read. */
  unread?: string;
  /** The roles whose opportunity holds several of their contact made with it, sent as read. */
  alike?: number;
}

/**
 * `result`, with the contact roles linked to those the platform wrote with
 * the run's opportunities counted among its skipped records and said; or,
 * where they could not be looked up, why an opportunity may hold the role of
 * its contact twice.
 */
function withRolesOfTheirOpportunity(
  result: SyncObjectResult,
  said: RolesOfTheirOpportunity | undefined,
): SyncObjectResult {
  if (!said) return result;
  if (said.unread !== undefined) {
    return {
      ...result,
      errors: [...result.errors, RUN_NOTES.rolesNotLookedUp(said.unread)],
    };
  }
  const { records, given, refusal, alike } = said;
  const madeAlike: SyncObjectResult =
    alike !== undefined
      ? { ...result, errors: [...result.errors, rolesMadeAlikeWords(alike)] }
      : result;
  if (records === 0) return madeAlike;
  return {
    ...madeAlike,
    skipped: madeAlike.skipped + records,
    writtenByThePlatform: { records, given, ...(refusal !== undefined ? { refusal } : {}) },
  };
}

/**
 * Of the contact roles a simulated insert or upsert would write, those a run
 * links to the one the platform writes itself as it takes an opportunity the
 * run creates, for the contact it goes in with (`rolesThePlatformWrites`):
 * found from what the simulation read and noted of the opportunities
 * (`SyncRunLinks.contactSentWith`), as a run finds them in the target
 * (`rolesWrittenWithTheirOpportunity`), and taken out of the records it
 * counts, each standing for that record. Simulated as read, a dry run on a
 * scratch org said a role would be inserted that the run linked.
 */
function rolesSimulatedWithTheirOpportunity(
  objectConfig: SyncObjectConfig,
  prepared: PreparedObject,
  links: SyncRunLinks,
): { prepared: PreparedObject; linked: number } {
  if (
    objectConfig.objectApiName !== OPPORTUNITY_CONTACT_ROLE ||
    !createsRecords(objectConfig.operation) ||
    !links.sentWithAContact ||
    prepared.records.length === 0
  ) {
    return { prepared, linked: 0 };
  }
  const inTheTarget = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? links.targetOf(value) : undefined;
  const rows = prepared.records.map((record, at) => ({
    OpportunityId: inTheTarget(record['OpportunityId']),
    [CONTACT_FIELD]: inTheTarget(record[CONTACT_FIELD]),
    IsPrimary: prepared.sources[at]?.['IsPrimary'] ?? record['IsPrimary'],
  }));
  const chosen = new Set(
    rolesThePlatformWrites(rows, (opportunity) => links.contactSentWith(opportunity)),
  );
  if (chosen.size === 0) return { prepared, linked: 0 };
  for (const at of chosen) {
    links.roleLinkedFor(String(rows[at].OpportunityId));
    const sourceId = prepared.sourceIds[at];
    // Nothing is written: the role stands for the platform's.
    if (sourceId !== undefined) links.noteWritten(sourceId, sourceId);
  }
  const sent = (_: unknown, at: number): boolean => !chosen.has(at);
  return {
    prepared: {
      ...prepared,
      records: prepared.records.filter(sent),
      sourceIds: prepared.sourceIds.filter(sent),
      sources: prepared.sources.filter(sent),
      unsettled:
        prepared.unsettled.length === prepared.records.length
          ? prepared.unsettled.filter(sent)
          : prepared.unsettled,
    },
    linked: chosen.size,
  };
}

/** `AccountId, OwnerId`, or `ContactId (1), OwnerId (3)` where not every one of `total` lacks each. */
function fieldsCounted(records: ReadonlyMap<string, number>, total: number): string {
  const fields = [...records].sort(([a], [b]) => (a < b ? -1 : 1));
  const alike = fields.every(([, count]) => count === total);
  return fields.map(([field, count]) => (alike ? field : `${field} (${count})`)).join(', ');
}

/**
 * What a simulation makes of the records a run sends without the lookups at
 * records the target does not hold (`lookupsNotHeld`): written without them,
 * or, for a record it creates, refused when one of them is a field the target
 * requires and gives no value of its own (`REQUIRED_FIELD_MISSING`) — a price
 * whose product and book name nothing the target holds. An update leaves out a
 * lookup without emptying it. Said each once, with how many records.
 *
 * @returns The places of the records refused, and the notes.
 */
export function sentAgainWithoutLookups(
  lacking: ReadonlyMap<number, readonly string[]>,
  simulated: readonly SimulatedRecord[],
  target: TargetWriteFields | null,
): { refused: number[]; notes: string[] } {
  const required = (name: string): boolean => {
    const field = target?.fields?.find((f) => f.name === name);
    return field?.nillable === false && field.defaultedOnCreate !== true;
  };
  const refused: number[] = [];
  /** How many records lack each field: they do not all lack the same. */
  const lacked = new Map<string, number>();
  const without = new Map<string, number>();
  const count = (counts: Map<string, number>, field: string): void => {
    counts.set(field, (counts.get(field) ?? 0) + 1);
  };
  let written = 0;
  for (const [k, fields] of lacking) {
    const lost = simulated[k] === 'insert' ? fields.filter(required) : [];
    if (lost.length > 0) {
      refused.push(k);
      for (const field of lost) count(lacked, field);
      continue;
    }
    written++;
    for (const field of fields) count(without, field);
  }
  const notes: string[] = [];
  if (written > 0) {
    notes.push(
      `${written} record(s) would be written without ${fieldsCounted(without, written)}: a ` +
        'lookup held an id from the source org that the target does not have, and the run ' +
        'writes the record without it.',
    );
  }
  if (refused.length > 0) {
    notes.push(
      `${refused.length} record(s) would be refused: a lookup held an id from the source org ` +
        'that the target does not have, and sent without it, the record lacks ' +
        `${fieldsCounted(lacked, refused.length)}, which the target requires ` +
        '(REQUIRED_FIELD_MISSING).',
    );
  }
  return { refused, notes };
}

/** What came of giving person accounts what their contacts hold: see `SyncOrchestrator.givePersonAccounts`. */
type PersonAccountsGave = Pick<
  SyncPersonContacts,
  'given' | 'notReached' | 'refusal' | 'without'
> & {
  /** The accounts still to give it: refused, or not reached before the run was stopped. */
  owed: PersonAccountGiven[];
};

/** What earlier runs of a configuration wrote, as a run begins with it: see `SyncOrchestrator.earlierLinks`. */
interface EarlierLinks {
  /** Of what they linked, and of what the run links, what is a copy an earlier run created. */
  copies: EarlierCopies;
  links?: ReadonlyMap<string, string>;
  /** Of them, the source records linked to a record the target held: see `RunContext.earlierLinked`. */
  linked?: ReadonlySet<string>;
  /** The lookups records they created are owed, by object: see `owedLookups`. */
  owed?: ReadonlyMap<string, readonly SyncOwedLookup[]>;
  unread?: string;
  /** Of the contacts those lookups name, those the target holds with their person accounts. */
  persons?: readonly SyncLinkPair[];
}

/** The links of a run begun with what earlier runs of its configuration wrote. */
function linksBegunWith(earlier: EarlierLinks): SyncRunLinks {
  const links = new SyncRunLinks(earlier.links);
  for (const [id, contact] of earlier.persons ?? []) links.noteMatched(id, contact);
  return links;
}

/** The records the lookups owed name, by their source id. */
function parentsOwed(owed: ReadonlyMap<string, readonly SyncOwedLookup[]>): string[] {
  return [...owed.values()].flatMap((lookups) => lookups.map(({ parent }) => parent));
}

/** What a simulation says of the contact roles it found a run would link: see `rolesSimulatedWithTheirOpportunity`. */
export function rolesLinkedNote(linked: number): string {
  return (
    `${linked} record(s) would be linked to the contact role the platform writes with their ` +
    'opportunity, for its contact, not written.'
  );
}

/**
 * What an object's result says of the rows an earlier run left as they are:
 * those it copied, and apart from them those it linked to a record the
 * target held, which no run copied. Told "already copied", the reader of a
 * second run took a record the first had linked for one it created.
 */
function alreadyFieldsOf(
  prepared: Pick<PreparedObject, 'alreadyCopied' | 'alreadyLinked' | 'alreadyLinkedToCopies'>,
): Pick<SyncObjectResult, 'alreadyCopied' | 'alreadyLinked' | 'alreadyLinkedToCopies'> {
  const linked = prepared.alreadyLinked;
  const toCopies = prepared.alreadyLinkedToCopies ?? [];
  const copied = prepared.alreadyCopied - linked;
  return {
    ...(copied > 0 ? { alreadyCopied: copied } : {}),
    ...(linked > 0 ? { alreadyLinked: linked } : {}),
    ...(toCopies.length > 0 ? { alreadyLinkedToCopies: [...toCopies] } : {}),
  };
}

/**
 * An object's result, with which of the records it linked to one of the
 * target are linked to a copy an earlier run created.
 */
async function withCopiesLinked(
  result: SyncObjectResult,
  linkedTo: ReadonlyMap<string, ReadonlyMap<string, string>>,
  earlier: EarlierCopies,
): Promise<SyncObjectResult> {
  const linked = result.linkedToExisting;
  if (!linked) return result;
  const targets = [...(linkedTo.get(result.objectApiName)?.values() ?? [])];
  const copies = await earlier.of(targets, linked.records);
  return copies.length > 0 ? { ...result, linkedToExisting: { ...linked, copies } } : result;
}

function withAlreadyCopied(
  result: SyncObjectResult,
  prepared: Pick<PreparedObject, 'alreadyCopied' | 'alreadyLinked' | 'alreadyLinkedToCopies'>,
): SyncObjectResult {
  if (prepared.alreadyCopied === 0) return result;
  return {
    ...result,
    skipped: result.skipped + prepared.alreadyCopied,
    ...alreadyFieldsOf(prepared),
  };
}

/**
 * Why a run is refused when what earlier runs of its saved configuration
 * copied cannot be read and an object of it inserts: it would copy those
 * records a second time.
 */
export function earlierUnreadRefusal(unread: string, inserts: readonly SyncObjectConfig[]): string {
  return (
    `What earlier runs of this configuration copied could not be read (${unread}), and ` +
    `${inserts.map((o) => o.objectApiName).join(', ')} ${inserts.length === 1 ? 'is' : 'are'} ` +
    'inserted: the records they copied would be copied a second time. Nothing was written.'
  );
}

/** Why a run is refused when the target could not be asked for what earlier runs copied. */
export function earlierNotFoundRefusal(err: unknown): string {
  return (
    `What earlier runs of this configuration copied could not be looked up in the target ` +
    `(${err instanceof Error ? err.message : String(err)}), so nothing was written.`
  );
}

/** The code a run is refused with when what earlier runs copied cannot be read. */
export const SYNC_EARLIER_UNREAD = 'SYNC_EARLIER_UNREAD';

export { SYNC_EARLIER_RUN_OPEN };

/**
 * The code a run is refused with when its files do not fit in the target's
 * file storage: a clone's, for the same refusal.
 */
export const FILE_STORAGE_EXCEEDED = 'FILE_STORAGE_EXCEEDED';

/**
 * Why a run that anonymizes its records and copies their files, the files
 * not accepted as they are, is refused: with the three places the
 * acceptance is given, and the other way through.
 */
const SYNC_FILES_AS_IS_REFUSAL =
  'This run anonymizes its records, and a file cannot be anonymized: its content and its name ' +
  'would be copied as the source holds them. Accept that the files are copied as they are -- ' +
  'the box under the files option of the Sync page, files.acceptedAsIs in the ' +
  'configuration, or --files-as-is beside --files on the command line --, or turn the files ' +
  'off. Nothing was read or written.';

/**
 * The objects whose records may be person accounts', which take storage of
 * their own size, in lower case: an SFDMU query's `from account` keeps its
 * case, and the org reads it as `Account`.
 */
const PERSON_ACCOUNT_OBJECTS: ReadonlySet<string> = new Set(['account', 'contact']);

/**
 * What a run's gate is handed: what it writes, and the requests the run
 * sends once its writes are through to read back the record types the target
 * gave the records it created without one — the `readBack` part of its API
 * requests (`RunRequestParts.readBack`): one an object it creates records of
 * whose target has a type besides Master. At most: counted before a row is
 * read, an object none of whose rows goes without a type is read back by
 * none. Absent when there is none to read.
 */
type GateInput = SyncCountedWrite & { readBack?: number };

/**
 * What a run's gate counts apart from the rows it writes: what the objects
 * left out hold back (`heldBackOf`), and the rows it matches to a record of
 * the target rather than writes (`HeldBackInput.matched`), by object.
 */
interface CountedApart {
  heldBack: ReadonlyMap<string, SyncHeldBackObject>;
  matched: ReadonlyMap<string, number>;
}

/** Whether an object's write creates records: an insert, or an upsert that may. */
function createsRecords(operation: SyncObjectConfig['operation']): boolean {
  return operation === 'insert' || operation === 'upsert';
}

/**
 * The rows of an object a run may write again to set the lookups it left out
 * of their first write (`SyncCountedObject.lookupPasses`), at most every row
 * it creates, as `prepareSyncRows` leaves them out: a lookup at a row of the
 * same write, which its write carries where a lookup names its own object;
 * and one at a record of an object its cycle writes after it, counted
 * whether or not the target requires it, which then goes with the row.
 * Undefined for a write that creates none, or carries no such lookup.
 *
 * @param lookups - The lookups the object's write carries (`lookupsOf`).
 * @param later - The objects of its cycle the run writes after it (`laterInCycles`).
 */
function lookupPassesOf(
  objectConfig: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
  rows: number,
  lookups: readonly WriteLookup[] = [],
  later: ReadonlySet<string> = new Set(),
): SyncCountedObject['lookupPasses'] {
  if (rows <= 0 || !createsRecords(objectConfig.operation)) return undefined;
  const self = objectConfig.objectApiName.toLowerCase();
  const after = new Set([...later].map((name) => name.toLowerCase()));
  const named = lookups.flatMap(({ referenceTo }) => referenceTo.map((name) => name.toLowerCase()));
  const within = named.includes(self);
  const cycle = named.some((name) => after.has(name));
  if (!within && !cycle) return undefined;
  return { ...(within ? { within: rows } : {}), ...(cycle ? { cycle: rows } : {}) };
}

/** Of an object matched on fields, what its gate prices the reads of its key by. */
function matchKeyCounted(
  objectConfig: SyncObjectConfig,
  rows: number,
  lookups?: readonly WriteLookup[],
): Pick<SyncCountedObject, 'matchKeyed' | 'keyParentReads'> {
  const key = syncMatchKeyOf(objectConfig);
  if (!key) return {};
  const reads = objectConfig.operation === 'upsert' ? parentReadsOf(rows, key, lookups) : 0;
  return { matchKeyed: true, ...(reads > 0 ? { keyParentReads: reads } : {}) };
}

/** The records of an object the source counted under its filter. */
interface CountedRows {
  rows: number;
  personAccounts?: number;
  /** On a delta read: how the object is read, for a count of some of its records. */
  read?: SourceRead;
}

/**
 * What the run writes, as its gate measures it: each object's records as
 * counted, less those an earlier run copied, which an insert leaves as they
 * are, and less those it holds back for a record of an object left out.
 *
 * @param readBack - The objects whose records created without a record type
 *   the run reads back once written (`GateInput.readBack`).
 * @param heldBack - The rows of each object the run holds back for a record
 *   of an object the target takes none of (`heldBackOf`): counted apart.
 * @param matched - The rows of each object the run matches to a record the
 *   target holds and never writes (`HeldBackInput.matched`): the standard
 *   price book, and the prices left out for the source's own. Neither
 *   written nor refused, they are counted in no object.
 * @param past - What the run reads from its gate on, beside its writes:
 *   what the keeper of what it writes over names each object's records by
 *   (`keys`), the objects whose record types it reads again once the
 *   mute's lease assigned a permission set (`typed`), the lookups each
 *   write carries (`lookups`) with the objects of its cycle written after
 *   it (`later`), which tell the rows it updates to set them once they are
 *   in ({@link lookupPassesOf}), whether it asks the target of those
 *   lookups before it writes them (`asks`), whether
 *   it reads back the dates of what it wrote (`dates`, `ownWrites`), how it
 *   reads what its records keep of the fields the target takes only as they
 *   are created (`createOnly`), and the
 *   relations it takes the platform's for, where the rows told them
 *   (`relationsLinked`); the contacts of person accounts it ties to those of
 *   their accounts, and the accounts it gives their fields (`persons`);
 *   what copying its files sends (`files`, `plannedFileRequests`); the
 *   copies of earlier runs, whose emails it may tie (`earlier`); and the rows
 *   it reads and does not send (`notSent`), counted in no object.
 */
function countedWriteOf(
  objects: readonly SyncObjectConfig[],
  counted: ReadonlyMap<string, CountedRows>,
  copied: AlreadyCopied,
  refused: ReadonlyMap<string, TargetRefusal> = new Map(),
  readBack: ReadonlySet<string> = new Set(),
  heldBack: ReadonlyMap<string, SyncHeldBackObject> = new Map(),
  matched: ReadonlyMap<string, number> = new Map(),
  linked: ReadonlySet<string> = new Set(),
  rolesLinked?: number,
  past: {
    keys?: ReadonlyMap<string, OverwriteKeyShape>;
    createOnly?: ReadonlyMap<string, 'each' | 'refused'>;
    typed?: ReadonlySet<string>;
    lookups?: ReadonlyMap<string, readonly WriteLookup[]>;
    later?: ReadonlyMap<string, ReadonlySet<string>>;
    asks?: boolean;
    dates?: boolean;
    relationsLinked?: number;
    pricesLinked?: number;
    persons?: PersonContactsCounted;
    files?: number;
    earlier?: ReadonlyMap<string, string>;
    carriesDeletions?: boolean;
    notSent?: RowsNotSent;
  } = {},
): GateInput {
  const notSent: RowsLeftOut[] = [];
  let personContactsLinked = 0;
  let alreadyCopied = 0;
  let alreadyLinked = 0;
  const measured = objects.map((objectConfig): SyncCountedObject => {
    const name = objectConfig.objectApiName;
    const count = counted.get(name) ?? { rows: 0 };
    const held = refused.has(name) ? 0 : (heldBack.get(name)?.rows ?? 0);
    // The rows it reads and leaves to the platform, said apart.
    const ofTheRead = refused.has(name)
      ? []
      : lessHeldBack(past.notSent?.left.get(name) ?? [], held);
    notSent.push(...ofTheRead);
    const read = Math.max(0, count.rows - rowsIn(ofTheRead));
    const kept = copied.get(name) ?? new Set<string>();
    const left = kept.size;
    // Of them, those an earlier run linked rather than copied, said apart.
    const asLeft = Math.min(left, read);
    const linkedLeft = Math.min([...kept].filter((key) => linked.has(key)).length, asLeft);
    alreadyLinked += linkedLeft;
    alreadyCopied += asLeft - linkedLeft;
    const apart = held + (matched.get(name) ?? 0);
    const key = past.keys?.get(name);
    const toWrite = Math.max(0, read - left - apart);
    // The contacts the platform writes with their person account, which the
    // run ties to them and does not send.
    const persons =
      isContact(objectConfig) && !refused.has(name)
        ? Math.min(past.persons?.linked ?? 0, toWrite)
        : 0;
    personContactsLinked += persons;
    const rows = toWrite - persons;
    const passes = lookupPassesOf(
      objectConfig,
      rows,
      past.lookups?.get(name),
      past.later?.get(name),
    );
    return {
      objectApiName: name,
      operation: objectConfig.operation,
      rows,
      ...(count.personAccounts !== undefined && persons === 0
        ? { personAccounts: count.personAccounts }
        : {}),
      batchSize: objectConfig.batchSize,
      ...(key ? { overwriteKey: key } : {}),
      ...(passes ? { lookupPasses: passes } : {}),
      ...matchKeyCounted(objectConfig, rows, past.lookups?.get(name)),
      ...(past.asks ? lookupsToCount(past.lookups?.get(name)) : {}),
      ...(past.createOnly?.has(name) ? { createOnlyRead: past.createOnly.get(name) } : {}),
      ...(leavesOutTheirAddress(objectConfig) ? { addressLeftOut: true as const } : {}),
      ...(askedAndNotSent(ofTheRead) > 0 ? { askedAndNotSent: askedAndNotSent(ofTheRead) } : {}),
    };
  });
  // An object the target will take no record of is counted apart: its rows
  // are not written, and the gate asks whether to leave it out.
  const unwritable = measured.flatMap((object) => {
    const refusal = refused.get(object.objectApiName);
    return refusal
      ? [{ ...object, why: refusal.why, ...(refusal.key ? { key: refusal.key } : {}) }]
      : [];
  });
  // The roles the run links to the platform's, told from the rows it
  // writes: out of what it writes, and said apart.
  const roleRows = measured.find((object) => object.objectApiName === OPPORTUNITY_CONTACT_ROLE);
  const takenOut = roleRows && rolesLinked !== undefined ? Math.min(rolesLinked, roleRows.rows) : 0;
  if (roleRows && takenOut > 0) roleRows.rows -= takenOut;
  // And the relations it takes the platform's for, in the same way.
  const { relationsLinked } = past;
  const relationRows = measured.find(mayMeetDirectRelations);
  const relationsOut = Math.min(relationsLinked ?? 0, relationRows?.rows ?? 0);
  if (relationRows && relationsOut > 0) relationRows.rows -= relationsOut;
  // And the prices it links to the target's own.
  const priceRows = measured.find((object) => object.objectApiName === PRICEBOOK_ENTRY_OBJECT);
  const pricesOut = Math.min(past.pricesLinked ?? 0, priceRows?.rows ?? 0);
  if (priceRows && pricesOut > 0) priceRows.rows -= pricesOut;
  const written = measured.filter((object) => !refused.has(object.objectApiName));
  const writes = written.filter((object) => object.rows > 0);
  const reads =
    writes.filter(
      (object) => createsRecords(object.operation) && readBack.has(object.objectApiName),
    ).length + (past.dates === true ? writes.filter(writesOverHeld).length : 0);
  const held = [...heldBack.values()].filter(({ objectApiName }) => !refused.has(objectApiName));
  // Up to how many, where the rows could not tell them.
  const roles = rolesLinked === undefined ? rolesThePlatformMayWrite(objects, written) : 0;
  const relations =
    relationsLinked === undefined ? relationsThePlatformMayMake(objects, written) : 0;
  const tasks = tasksThePlatformMayWrite(written);
  // The emails an earlier run wrote, whose tasks this one may still write.
  const emailsCopied = copied.get(EMAIL_MESSAGE)?.size ?? 0;
  const tiedLate = emailsTiedLateAtMost(emailsOfEarlierRuns(past.earlier), written);
  const personsUpdated =
    personContactsLinked > 0 ? Math.min(past.persons?.updated ?? 0, personContactsLinked) : 0;
  // Read again under a lease that assigns, one describe each, whatever rows
  // they hold: every object the run creates records of with a record type.
  const describedAgain = written.filter((object) => past.typed?.has(object.objectApiName)).length;
  return {
    objects: written,
    alreadyCopied,
    ...(alreadyLinked > 0 ? { alreadyLinked } : {}),
    ...(unwritable.length > 0 ? { unwritable } : {}),
    ...(held.length > 0 ? { heldBack: held } : {}),
    ...(reads > 0 ? { readBack: reads } : {}),
    ...(roles > 0 ? { rolesByThePlatform: roles } : {}),
    ...(takenOut > 0 ? { rolesLinked: takenOut } : {}),
    ...(relations > 0 ? { relationsByThePlatform: relations } : {}),
    ...(relationsOut > 0 ? { relationsLinked: relationsOut } : {}),
    ...(tasks > 0 ? { tasksByThePlatform: tasks } : {}),
    ...(emailsCopied > 0 ? { emailsCopied } : {}),
    ...(tiedLate > 0 ? { emailsTiedLate: tiedLate } : {}),
    ...(pricesOut > 0 ? { pricesLinked: pricesOut } : {}),
    ...(personContactsLinked > 0 ? { personContactsLinked } : {}),
    ...(notSent.length > 0 ? { leftToThePlatform: leftToThePlatformSaid(notSent) } : {}),
    ...(past.notSent?.mayBeUntied !== undefined
      ? { relationsMayBeUntied: past.notSent.mayBeUntied }
      : {}),
    ...(personsUpdated > 0
      ? {
          personAccountsUpdated: {
            rows: personsUpdated,
            batchSize: objects.find(isContact)?.batchSize ?? SF_LIMITS.REST_API_BATCH_SIZE,
          },
        }
      : {}),
    ...(describedAgain > 0 ? { describedAgain } : {}),
    ...(past.files !== undefined && past.files > 0 ? { fileRequests: past.files } : {}),
    ...(past.carriesDeletions ? { carriesDeletions: true as const } : {}),
  };
}

/** The object whose insert with a `ContactId` makes the platform write a contact role. */
const OPPORTUNITY = 'Opportunity';

/**
 * Of the contact roles a run's gate counts, those the platform may write
 * itself as it takes the opportunities the run creates, at most: one an
 * opportunity, of the contact it goes in with, where the run writes the
 * opportunity's `ContactId`. The run links each it finds to the platform's
 * and sends it not (`rolesWrittenWithTheirOpportunity`); which roles they
 * are is known once the rows are read, which a count is not. Counted from
 * the source alone, a gate on a scratch org said a role to write the run
 * then linked.
 */
function rolesThePlatformMayWrite(
  objects: readonly SyncObjectConfig[],
  written: readonly SyncCountedObject[],
): number {
  const creating = (name: string): SyncCountedObject | undefined =>
    written.find((object) => object.objectApiName === name && createsRecords(object.operation));
  const opportunities = creating(OPPORTUNITY);
  const roles = creating(OPPORTUNITY_CONTACT_ROLE);
  if (!opportunities || !roles) return 0;
  const opportunity = objects.find((object) => object.objectApiName === OPPORTUNITY);
  if (opportunity?.excludedFields.includes(CONTACT_FIELD)) return 0;
  return Math.min(opportunities.rows, roles.rows);
}

/**
 * The result of an object the run left out before its first write, as the
 * user confirmed: the target would take none of its records.
 */
function leftOutResult(
  objectConfig: SyncObjectConfig,
  refusal: TargetRefusal,
  rows: number,
): SyncObjectResult {
  return {
    objectApiName: objectConfig.objectApiName,
    operation: objectConfig.operation,
    processed: 0,
    success: 0,
    failed: 0,
    skipped: rows,
    conflictCount: 0,
    leftOutWhole: true,
    errors: [RUN_NOTES.leftOutAsConfirmed(refusal.message)],
  };
}

/**
 * Each record of `sources` noted refused, when the object's write set out to
 * create it: a lookup at one of them holds its row back (`PARENT_REFUSED`).
 * An object the target takes none of goes through here, in a simulation as in
 * the run that leaves it out.
 */
function noteSourcesRefused(
  links: SyncRunLinks,
  objectConfig: SyncObjectConfig,
  sources: ReadonlyArray<Record<string, unknown> | undefined>,
): void {
  if (!createsRecords(objectConfig.operation)) return;
  for (const source of sources) {
    const id = source?.['Id'];
    if (typeof id === 'string' && id !== '') links.noteRefused(id, objectConfig.objectApiName);
  }
}

/**
 * Each price left out for the source's own in the currency written
 * (`SettledSyncRows.standsFor`), once the write of that one has answered:
 * linked to its copy, or refused with it when the run set out to create it
 * and did not — held back with its product, or refused by the target. Linked
 * to nothing, a price whose stand was held back was neither, and a line naming
 * it went with the source's id of it, which the target refused, where the
 * gate had counted it held back; the dry run counted it written. A line
 * naming it is priced in the currency of the one it stands for.
 *
 * @returns The prices refused with the one they are left out for: held back
 *   with it, which the object's result counts (`pricesHeldWithTheirs`).
 */
function linkWhatStoodIn(
  links: SyncRunLinks,
  objectConfig: SyncObjectConfig,
  standsFor: ReadonlyMap<string, string>,
): string[] {
  const heldWith: string[] = [];
  for (const [left, stand] of standsFor) {
    const copy = links.targetOf(stand);
    links.noteCurrency(left, links.currencyOf(stand));
    if (copy !== undefined) links.noteMatched(left, copy);
    else if (createsRecords(objectConfig.operation) && links.refusedObjectOf(stand) !== undefined) {
      links.noteRefused(left, objectConfig.objectApiName);
      heldWith.push(left);
    }
  }
  return heldWith;
}

/**
 * An object's result with the prices its write never sent for the one they
 * stand for, which it did not write either (`linkWhatStoodIn`): counted
 * failed, said apart from its refusals, and no longer said replaced.
 */
function withPricesHeldWithTheirs(
  result: SyncObjectResult,
  settled: Pick<SettledSyncRows, 'prices' | 'standardMatched' | 'leftIn'>,
  heldWith: readonly string[],
): SyncObjectResult {
  const prices = pricesHeldWithTheirs(settled, heldWith);
  const said = withPricesSettled(result, { ...settled, prices });
  if (heldWith.length === 0) return said;
  return {
    ...said,
    processed: said.processed + heldWith.length,
    failed: said.failed + heldWith.length,
    errors: [...said.errors, pricesHeldWithTheirsNote(result.objectApiName, heldWith.length)],
  };
}

/**
 * Why a run of `config` is refused before it reads anything, or undefined: a
 * transform rule of it that names no field would change every field of every
 * record. Each start of a run refuses it first (the bridge, the command line);
 * the engine does too, whoever calls it.
 */
function fieldlessRefusalOf(config: SyncConfig): string | undefined {
  const fieldless = fieldlessTransformRules(config.objects);
  return fieldless.length > 0
    ? `${fieldlessTransformRefusal(fieldless)} Nothing was read or written.`
    : undefined;
}

/**
 * Why a run of `config` is refused before it reads anything, or undefined: a
 * Regex replace rule of it, the object's or a field mapping's, has a pattern
 * that is no regular expression (`unreadablePatternRules`). Run, it threw
 * JavaScript's own `SyntaxError` at the first record, which stopped the run at
 * that object and named neither the rule nor the object. The bridge refuses
 * it as it parses the configuration; the engine does too, whoever calls it.
 */
function unreadablePatternRefusalOf(config: SyncConfig): string | undefined {
  const unreadable = unreadablePatternRules(config.objects);
  return unreadable.length > 0
    ? `${unreadablePatternRefusal(unreadable)} Nothing was read or written.`
    : undefined;
}

/**
 * Central orchestrator that coordinates all sync sub-services.
 * Manages the full sync lifecycle for each object: data querying, field
 * mapping, conflict resolution and data sync.
 *
 * A sync moves data and nothing else — it never runs code in an org. Configs
 * carrying a `preScript`/`postScript` are refused at the bridge boundary
 * (`syncConfigPayloadSchema`) rather than silently ignored here.
 *
 * A run writes. {@link simulate} reads and compares the same way and writes
 * nothing; it is asked apart, never by a flag of the configuration — a config
 * carrying `dryRun: true` is refused at that same boundary, so a saved or
 * scheduled run can never believe it only reports.
 *
 * A configuration in `full` mode reads each object whole, as its filter
 * allows, every time. One in `delta` mode reads each object from the
 * watermark its last good run recorded, and carries the source's deletions
 * when asked to: see `SyncDelta`.
 */
export class SyncOrchestrator {
  private readonly deps: SyncOrchestratorDeps;
  /** The related records this run reads in place of the objects that ask for them alone. */
  private readonly related: RelatedRecords | undefined;
  /** What tells which of their deleted records were related; absent without the source's recycle bin. */
  private readonly relatedDeletions: RelatedDeletions | undefined;

  constructor(deps: SyncOrchestratorDeps, related?: RelatedRecords) {
    this.deps = related ? { ...deps, ...narrowedReads(related, deps) } : deps;
    this.related = related;
    const { deltaReads } = deps;
    this.relatedDeletions =
      related && deltaReads
        ? new RelatedDeletions(related, (...asked) => deltaReads.deletedRows(...asked))
        : undefined;
  }

  /**
   * Execute a full sync based on the provided configuration.
   *
   * Coordinates all services in sequence for each object, the parents its
   * lookups name first (`syncWriteOrder`). Before the first write, the
   * records an insert of a saved configuration's earlier runs copied are found
   * and left as they are, and the records the run writes are counted and held
   * to its write gate (`writeGate`): refused there, nothing is written.
   * Activates grappe mode when the source records counted before the run reach
   * the configured threshold. One run at a time of a saved configuration that
   * creates records: another still going refuses this one (`runLock`).
   */
  async execute(config: SyncConfig): Promise<SyncExecutionResult> {
    const startTime = Date.now();
    const taken = this.deps.runLock?.(config);
    if (taken !== undefined && 'refusal' in taken) {
      const refused = buildResult(config.id, `sync-${startTime}`, [], startTime, 'failure');
      throw new SyncRunRefused(
        taken.refusal,
        { ...refused, error: taken.refusal },
        SYNC_ALREADY_RUNNING,
      );
    }
    try {
      const related = await this.relatedOf(config);
      if (!related) return await this.executeAlone(config);
      // Over the related records, under the lock this one holds.
      const deps = { ...this.deps, runLock: () => undefined };
      return await new SyncOrchestrator(deps, related).execute(config);
    } finally {
      taken?.release();
    }
  }

  /** The run itself, once no other run of its configuration goes on. */
  private async executeAlone(config: SyncConfig): Promise<SyncExecutionResult> {
    const startTime = Date.now();
    const operationId = `sync-${Date.now()}`;
    const objectResults: SyncObjectResult[] = [];
    const fieldless = fieldlessRefusalOf(config);
    if (fieldless !== undefined) {
      throw new SyncRunRefused(
        fieldless,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: fieldless },
        TRANSFORM_RULE_NO_FIELD,
      );
    }
    const unreadable = unreadablePatternRefusalOf(config);
    if (unreadable !== undefined) {
      throw new SyncRunRefused(
        unreadable,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: unreadable },
        TRANSFORM_RULE_BAD_PATTERN,
      );
    }

    const {
      ordered: sortedObjects,
      order,
      refused: unwritable,
      typed,
      lookups,
      keys,
      createOnly,
    } = await this.writeOrderOf(config.objects);
    // Of each object a cycle of lookups ties to others, those written after it.
    const later = laterInCycles(order);
    // The objects whose records created without a record type the run reads
    // back once its writes are through: none when it has no way to read.
    const readsBack = this.deps.queryTargetRows ? typed : new Set<string>();
    // The personal data of every row anonymized before it is written, in the
    // mode everything or as the configuration asks: see `syncAnonymization`.
    // Made before the first read is planned: a delta object's watermark
    // recorded under another anonymization has it read whole.
    const earlierKeys = this.earlierKeysOf(config);
    const anonymizer = await this.anonymizerOf(config, sortedObjects, earlierKeys);
    const deltaLoad = await this.deltaLoadOf(config, anonymizer);
    // An org replaced since the last run is noted for the runs after this one
    // too, and what the configuration wrote in the target replaced forgotten,
    // before the first read that looks at it. A store that cannot be written
    // leaves this run as it is: it says so of the watermark it cannot record.
    if (deltaLoad?.orgs) {
      try {
        this.deps.deltaStore?.meetOrgs?.(config.id, config, deltaLoad.orgs);
      } catch {
        // Nothing noted: the next run compares the orgs again.
      }
    }
    // What becomes of the watermarks when the source does not give it all the
    // names its texts are read for: see `namesAwaited`.
    const awaited =
      anonymizer && this.deps.deltaStore && deltaLoad?.stored
        ? new NamesAwaited(config, anonymizer, this.deps.deltaStore, deltaLoad.stored)
        : undefined;
    /** The run refused before its first write, with nothing written. */
    const refuse = (message: string, code: string): SyncRunRefused =>
      new SyncRunRefused(
        message,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: message },
        code,
      );
    // An object whose classified fields it cannot tell from the others.
    const unread = anonymizer && syncClassificationRefusal(config, anonymizer);
    if (unread !== undefined) throw refuse(unread, CLASSIFICATION_UNREAD);

    // The files of every object, found and measured before the first write: a
    // run whose files would not fit in the target is refused with nothing
    // written, rather than stopped once its records are there without them.
    // Refused under the code of each reason, as a clone's files are: failed,
    // a command line said the run stopped on an error, with no code and
    // nothing on stdout.
    let filePlan: SyncFilePlan | undefined;
    try {
      filePlan = await this.planFiles(config, sortedObjects, deltaLoad);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof SyncFilesRefusedError) throw refuse(message, err.code);
      throw new SyncRunFailure(
        message,
        buildResult(config.id, operationId, [], startTime, 'failure'),
        err,
      );
    }
    if (filePlan?.storage.shortfall) {
      const message = fileStorageShortfallRefusal(filePlan.storage.shortfall);
      throw new SyncRunRefused(
        message,
        {
          ...buildResult(config.id, operationId, [], startTime, 'failure'),
          files: filePlan.storage,
        },
        FILE_STORAGE_EXCEEDED,
      );
    }

    // What the run wrote and refused, by source id, as it goes: the lookups
    // of each object read it, begun with what earlier runs of a saved
    // configuration wrote. Both orgs' record types are read once, before the
    // first object whose records carry one is written.
    let earlier = await this.earlierLinks(config);
    // An insert that cannot tell what earlier runs copied would copy it a
    // second time: every re-run of a configuration inserted every record again.
    const inserts = sortedObjects.filter((o) => o.operation === 'insert');
    if (earlier.unread !== undefined && inserts.length > 0) {
      throw refuse(earlierUnreadRefusal(earlier.unread, inserts), SYNC_EARLIER_UNREAD);
    }
    // Nor one an earlier run of it left part way: see `earlierRunOpen`.
    const open = await earlierRunOpenOf(this.deps.earlierRuns, config, inserts, earlier.links);
    if (open.unread !== undefined) {
      throw refuse(earlierUnreadRefusal(open.unread, inserts), SYNC_EARLIER_UNREAD);
    }
    if (open.refusal !== undefined) throw refuse(open.refusal, SYNC_EARLIER_RUN_OPEN);
    // Nor an upsert on a field an earlier run anonymized: see `earlierKeys`.
    let lost: string | undefined;
    try {
      lost = await this.keysLost(config, sortedObjects, deltaLoad, earlierKeys);
    } catch (err: unknown) {
      if (!this.deps.signal?.aborted) {
        const message = err instanceof Error ? err.message : String(err);
        throw new SyncRunFailure(
          message,
          { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: message },
          err,
        );
      }
    }
    // Stopped meanwhile, whether the read broke on it or not: a stopped run.
    if (this.deps.signal?.aborted) {
      return stoppedResult(config.id, operationId, [], startTime, sortedObjects);
    }
    if (lost !== undefined) throw refuse(lost, SYNC_KEY_ANONYMIZED);
    // What it leaves as read whatever it holds, said before the first write.
    const { describeTargetFields, onKeysToLeave } = this.deps;
    if (anonymizer && describeTargetFields && onKeysToLeave) {
      onKeysToLeave(
        await anonymizer.keysToLeave(sortedObjects, describeTargetFields, (name) =>
          this.sourceFieldNames(name),
        ),
      );
    }
    // The records of the objects it matches and never writes, which the
    // lookups of those it writes name: found before anything is counted.
    let matched: MatchedParents;
    try {
      matched = await this.matchedParentsOf(config, sortedObjects, lookups);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new SyncRunFailure(
        message,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: message },
        err,
      );
    }
    earlier.links = linksWithMatched(earlier.links, matched);
    // The records an earlier run copied whose copy is still in the target,
    // left as they are; then what the run writes, counted, held to its gate.
    let copied: AlreadyCopied;
    try {
      copied = await this.alreadyCopiedOf(config, sortedObjects, earlier.links);
    } catch (err: unknown) {
      const message = earlierNotFoundRefusal(err);
      throw new SyncRunFailure(
        message,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: message },
        err,
      );
    }
    // With what they wrote without the contact of a person account, owed too.
    const personsLeft = await this.personLookupsOwed(config, sortedObjects, earlier, deltaLoad);
    earlier = personsLeft.earlier;
    const counts = await this.countRun(
      config,
      sortedObjects,
      deltaLoad,
      this.deps.writeGate !== undefined,
    );
    /** The run stopped with nothing written, what it would write not counted. */
    const uncounted = (unread: string, cause?: unknown): SyncRunUncounted => {
      // A count Salesforce gave up on is refused again as it is: said with
      // what gets it through.
      const message = uncountedWords(unread);
      return new SyncRunUncounted(
        message,
        { ...buildResult(config.id, operationId, [], startTime, 'failure'), error: message },
        unread,
        cause,
      );
    };
    if (this.deps.writeGate && 'unread' in counts) throw uncounted(counts.unread);
    /** The objects the target takes none of, left out as the user confirmed, with their rows. */
    const leftOutOfRun = new Map<string, number>();
    // When it wrote, for the next run to settle by date: see `ownWrites`.
    const ownWrites = OwnWritesOfRun.of(config, this.deps.ownWrites, this.deps.queryTargetRows);
    // Read once for the gate and the run alike: a standard price book the
    // gate matched is the one the run matches, and the prices it settles are
    // settled by the currencies the run writes them in.
    const standardPricebooks = this.standardPricebooksOnce();
    const currencies = this.currenciesOnce();
    // What the gate reads of an object, which the run then takes: see `GateReads`.
    const gateReads: GateReads | undefined = deltaLoad === undefined ? new Map() : undefined;
    if (this.deps.writeGate && 'counted' in counts) {
      // What the objects left out would hold back, counted apart from what
      // the run writes: read as the run reads it, and a read that fails stops
      // the run here, as it would stop it at that object.
      let apart: CountedApart;
      try {
        apart = await this.heldBackOfRun(
          config,
          sortedObjects,
          unwritable,
          lookups,
          deltaLoad,
          earlier.links,
          copied,
          standardPricebooks,
          currencies,
          gateReads,
        );
      } catch (err: unknown) {
        throw uncounted(err instanceof Error ? err.message : String(err), err);
      }
      const measured = await this.withOwedLookups(
        countedWriteOf(
          sortedObjects,
          counts.counted,
          copied,
          unwritable,
          readsBack,
          apart.heldBack,
          apart.matched,
          earlier.linked,
          await this.rolesLinkedAtTheGate(
            config,
            sortedObjects,
            unwritable,
            apart.heldBack,
            copied,
            earlier.links,
            gateReads,
          ),
          {
            keys,
            createOnly,
            ...(this.deps.describeTargetFieldsAgain ? { typed } : {}),
            lookups,
            later,
            asks: this.deps.queryTargetRows !== undefined,
            dates: ownWrites !== undefined,
            relationsLinked: await this.relationsLinkedAtTheGate(
              config,
              sortedObjects,
              (name) => unwritable.has(name) || apart.heldBack.has(name),
              copied,
              earlier.links,
              gateReads,
            ),
            pricesLinked: await this.pricesLinkedAtTheGate(
              config,
              sortedObjects,
              (name) => unwritable.has(name) || apart.heldBack.has(name),
              copied,
              earlier.links,
              gateReads,
              standardPricebooks,
              currencies,
            ),
            persons: await this.personContactsCounted(
              sortedObjects,
              counts.counted,
              copied,
              deltaLoad,
            ),
            ...(filePlan ? { files: plannedFileRequests(filePlan, earlier.links) } : {}),
            ...(earlier.links ? { earlier: earlier.links } : {}),
            carriesDeletions: this.carriesDeletions(config, sortedObjects, deltaLoad),
            notSent: await this.rowsNotSentOf(
              config,
              sortedObjects,
              counts.counted,
              unwritable,
              copied,
              earlier.links,
              gateReads,
            ),
          },
        ),
        copied,
        earlier,
        lookups,
        this.readsEveryContact(sortedObjects, deltaLoad),
        currencies,
      );
      const { writeGate } = this.deps;
      const deletions = writeGate.asks
        ? await this.deletionsForeseen(
            config,
            sortedObjects.filter((object) => !unwritable.has(object.objectApiName)),
            deltaLoad,
            linksBegunWith(earlier),
          )
        : undefined;
      const { answer } = await writeGate.hold({ ...measured, ...(deletions ? { deletions } : {}) });
      if (!answer.go) throw refuse(answer.message, answer.code);
      for (const object of measured.unwritable ?? []) {
        leftOutOfRun.set(object.objectApiName, object.rows);
      }
    }
    // The lease the gate took as it let the run write, given back once the
    // last write is through. One that assigned a permission set has the
    // record types of the objects the run creates records of read again
    // before the first write: a set may open a record type to the user the
    // run writes as, and a fresh describe says so at once.
    let lease = this.deps.leaseOfTheGate?.();
    const recordTypesUnderTheLease =
      lease && lease.assigned > 0
        ? await this.recordTypesReadAgain(
            sortedObjects
              .map((object) => object.objectApiName)
              .filter((name) => typed.has(name) && !leftOutOfRun.has(name)),
          )
        : undefined;
    /** The records the run created without a record type, by object, as each write answers. */
    const createdWithoutRecordType = new Map<string, CreatedWithoutRecordType>();
    /**
     * Once the last write is through, however the run came to its end: the
     * lease given back, then the record types the target gave the records
     * created without one read back, and said in each object's result.
     */
    const afterTheWrites = async (): Promise<void> => {
      const held = lease;
      lease = undefined;
      // A lease never throws as it is given back; should one, the writes
      // stand, and whoever took it gives it back again and says what it left.
      await held?.giveBack().catch(() => undefined);
      for (const [name, given] of await this.readBackRecordTypes(createdWithoutRecordType)) {
        for (let at = objectResults.length - 1; at >= 0; at--) {
          if (objectResults[at].objectApiName !== name) continue;
          objectResults[at] = { ...objectResults[at], recordTypeGiven: given };
          break;
        }
      }
      await keepOwnWrites();
    };
    /** When the run wrote each object, kept for the next to settle by date; said where it could not be. */
    const keepOwnWrites = async (): Promise<void> => {
      for (const [name, unread] of (await ownWrites?.keep()) ?? []) {
        amendErrors(name, RUN_NOTES.ownWritesUnread(unread));
      }
    };
    // Before the first write: what the run makes of one object, a contact
    // with its person account, would have another look as if it held some.
    const emptiedUnkept = await this.keepEmptied(config, sortedObjects, deltaLoad);
    const links = linksBegunWith(earlier);
    if (earlier.persons?.length) this.deps.creations?.copies?.(CONTACT, earlier.persons);
    const recordTypes = this.recordTypesOnce();
    const currencyChangesById = new Map<string, CurrencyChange>();
    // The emails and phone numbers of every row made unreachable before it is
    // written, unless the configuration keeps them: see `syncContactPoints`.
    const contactPoints = contactPointsOfRun(config, anonymizer?.salt);
    this.namesOf(anonymizer, sortedObjects);
    // What reads the target for the keys of the objects matched on fields.
    const matchKeys = this.matchKeysOfRun();

    // What each write wrote or linked, added to the configuration's pairs as
    // it answers: see `idMap`. A record the run created that it leaves
    // without a lookup of a cycle goes in with what it is owed (`owedLookups`).
    const owing = new LookupsOwedByRun();
    const idMap = owing.storeOf(this.deps.idMap);
    const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
    const personsUnread = await this.keepPersonLookups(config, personsLeft, idMap);
    let linksKept: Promise<void> = Promise.resolve();
    let linksUnkept: string | undefined;
    /** Add pairs to the configuration's, once the run's file has the lines that name them. */
    const keepPairs = (
      objectApiName: string,
      kept: readonly SyncLinkPair[],
      linked: boolean,
      named: ReturnType<typeof afterTheLines>,
    ): void => {
      if (!idMap || kept.length === 0) return;
      linksKept = linksKept.then(() =>
        named(() => idMap.record(config.id, orgs, objectApiName, kept, linked)).catch(
          (err: unknown) => {
            linksUnkept ??= err instanceof Error ? err.message : String(err);
          },
        ),
      );
    };
    /** Which copies of an earlier run others stand for now, kept after their pairs. */
    const keepReplaced = (objectApiName: string, replaced: readonly SyncCopyReplaced[]): void => {
      if (!idMap?.replaced || replaced.length === 0) return;
      const keep = idMap.replaced.bind(idMap);
      linksKept = linksKept.then(() =>
        keep(config.id, orgs, objectApiName, replaced).catch((err: unknown) => {
          linksUnkept ??= err instanceof Error ? err.message : String(err);
        }),
      );
    };
    /** The record of the target each row was linked to, by object and source id. */
    const linkedTo = new Map<string, Map<string, string>>();
    let matchedKept = false;
    const noteLinks = (
      objectConfig: SyncObjectConfig,
      outcomes: readonly OperationOutcome[],
      sourceIds: ReadonlyArray<string | undefined>,
    ): void => {
      // Kept in the run's file too, a saved configuration's or not: which
      // source record each record it wrote came from, which the verification
      // of the run reads its lookups and its fields against.
      const copies = this.deps.creations?.copies?.bind(this.deps.creations);
      if (!idMap && !copies) return;
      const pairs = linkPairs(objectConfig, outcomes, sourceIds);
      const name = objectConfig.objectApiName;
      const targets = linkedTo.get(name) ?? new Map<string, string>();
      for (const [id, target] of pairs.linked) targets.set(id, target);
      linkedTo.set(name, targets);
      // A record a key of fields found is the copy of its source record too:
      // the verification compares it with that one, not one of its own id.
      const copied = [...pairs.written, ...pairs.found];
      if (copied.length > 0) copies?.(objectConfig.objectApiName, copied);
      // So are those matched and never written, which its lookups go by: said
      // once, with the first records written.
      if (copied.length > 0 && !matchedKept) {
        matchedKept = true;
        for (const [object, found] of matched.pairs) if (found.length > 0) copies?.(object, found);
      }
      if (!idMap) return;
      // Once the run's file has the lines naming their records (`afterTheLines`).
      const named = afterTheLines(this.deps.creations);
      keepPairs(objectConfig.objectApiName, pairs.written, false, named);
      keepPairs(objectConfig.objectApiName, [...pairs.linked, ...pairs.found], true, named);
    };

    // A record of the target a delta run deletes, as the source had deleted
    // its own, no longer stands for that source record: neither for the
    // objects the run writes after it nor for a later run. Its pair stayed,
    // and a lookup at it went to a record the target no longer held, and was
    // refused.
    /** Records of the target the run deleted, as the source had deleted them. */
    let deletedCount = 0;
    const noteDeleted = (
      objectApiName: string,
      targetIds: readonly string[],
      held: readonly HeldStamp[],
    ): void => {
      if (targetIds.length === 0) return;
      // Kept in the run's file: its removal brings them back from the recycle bin.
      this.deps.creations?.deleted?.(objectApiName, targetIds, held);
      deletedCount += targetIds.length;
      links.noteDeleted(targetIds);
      const forget = idMap?.forget?.bind(idMap);
      if (!forget) return;
      linksKept = linksKept.then(() =>
        forget(config.id, orgs, targetIds).then(
          () => undefined,
          (err: unknown) => {
            linksUnkept ??= err instanceof Error ? err.message : String(err);
          },
        ),
      );
    };

    // What the run creates, kept as it writes it, for its removal to take
    // back: see `creations`.
    const recorder = this.deps.creations;
    /** Records the run created, per object in the order it first wrote each. */
    const createdByObject = new Map<string, number>();
    let filesCreated = 0;
    const noteCreated = (
      objectConfig: SyncObjectConfig,
      outcomes: readonly OperationOutcome[],
    ): void => {
      if (!recorder) return;
      const ids = createdIds(objectConfig.operation, outcomes);
      if (ids.length === 0) return;
      earlier.copies.created(ids);
      const name = objectConfig.objectApiName;
      if (recorder.noteUnanswered) recorder.noteUnanswered(name, ids);
      else recorder.note(name, ids);
      createdByObject.set(name, (createdByObject.get(name) ?? 0) + ids.length);
    };
    const noteFile = (objectApiName: 'ContentDocument' | 'Attachment', id: string): void => {
      if (!recorder) return;
      recorder.note(objectApiName, [id]);
      filesCreated++;
    };
    let unkeptSaid = false;
    let linksSaid = false;
    let earlierSaid = false;
    /**
     * An object's result, once what the run created by then is kept; with a
     * word, the first time, when some of it could not be: the run goes on,
     * and its removal cannot take what was not kept. So are the pairs its
     * writes added to the configuration's, and said alike; and the first
     * result says when what earlier runs wrote could not be read.
     */
    const kept = async (result: SyncObjectResult): Promise<SyncObjectResult> => {
      const failure = await recorder?.flush();
      await linksKept;
      const said: string[] = [];
      if (earlier.unread !== undefined && !earlierSaid) {
        earlierSaid = true;
        said.push(RUN_NOTES.earlierRunsUnread(earlier.unread));
      }
      if (emptiedUnkept?.objects.delete(result.objectApiName)) {
        said.push(RUN_NOTES.emptiedUnkept(emptiedUnkept.why));
      }
      if (failure !== undefined && !unkeptSaid) {
        unkeptSaid = true;
        said.push(createdUnkeptWords(failure));
      }
      if (linksUnkept !== undefined && !linksSaid) {
        linksSaid = true;
        said.push(RUN_NOTES.linksUnkept(linksUnkept));
      }
      return said.length === 0 ? result : { ...result, errors: [...result.errors, ...said] };
    };
    const conflictsSettled = new Map<string, SyncConflictsSettled>();
    const push = async (result: SyncObjectResult): Promise<void> => {
      const settled = conflictsSettled.get(result.objectApiName);
      conflictsSettled.delete(result.objectApiName);
      const without = [
        ...(result.writtenWithoutFields?.fields ?? []),
        ...(result.linkedWithout ?? []),
      ].map(({ field }) => field);
      if (without.length > 0) recorder?.notAsRead?.(result.objectApiName, { without });
      const said = await withCopiesLinked(await kept(result), linkedTo, earlier.copies);
      objectResults.push(withConflictsSettled(said, settled));
    };

    // The lookups the records of an object left out at an object written
    // after it, in a cycle (`later`), set once the cycle's last object is
    // written: an account's primary contact once the contacts are in.
    const pendingLookups = new Map<
      string,
      { objectConfig: SyncObjectConfig; pending: PendingLookup[]; held: WrittenHeld[] }
    >();
    /**
     * Keep the pairs of the records whose lookups waited for the cycle's pass:
     * once it has run, set or not — their records stay the run's and are said
     * —, and however the run ends short of it, the cycle's last object never
     * written included, the results saying the lookups left unset: a run of
     * the configuration after it leaves those records as they are, their
     * lookups unset. Kept before, a run killed meanwhile left them paired
     * without those lookups, and nothing said it.
     */
    const noteHeld = (waiting: { objectConfig: SyncObjectConfig; held: WrittenHeld[] }): void => {
      for (const { outcomes, sourceIds } of waiting.held.splice(0)) {
        noteLinks(waiting.objectConfig, outcomes, sourceIds);
      }
    };
    /**
     * {@link noteHeld}, waited for, and said on the object's result, pushed
     * already, the first time some of it could not be kept: noted after the
     * object's result, a pair the store refused was said by no result, and
     * the next run copied the record a second time without a word.
     */
    const keepHeld = async (
      name: string,
      waiting: { objectConfig: SyncObjectConfig; held: WrittenHeld[] },
    ): Promise<void> => {
      noteHeld(waiting);
      await linksKept;
      if (linksUnkept !== undefined && !linksSaid) {
        linksSaid = true;
        amendErrors(name, RUN_NOTES.linksUnkept(linksUnkept));
      }
    };
    const lastInCycle = new Set((order?.cycles ?? []).map((cycle) => cycle[cycle.length - 1]));
    /** An object's result, pushed already, with what setting its lookups came to. */
    const amend = (objectApiName: string, outcome: Pick<LookupsSet, 'set' | 'leftOut'>): void => {
      for (let at = objectResults.length - 1; at >= 0; at--) {
        if (objectResults[at].objectApiName !== objectApiName) continue;
        objectResults[at] = withLookupsSet(objectResults[at], outcome, [
          ...(later.get(objectApiName) ?? []),
        ]);
        return;
      }
    };
    /**
     * The watermarks of the objects of a delta configuration whose records
     * wait for lookups at an object written after them, in a cycle, or whose
     * source's deletions wait for the last write: recorded once the lookups
     * are all set and the deletions carried, never before. Recorded as the
     * object was written, a lookup the cycle's pass then failed to set stayed
     * unset for good: the next run read only what the source changed since,
     * and the record had not changed.
     */
    const marksWaiting = new Map<string, () => string | undefined>();
    /** An object's result, pushed already, with one more thing said of it. */
    const amendErrors = (objectApiName: string, said: string): void => {
      for (let at = objectResults.length - 1; at >= 0; at--) {
        if (objectResults[at].objectApiName !== objectApiName) continue;
        objectResults[at] = { ...objectResults[at], errors: [...objectResults[at].errors, said] };
        return;
      }
    };
    /** An object's result, pushed already, with what became of its watermark. */
    const amendDelta = (objectApiName: string, owed: number, recorded?: string): void => {
      for (let at = objectResults.length - 1; at >= 0; at--) {
        const result = objectResults[at];
        if (result.objectApiName !== objectApiName) continue;
        if (!result.delta) return;
        const lookupsOwed = (result.delta.lookupsOwed ?? 0) + owed;
        objectResults[at] = {
          ...result,
          delta: {
            ...result.delta,
            ...(recorded !== undefined ? { recorded } : {}),
            ...(lookupsOwed > 0 ? { lookupsOwed } : {}),
          },
        };
        return;
      }
    };
    /** Record the watermark `name` waited to, if it still does, and say it on its result. */
    const recordWaitingMark = (name: string): void => {
      const recorded = marksWaiting.get(name)?.();
      marksWaiting.delete(name);
      if (recorded !== undefined) amendDelta(name, 0, recorded);
    };
    /**
     * The source's deletions of each object read as a delta, carried once the
     * run's last write is through (`carryWaitingDeletions`). Carried as soon
     * as the object was written, an account the source had deleted went
     * before the contact moved to another account was written: the target
     * deletes an account's contacts with it, and the contact, still under the
     * account there, went too, with what only the target held of it.
     */
    const deletionsWaiting = new Map<string, WaitingDeletions>();
    /** The objects whose read stopped at its bound, or that the write gate left out. */
    const notReadWhole = new Map<string, NotReadWhole>(
      [...leftOutOfRun.keys()].map((name) => [name, 'leftOut']),
    );
    /** An object's result, pushed already, with what became of the source's deletions. */
    const amendDeletions = (
      objectApiName: string,
      waiting: WaitingDeletions,
      deletions: CarriedDeletions,
    ): void => {
      for (let at = objectResults.length - 1; at >= 0; at--) {
        const result = objectResults[at];
        if (result.objectApiName !== objectApiName) continue;
        objectResults[at] = {
          ...result,
          errors: [...result.errors, ...deletions.notes],
          delta: deltaOutcomeOf(
            waiting.plan,
            waiting.changed,
            deletions,
            undefined,
            result.delta?.lookupsOwed,
          ),
        };
        return;
      }
    };
    /**
     * Carry the deletions waiting: what each object keeps is told of those
     * whose records hang from another's first (`deletionOrder`), then all go
     * in the order that leaves the bin the most to give back
     * (`DeletionsCarried`). Answers whether a cancel cut them short: the run
     * ends there (`stopHere`).
     */
    const carryWaitingDeletions = async (): Promise<boolean> => {
      const { describeTargetFields, queryTargetRows, creations, pauseGate, signal } = this.deps;
      const { keepRelations, look } = this.deps;
      const waited = new Map(deletionsWaiting);
      const along = this.goneAlong();
      const carried = new DeletionsCarried({
        objects: [...waited.keys()].reverse(),
        ...(describeTargetFields ? { describe: describeTargetFields } : {}),
        ...(queryTargetRows ? { query: queryTargetRows } : {}),
        stamps: async (name, ids) =>
          creations?.deleted && queryTargetRows
            ? stampsBeforeDelete(queryTargetRows, name, ids)
            : [],
        write: (name, ids) =>
          this.deps.dataSync.write(
            deleteConfigOf(name, waited.get(name)?.objectConfig),
            ids.map((Id) => ({ Id })),
          ),
        ...(creations ? { creations } : {}),
        ...(pauseGate ? { whilePaused: () => pauseGate.whilePaused(signal) } : {}),
        onDeleted: (name, ids, held) => {
          noteDeleted(name, ids, held);
          for (const went of along.wentWith(ids)) {
            creations?.wentAlong?.(went.objectApiName, went.rows);
          }
        },
        ...(keepRelations ? { keepRelations } : {}),
        ...(look ? { staying: (name, ids) => look.staying(name, ids), ahead: look.ahead } : {}),
        ...(signal ? { signal } : {}),
      });
      /** What was planned of the objects whose turn came. */
      const planned = new Map<string, DeletionsPlanned>();
      const settle = (): void => {
        for (const [name, plan] of planned) {
          const waiting = waited.get(name);
          if (!waiting) continue;
          const deletions = deletionsOf(name, plan, carried.answered(name), (deleted) =>
            along.said(
              name,
              deleted,
              wentAlongWords,
              (id) => carried.answerOf(id)?.success === true,
            ),
          );
          amendDeletions(name, waiting, deletions);
          if (deletions.complete && deletions.deleteFailed === 0 && deletions.error === undefined) {
            recordWaitingMark(name);
          }
        }
      };
      try {
        for (const name of await deletionOrder([...waited.keys()], describeTargetFields)) {
          const waiting = waited.get(name);
          if (!waiting) continue;
          await pauseGate?.whilePaused(signal);
          if (signal?.aborted) {
            settle();
            return true;
          }
          const plan = await this.planDeletions(
            waiting.objectConfig,
            await this.tallyObjectDeletions(waiting.objectConfig, waiting.changedSince, links),
            await this.leftHangingUnder(name, objectResults, notReadWhole),
            {
              objects: sortedObjects,
              // Of those whose turn came, the ones it left in the target.
              kept: new Map(
                [...planned].map(([done, { named }]) => [
                  done,
                  keptKeys(named.filter((id) => !carried.goes(id))),
                ]),
              ),
              along: carried.along(),
            },
          );
          planned.set(name, plan);
          deletionsWaiting.delete(name);
          await along.under(name, plan.ids);
          await carried.take(name, plan.ids);
        }
        await carried.send();
      } catch (err: unknown) {
        // Stopped between two batches of deletes: those sent are done, the
        // rest are read again by the next run, from the same watermark.
        if (!(err instanceof WriteCancelledError)) throw err;
        settle();
        return true;
      }
      settle();
      return false;
    };
    /**
     * Set every lookup waiting, now that the records they name are written.
     * Answers whether a stop of the writer — a cancel, or a run file that
     * took no line — cut the updates short: the run ends there (`stopHere`),
     * the lookups still waiting said left out. Gone on, a run whose file had
     * refused the line of its last call ended `success` without a word.
     */
    const settleCycle = async (): Promise<boolean> => {
      await this.tiePersonContacts(
        [...pendingLookups.values()].flatMap(({ pending }) => pending.map(({ parent }) => parent)),
        links,
      );
      for (const [name, waiting] of [...pendingLookups]) {
        pendingLookups.delete(name);
        await this.deps.pauseGate?.whilePaused(this.deps.signal);
        const outcome = this.deps.signal?.aborted
          ? {
              leftOut: notReachedOf(waiting.pending),
              unset: unsetOf(waiting.pending),
              unsetLookups: waiting.pending,
              cancelled: true,
            }
          : await this.deps.dataSync.setLookups(
              waiting.objectConfig,
              waiting.pending,
              links,
              true,
              own ? { own } : undefined,
            );
        // Those it left unset, kept with the pairs of their records.
        owing.owe(waiting.objectConfig.operation, outcome.unsetLookups ?? waiting.pending);
        await keepHeld(name, waiting);
        // Written again after the run's last creation, they are no change
        // since the run to its removal.
        if ('set' in outcome && outcome.set) recorder?.touched?.(name, outcome.set.records);
        amend(name, outcome);
        // Its watermark moves once every lookup it waited for is set; short
        // of that, the next run sets them: a delta run reads the records
        // again and writes them with their lookups, and an insert's, which
        // leaves them as already copied, sets those kept owed with their
        // pairs (`owedLookups`).
        if (outcome.unset > 0) {
          marksWaiting.delete(name);
          amendDelta(name, outcome.unset);
        } else if (!deletionsWaiting.has(name)) {
          recordWaitingMark(name);
        }
        if (outcome.cancelled) {
          for (const note of ('stopNotes' in outcome ? outcome.stopNotes : undefined) ?? []) {
            amendErrors(name, note);
          }
          return true;
        }
      }
      return false;
    };
    /** Whether the payment of what earlier runs left owed has been said on the results. */
    let owedSaid = false;
    /**
     * An object's result, pushed already, with what became of the lookups
     * its records were owed, and a word when their payment could not be kept.
     */
    const amendOwed = ({
      objectApiName,
      set,
      held,
      gone,
      kept,
      fields,
      unsettled,
    }: OwedLookupsPaid): void => {
      if (set === 0 && held === 0 && (gone ?? 0) === 0 && kept.length === 0) return;
      for (let at = objectResults.length - 1; at >= 0; at--) {
        if (objectResults[at].objectApiName !== objectApiName) continue;
        objectResults[at] = {
          ...objectResults[at],
          lookupsFromEarlierRuns: {
            set,
            held,
            ...(gone !== undefined && gone > 0 ? { gone } : {}),
            kept,
            fields,
          },
        };
        if (unsettled !== undefined) {
          amendErrors(objectApiName, RUN_NOTES.owedUnsettled(unsettled));
        }
        return;
      }
    };
    /**
     * Said of the lookups still waiting when a cancel or a failure ends the
     * run, the pairs of their records kept and waited for before it ends.
     */
    const leaveUnset = async (): Promise<void> => {
      for (const [name, waiting] of [...pendingLookups]) {
        pendingLookups.delete(name);
        owing.owe(waiting.objectConfig.operation, waiting.pending);
        await keepHeld(name, waiting);
        marksWaiting.delete(name);
        amend(name, { leftOut: notReachedOf(waiting.pending) });
        amendDelta(name, unsetOf(waiting.pending));
      }
      // What earlier runs left owed is set once the writes are through: a run
      // that ends short of that keeps it owed, and says so. One stopped
      // during that payment has said what it came to already.
      for (const [name, owed] of owedSaid ? [] : (earlier.owed ?? [])) {
        amendOwed({
          objectApiName: name,
          set: 0,
          held: 0,
          kept: [
            {
              records: new Set(owed.map(({ target }) => target.slice(0, 15))).size,
              reason: 'notReached',
            },
          ],
          fields: [...new Set(owed.map(({ field }) => field))].sort(),
        });
      }
    };

    /**
     * A result of this run, with what its files took of the target's storage,
     * what it did with the emails and phone numbers it wrote, and what it
     * created, counted.
     */
    const own = this.ownRecords();
    const finish = (result: SyncExecutionResult): SyncExecutionResult => {
      const said = contactPointsOfResult(
        contactPoints,
        result.objectResults.some((object) => object.success > 0),
      );
      const withFiles = {
        ...result,
        objectResults: withWhatRunAgainDoes(
          result.objectResults,
          earlier.links !== undefined,
          recorder?.createdOfNoRow?.(),
          recorder?.unreadJobs?.(),
        ),
        ...(filePlan ? { files: filePlan.storage } : {}),
        ...(said ? { contactPoints: said } : {}),
        ...(anonymizer
          ? { anonymization: anonymizer.report(true, awaited && ((name) => awaited.next(name))) }
          : {}),
        ...(matched.outcomes.length > 0 ? { matched: matched.outcomes } : {}),
        ...own?.said(),
        ...(this.related ? { related: this.related.outcomes } : {}),
      };
      awaited?.keep(this.deps.signal?.aborted === true);
      // What it wrote over, its values kept first, is the run's to give back.
      const overwritten = recorder?.overwrittenCount?.() ?? 0;
      // So is what it deleted, brought back from the recycle bin.
      const deleted = recorder?.deleted ? deletedCount : 0;
      // And what a Bulk API job created that no row was matched to: its row is
      // counted failed, and the run's removal takes the record.
      const createdCounts = new Map(createdByObject);
      for (const [name, count] of recorder?.createdOfNoRow?.() ?? []) {
        createdCounts.set(name, (createdCounts.get(name) ?? 0) + count);
      }
      if (
        !recorder ||
        (createdCounts.size === 0 && filesCreated === 0 && overwritten === 0 && deleted === 0)
      ) {
        return withFiles;
      }
      return {
        ...withFiles,
        created: {
          runId: recorder.runId,
          objects: [...createdCounts].map(([objectApiName, count]) => ({ objectApiName, count })),
          files: filesCreated,
          ...(overwritten > 0 ? { overwritten } : {}),
          ...(deleted > 0 ? { deleted } : {}),
        },
      };
    };

    const totalRecords =
      'counted' in counts
        ? [...counts.counted.values()].reduce((sum, { rows }) => sum + rows, 0)
        : undefined;
    const grappeActive = this.isGrappeActive(totalRecords);
    if (grappeActive) {
      this.deps.onGrappeEvent?.({
        type: 'grappe:started',
        payload: { operationId, totalPartitions: sortedObjects.length, totalRecords },
      });
    }

    /** Tell the Grappe view the run is over, with what its objects came to. */
    const endGrappe = (): void => {
      if (!grappeActive) return;
      let totalProcessed = 0;
      let totalFailed = 0;
      for (const r of objectResults) {
        totalProcessed += r.processed;
        totalFailed += r.failed;
      }
      this.deps.onGrappeEvent?.({
        type: 'grappe:completed',
        payload: { operationId, totalProcessed, totalFailed },
      });
    };

    /*
     * A cancel stops the run before its next object, or before the write of
     * the object being read. Nothing but a Bulk API upload of more than ten
     * thousand records used to look at it: every other object went on being
     * read and written, and the run was reported by its objects' counts as if
     * nobody had stopped it.
     */
    const stopHere = async (
      notReached: readonly SyncObjectConfig[],
      reason?: string,
    ): Promise<SyncExecutionResult> => {
      await sayTasksWritten();
      await leaveUnset();
      await afterTheWrites();
      endGrappe();
      const unkept = await recorder?.flush();
      await linksKept;
      // Stopped by its file, not by a cancel: said so (`fileStoppedResult`).
      return finish(
        fileStoppedResult(
          stoppedResult(config.id, operationId, objectResults, startTime, notReached, reason),
          unkept,
          this.deps.signal?.aborted === true,
          notReached.map((object) => object.objectApiName),
        ),
      );
    };

    /** What the write of an object in its turn is handed of the run, or `before` it. */
    const contextOf = (before = false): RunContext => ({
      links,
      ...(own ? { own } : {}),
      earlierLinked: earlier.copies,
      recordTypes,
      currencies,
      currencyChangesById,
      standardPricebooks,
      ...(contactPoints ? { contactPoints } : {}),
      ...(anonymizer ? { anonymizer } : {}),
      later,
      ...(recordTypesUnderTheLease ? { recordTypesUnderTheLease } : {}),
      createdWithoutRecordType,
      conflictsSettled,
      ...(gateReads ? { gateReads } : {}),
      ...(matchKeys ? { matchKeys } : {}),
      ...(recorder || idMap ? { noteLinksOfCall: noteLinks } : {}),
      ...(idMap
        ? {
            oweLookups: (
              operation: SyncObjectConfig['operation'],
              pending: readonly PendingLookup[],
            ) => owing.owe(operation, pending),
          }
        : {}),
      ...(ownWrites ? { ownWrites } : {}),
      ...(idMap
        ? {
            keepPersons: (name: string, persons: readonly SyncLinkPair[]) =>
              keepPairs(name, persons, true, afterTheLines(this.deps.creations)),
          }
        : {}),
      account: accountWrittenBy(sortedObjects),
      ...(emailTasks && !before ? { emailTasks, writeTasksFirst } : {}),
      ...(lateTies ? { lateTies } : {}),
    });
    /** Told what a write did, for what the run keeps of it. */
    const whenWritten = (
      objectConfig: SyncObjectConfig,
    ):
      | ((
          outcomes: readonly OperationOutcome[],
          sourceIds: ReadonlyArray<string | undefined>,
        ) => void)
      | undefined =>
      recorder || idMap || ownWrites
        ? (outcomes, sourceIds) => {
            noteCreated(objectConfig, outcomes);
            noteLinks(objectConfig, outcomes, sourceIds);
            if (writesOverHeld(objectConfig)) {
              ownWrites?.wrote(objectConfig.objectApiName, outcomes);
            }
          }
        : undefined;
    /** Told the lookups the records of an object wait for, at one its cycle writes later. */
    const whenLookupsWait = (
      objectConfig: SyncObjectConfig,
    ): ((pending: PendingLookup[], held: WrittenHeld) => void) | undefined =>
      (later.get(objectConfig.objectApiName)?.size ?? 0) > 0
        ? (pending, held) => {
            const waiting = pendingLookups.get(objectConfig.objectApiName);
            if (waiting) {
              waiting.pending.push(...pending);
              waiting.held.push(held);
            } else {
              pendingLookups.set(objectConfig.objectApiName, {
                objectConfig,
                pending,
                held: [held],
              });
            }
          }
        : undefined;
    /** The run's emails and the tasks the platform writes for them. */
    const emailTasks = SyncEmailTasks.of(
      sortedObjects.filter(({ objectApiName }) => !leftOutOfRun.has(objectApiName)),
      earlier.links,
    );
    /** The copies of the tasks written before their emails: their files go once the object's do. */
    const tasksWrittenFirst = new Map<string, string>();
    /**
     * Write the tasks that emails about to be written name: an email names
     * its task as it is created, and never after.
     */
    const writeTasksFirst = async (ids: readonly string[]): Promise<void> => {
      if (!emailTasks) return;
      const { tasks } = emailTasks;
      const rows = await this.rowsAmong(config, tasks, ids);
      if (rows.length === 0) return;
      const leftOut = new RowsLeftToThePlatform();
      let result: SyncObjectResult;
      try {
        const synced = await this.syncObject(
          config,
          tasks,
          leftOut,
          { ...contextOf(true), gateReads: new Map([[tasks.objectApiName, rows]]) },
          undefined,
          tasksWrittenFirst,
          whenWritten(tasks),
          copied.get(tasks.objectApiName),
          whenLookupsWait(tasks),
        );
        if (synced === NOT_WRITTEN) return;
        result = synced;
      } catch (err: unknown) {
        // The email's own write finds the run stopped, and ends it.
        if (!(err instanceof WriteCancelledError)) throw err;
        result = withRowsLeftOut(resultOfStopped(tasks, err), leftOut);
      }
      emailTasks.noteFirst(
        rows.map((row) => String(row['Id'])),
        result,
      );
    };
    /** The run's emails an earlier run copied, tied by the relations this one writes. */
    const lateTies = SyncLateTies.of(
      sortedObjects.filter(({ objectApiName }) => !leftOutOfRun.has(objectApiName)),
      earlier.links,
      this.deps.queryTargetRows,
      this.deps.describeTargetFields,
    );
    let tiedLate: SyncLateTiesSettled | undefined;
    /** Put right the tasks of those the write of `objectConfig`, its relations, just tied. */
    const settleLateTies = async (objectConfig: SyncObjectConfig): Promise<void> => {
      if (!lateTies || !writesEmailRelations(objectConfig)) return;
      const tasks: SyncObjectConfig = {
        ...deleteConfigOf(TASK, emailTasks?.tasks),
        operation: 'insert',
      };
      tiedLate = await lateTies.settle({
        dataSync: this.deps.dataSync,
        ...(own ? { own } : {}),
        tasks,
        ...(this.deps.madeForTheRun ? { madeForTheRun: this.deps.madeForTheRun } : {}),
        deleted: (ids, held) => noteDeleted(TASK, ids, held),
        written: (outcomes, sourceIds) => {
          noteCreated(tasks, outcomes);
          noteLinks(tasks, outcomes, sourceIds);
          sourceIds.forEach((sourceId, at) => {
            const { id } = outcomes[at];
            if (sourceId !== undefined && id !== undefined) links.noteWritten(sourceId, id);
          });
        },
        replaced: (replaced) => keepReplaced(TASK, replaced),
      });
      emailTasks?.take(tiedLate.taken);
      copied = await this.copiedLessTheTasksGone(config, sortedObjects, earlier.links, copied, {
        ...tiedLate,
        tasks: tasks.objectApiName,
      });
    };
    /** An object's result, with what the run did of its tasks out of their turn. */
    const joined = (result: SyncObjectResult): SyncObjectResult => {
      const said = writesEmailRelations(result) ? tiedLate : undefined;
      if (said) tiedLate = undefined;
      return withLateTies(emailTasks?.joined(result) ?? result, said);
    };
    /** Say what the run did of its tasks, where it ends before their turn. */
    const sayTasksWritten = async (): Promise<void> => {
      if (emailTasks?.unsaid) await push(joined(createEmptyResult(emailTasks.tasks)));
    };

    // Each object is a partition of the Grappe view, told as it is through:
    // done whole, as the view counts a partition, at 100%. Reported with the
    // run's share so far, only the last object got there, and the view ended
    // on "Partitions 1/N"; an object left out was not reported at all.
    let partitionIndex = 0;
    // The org's time before the first watermark is taken, recorded with each.
    const readAt = await this.timeBeforeTheMarks(deltaLoad);
    const anonymizedWith = deltaLoad?.anonymizedWith;
    const rowsLeftOut = rowsLeftOutOf(
      sortedObjects.filter(({ objectApiName }) => !leftOutOfRun.has(objectApiName)),
    );
    let through = 0;
    this.deps.look?.ahead.deletes(() => {
      const left = sortedObjects.slice(through).filter(({ operation }) => operation === 'delete');
      return new Map(left.map(({ objectApiName }) => [objectApiName, Infinity]));
    });
    for (const [index, objectConfig] of sortedObjects.entries()) {
      through = index;
      // A pause holds the run here, between two objects; a cancel ends it.
      await this.deps.pauseGate?.whilePaused(this.deps.signal);
      if (this.deps.signal?.aborted) return stopHere(sortedObjects.slice(index));
      const refusal = unwritable.get(objectConfig.objectApiName);
      const leftOutRows = leftOutOfRun.get(objectConfig.objectApiName);
      if (refusal && leftOutRows !== undefined) {
        // Its records are read all the same, as the simulation reads them,
        // and each one it set out to create is noted refused: the rows of the
        // objects after whose lookup names one are held back, as the
        // simulation counted them. Left out unread, a contact went with its
        // source AccountId, which the target refused, and was written again
        // without it: written orphaned, or under the target's own account of
        // that id between two sandboxes of one production. A read that fails
        // stops the run here, as the simulation stops, before the rows it
        // could not hold back are written.
        const left = leftOutResult(objectConfig, refusal, leftOutRows);
        try {
          await this.noteLeftOutRefused(
            config,
            objectConfig,
            deltaLoad,
            {
              links,
              earlierLinked: earlier.copies,
              recordTypes,
              currencies,
              currencyChangesById,
              standardPricebooks,
              ...(gateReads ? { gateReads } : {}),
              ...(matchKeys ? { matchKeys } : {}),
            },
            copied.get(objectConfig.objectApiName),
          );
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          await push({ ...left, errors: [...left.errors, message] });
          // The pairs it kept as it left them written down before it fails.
          await leaveUnset();
          throw new SyncRunFailure(
            message,
            finish(buildResult(config.id, operationId, objectResults, startTime, 'failure')),
            err,
          );
        }
        await push(left);
        if (grappeActive) {
          partitionIndex++;
          this.deps.onGrappeEvent?.({
            type: 'grappe:partitionProgress',
            payload: {
              grappeId: `sync-partition-${partitionIndex}`,
              percentage: 100,
              processedRecords: left.processed,
            },
          });
        }
        continue;
      }
      this.deps.onObjectBegun?.({
        objectApiName: objectConfig.objectApiName,
        operation: objectConfig.operation,
        at: index + 1,
        of: sortedObjects.length,
        rows:
          'counted' in counts ? counts.counted.get(objectConfig.objectApiName)?.rows : undefined,
      });
      // The rows the object's read leaves to the platform, kept out here: its
      // result says them however it ends — written, stopped by a cancel, or
      // failed. Held inside the read, they reached the result of a write that
      // went through alone, and a cancel during the write dropped the tracked
      // change it had left out, and the note saying why.
      const leftOut = rowsLeftOut;
      // On a delta configuration: how the object is read, and the watermark
      // taken from the source before it is — the org's own time.
      const { plan, mark } = await this.readPlan(config, objectConfig, deltaLoad);
      const read: ObjectRead = {
        changedSince:
          plan?.read === 'delta' ? changedSinceLiteral(plan.since, plan.readAt) : undefined,
        rows: 0,
        cut: false,
      };
      const withPlan = (r: SyncObjectResult): SyncObjectResult =>
        plan
          ? {
              ...r,
              delta: deltaOutcomeOf(
                plan,
                read.rows,
                undefined,
                undefined,
                0,
                config.propagateDeletes === true,
              ),
            }
          : r;
      // On a configuration that copies files: the records the write took, by source id.
      const plannedFiles = filePlan?.objects.get(objectConfig.objectApiName);
      const written = plannedFiles
        ? new Map<string, string>(emailTasks?.isTasks(objectConfig) ? tasksWrittenFirst : undefined)
        : undefined;
      let synced: SyncObjectResult | typeof NOT_WRITTEN;
      try {
        synced = await this.syncObject(
          config,
          objectConfig,
          leftOut,
          contextOf(),
          plan ? read : undefined,
          written,
          whenWritten(objectConfig),
          copied.get(objectConfig.objectApiName),
          whenLookupsWait(objectConfig),
        );
        if (synced !== NOT_WRITTEN) await settleLateTies(objectConfig);
      } catch (err: unknown) {
        // What it sent before it stopped may have tied emails of earlier runs.
        await settleLateTies(objectConfig);
        // The cancel stopped the object's write: an aborted upload wrote none
        // of it, and a REST write stopped before one of its batches wrote the
        // records before. What it wrote stays in the org, so it is counted,
        // with what the write says of it; the object is not synced in full,
        // like the ones after it.
        if (err instanceof WriteCancelledError) {
          const stopped = joined(withRowsLeftOut(resultOfStopped(objectConfig, err), leftOut));
          if (stopped.processed > 0 || stopped.skipped > 0 || stopped.emailTasksLeft) {
            await push(withPlan(stopped));
          }
          return stopHere(sortedObjects.slice(index));
        }
        /*
         * The run stops here, but what the objects before this one wrote is
         * still reported. Letting the error travel bare discarded the lot: the
         * handler's catch built a result with `objectResults: []`, `duration: 0`
         * and four zeroes, so a run that wrote two objects of three and then
         * failed on the third was stored — and shown in the history panel — as
         * "failure, 0 objects, 0 ms", with no way to tell it from a run that
         * never started.
         */
        await push(
          withPlan(
            joined(
              withRowsLeftOut(
                {
                  ...createEmptyResult(objectConfig),
                  failed: 1,
                  errors: [err instanceof Error ? err.message : String(err)],
                },
                leftOut,
              ),
            ),
          ),
        );
        await sayTasksWritten();
        await leaveUnset();
        await keepOwnWrites();
        throw new SyncRunFailure(
          err instanceof Error ? err.message : String(err),
          finish(buildResult(config.id, operationId, objectResults, startTime, 'failure')),
          err,
        );
      }
      if (synced === NOT_WRITTEN) {
        // Nothing of it was written; the rows its read left out are said all the same.
        const stopped = joined(withRowsLeftOut(createEmptyResult(objectConfig), leftOut));
        if (stopped.processed > 0 || stopped.skipped > 0) await push(withPlan(stopped));
        return stopHere(sortedObjects.slice(index));
      }
      let result: SyncObjectResult = joined(synced);

      // Stopped before the accounts of the contacts it tied were given what
      // those hold: said, and left to the next run, whatever comes after it.
      const notGiven = result.personContacts?.notReached;
      if (notGiven !== undefined) {
        await push(withPlan(result));
        return stopHere(
          sortedObjects.slice(index + 1),
          [
            personAccountsNotGiven(notGiven),
            ...(plannedFiles ? [filesNotCopied(objectConfig)] : []),
          ].join(' '),
        );
      }

      // The files of the records it wrote, once they are in the target: each
      // goes to the copy of its record there.
      let filesComplete = true;
      if (plannedFiles && written && config.files) {
        await this.deps.pauseGate?.whilePaused(this.deps.signal);
        if (this.deps.signal?.aborted) {
          await push(withPlan(result));
          return stopHere(sortedObjects.slice(index + 1), filesNotCopied(objectConfig));
        }
        const files = await copyPlannedFiles({
          config,
          option: config.files,
          objectApiName: objectConfig.objectApiName,
          planned: plannedFiles,
          written,
          deps: this.deps.files as SyncFileDeps,
          signal: this.deps.signal,
          waitIfPaused: () =>
            this.deps.pauseGate?.whilePaused(this.deps.signal) ?? Promise.resolve(),
          onCreated: noteFile,
          callsOut: this.deps.creations?.callsOut,
        });
        result = { ...result, files: files.outcome, errors: [...result.errors, ...files.notes] };
        // A file not copied this time is copied by the next run only if that
        // run reads its record again: the watermark stays where it was.
        filesComplete =
          files.outcome.failed === 0 && files.outcome.pastRunCap === 0 && files.unplanned === 0;
        if (files.cancelled) {
          await push(withPlan(result));
          return stopHere(sortedObjects.slice(index + 1), filesNotCopied(objectConfig));
        }
      }

      // The source's deletions wait until every object is written: see
      // `deletionsWaiting`. From the watermark the object had, whether it was
      // read from there or whole, its scope changed: the one recorded now is
      // past them, and no later run would look for them. A first run has no
      // point to start from, and reading the whole recycle bin would delete
      // what no run copied.
      const deletedSince =
        plan && config.propagateDeletes === true ? deletionsFrom(plan) : undefined;
      if (plan && deletedSince !== undefined) {
        deletionsWaiting.set(objectConfig.objectApiName, {
          objectConfig,
          plan,
          changedSince: deletedSince,
          changed: read.rows,
        });
      }

      // The watermark moves only past an object the run finished cleanly:
      // every record written, every lookup it was to set set, every deletion
      // carried, nothing left past a read bound. Anything else reads again
      // from the same point next time.
      if (read.cut) {
        notReadWhole.set(objectConfig.objectApiName, read.raisable ? 'cut' : 'cutAtMost');
      }
      const lookupsOwed = read.lookupsUnset ?? 0;
      // Nor past texts written without names the next run may be given.
      const clean =
        result.failed === 0 &&
        filesComplete &&
        !read.cut &&
        lookupsOwed === 0 &&
        result.personContacts?.refusal === undefined &&
        awaited?.holds !== true;
      let fields: readonly string[] | undefined;
      /** The object's watermark, recorded: its value, or nothing when it could not be saved. */
      const recordMark = (
        watermark: string,
        fingerprint: string,
        onError: (said: string) => void,
      ): string | undefined => {
        // With the newest file stamp the run's lookups looked at, which the
        // next run's look past.
        const filesSeen = plannedFiles?.filesSeen;
        const recordedAt = new Date().toISOString();
        // With the texts it moves past, left out for names not given.
        const textsOwed = textsOwedAfter(
          plan?.read === 'delta' ? plan.textsOwed : undefined,
          anonymizer?.namesTextsLeftFor(objectConfig.objectApiName) ?? [],
          recordedAt,
        );
        try {
          this.deps.deltaStore?.record(config.id, {
            sourceOrgId: config.sourceOrgId,
            targetOrgId: config.targetOrgId,
            objectApiName: objectConfig.objectApiName,
            watermark,
            fingerprint,
            recordedAt,
            ...(textsOwed ? { textsOwed } : {}),
            ...(fields ? { fields: fieldsKept(fields) } : {}),
            ...(filesSeen !== undefined ? { filesSeen } : {}),
            ...(readAt !== undefined ? { readAt } : {}),
            ...(deltaLoad?.orgs?.source ? { sourceOrganizationId: deltaLoad.orgs.source } : {}),
            ...(deltaLoad?.orgs?.target ? { targetOrganizationId: deltaLoad.orgs.target } : {}),
            ...(anonymizedWith !== undefined ? { anonymizedWith } : {}),
          });
          return watermark;
        } catch (err: unknown) {
          onError(RUN_NOTES.watermarkUnsaved(err instanceof Error ? err.message : String(err)));
          return undefined;
        }
      };
      let recorded: string | undefined;
      if (plan && mark !== null && clean) {
        // The fields its next runs name what comes after: those of its last
        // whole read, as long as values that came since are left or untold.
        const now = deltaLoad ? await this.fieldsNowOf(objectConfig, plan, deltaLoad) : {};
        fields = plan.read === 'delta' && (now.since || !now.sent) ? plan.fields : now.sent;
        // Its records wait for lookups at an object written after it, in a
        // cycle, or for the source's deletions: the watermark waits with them
        // (`settleCycle`, `carryWaitingDeletions`).
        const { fingerprint } = plan;
        const name = objectConfig.objectApiName;
        if (pendingLookups.has(name) || deletionsWaiting.has(name)) {
          marksWaiting.set(name, () =>
            recordMark(mark, fingerprint, (said) => amendErrors(name, said)),
          );
        } else {
          recorded = recordMark(mark, fingerprint, (said) => {
            result = { ...result, errors: [...result.errors, said] };
          });
        }
      }
      if (plan) {
        result = {
          ...result,
          delta: deltaOutcomeOf(
            plan,
            read.rows,
            undefined,
            recorded,
            lookupsOwed,
            config.propagateDeletes === true,
          ),
        };
      } else if (
        clean &&
        (anonymizer?.namesTextsLeftFor(objectConfig.objectApiName) ?? []).length === 0
      ) {
        settleTextsOwed(this.deps.deltaStore, config, objectConfig.objectApiName);
      }
      await push(result);
      // The last object of a cycle is in: the lookups the objects before it
      // left out at its records, and theirs, are set.
      if (lastInCycle.has(objectConfig.objectApiName) && (await settleCycle())) {
        return stopHere(sortedObjects.slice(index + 1));
      }

      if (grappeActive) {
        partitionIndex++;
        this.deps.onGrappeEvent?.({
          type: 'grappe:partitionProgress',
          payload: {
            grappeId: `sync-partition-${partitionIndex}`,
            percentage: 100,
            processedRecords: result.processed,
          },
        });
      }
    }

    // A cycle whose last object was never written: its lookups stay as the
    // results say them, and the pairs of the records that waited are kept,
    // with what they are owed.
    for (const [name, waiting] of pendingLookups) {
      owing.owe(waiting.objectConfig.operation, waiting.pending);
      await keepHeld(name, waiting);
      marksWaiting.delete(name);
    }
    // What earlier runs left owed on records they created, paid now that
    // the records the lookups name are copied, and said: see `owedLookups`.
    const owedPaid = await this.payOwed(
      config,
      earlier.owed,
      sortedObjects.filter((object) => !leftOutOfRun.has(object.objectApiName)),
      links,
      idMap,
    );
    for (const paid of owedPaid) amendOwed(paid);
    owedSaid = true;
    for (const [name, why] of personsUnread) amendErrors(name, RUN_NOTES.personLookupsUnread(why));
    // Stopped while it paid them: a run cancelled, never a success, its
    // results saying what was set and what stays owed. A stop that came once
    // the last was set left none unset: it is the next write's to honour.
    if (owedPaid.some((paid) => paid.stopped === true)) {
      return stopHere(
        [],
        'Cancelled while the lookups earlier runs left owed were set: those not set stay owed.',
      );
    }
    // Everything the source still holds is written, under the records it hangs
    // from there: what the source deleted goes now.
    if (await carryWaitingDeletions()) {
      return stopHere(
        [],
        'Cancelled while the records the source deleted were deleted in the target: the next ' +
          'run looks for those left.',
      );
    }
    // The last write is through: the bypass the gate's lease holds is held no
    // longer, and what follows only reads.
    await afterTheWrites();
    const status = determineStatus(objectResults, anonymizer?.namesMissing === true);

    endGrappe();

    // A line refused after the last object's result — a deletion's, a lookup
    // earlier runs left owed — was said by nothing, and the run by `success`.
    const unkept = await recorder?.flush();
    if (unkept !== undefined && !unkeptSaid && objectResults.length > 0) {
      amendErrors(
        objectResults[objectResults.length - 1].objectApiName,
        createdUnkeptWords(unkept),
      );
    }
    await linksKept;
    return finish(
      unkeptResult(buildResult(config.id, operationId, objectResults, startTime, status), unkept),
    );
  }

  /**
   * Read again from the target the record types of `objects`, once the
   * mute's lease assigned a permission set: a set may open a record type to
   * the user the run writes as, and a record created without one then gets
   * another. On a scratch org, a describe read just after an assignment
   * already said what it opened. One that fails leaves the describe the run
   * holds, and the read back says what the target gave all the same.
   */
  private async recordTypesReadAgain(
    objects: readonly string[],
  ): Promise<Map<string, readonly RecordTypeAvailability[]>> {
    const again = this.deps.describeTargetFieldsAgain;
    const read = new Map<string, readonly RecordTypeAvailability[]>();
    if (!again) return read;
    await Promise.all(
      objects.map(async (name) => {
        try {
          read.set(name, (await again(name)).recordTypes ?? []);
        } catch {
          // The describe the run holds says what the target gives.
        }
      }),
    );
    return read;
  }

  /**
   * What each object's result says of the records the run created without a
   * record type, read back once its writes are through: one request an
   * object, of its first records (`recordTypeReadBackSoql`), each type named
   * by the target's describe. A read that fails is said in the org's words,
   * and fails nothing: the records are in. Without a way to read the target,
   * what the describe says the target gives them.
   */
  private async readBackRecordTypes(
    created: ReadonlyMap<string, CreatedWithoutRecordType>,
  ): Promise<Map<string, RecordTypeGiven>> {
    const query = this.deps.queryTargetRows;
    const said = new Map<string, RecordTypeGiven>();
    await Promise.all(
      [...created].map(async ([name, { given, types, ids }]) => {
        if (!query || ids.length === 0) {
          said.set(name, given);
          return;
        }
        try {
          const rows = await query(recordTypeReadBackSoql(name, ids));
          said.set(name, { ...given, readBack: recordTypesReadBack(rows, types) });
        } catch (err: unknown) {
          const unread = err instanceof Error ? err.message : String(err);
          said.set(name, { ...given, readBack: { read: 0, types: [], unread } });
        }
      }),
    );
    return said;
  }

  /**
   * What earlier runs of the configuration wrote, as a run begins with it
   * (`idMap`): nothing for a configuration that keeps none, or a run given
   * nowhere to read it; nothing too, with why, when it could not be read.
   */
  private async earlierLinks(config: SyncConfig): Promise<EarlierLinks> {
    const idMap = this.deps.idMap;
    const none = { copies: new EarlierCopies(this.deps.earlierRuns) };
    if (!idMap) return none;
    try {
      const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
      const links = await idMap.load(config.id, orgs);
      if (!links) return none;
      const linked = await idMap.linked?.(config.id, orgs);
      const owed = await idMap.owed?.(config.id, orgs);
      return {
        copies: new EarlierCopies(this.deps.earlierRuns, { links, ...(linked ? { linked } : {}) }),
        links,
        ...(linked !== undefined && linked.size > 0 ? { linked } : {}),
        ...(owed !== undefined && owed.size > 0 ? { owed } : {}),
      };
    } catch (err: unknown) {
      return { ...none, unread: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Of a configuration that reads an object for its related records alone,
   * those records (`relatedRecordsOf`), found before a run reads or writes
   * anything else; undefined for any other, and for the run already over them.
   */
  private async relatedOf(config: SyncConfig): Promise<RelatedRecords | undefined> {
    if (this.related || !readsRelatedOnly(config)) return undefined;
    const { deps } = this;
    const startTime = Date.now();
    try {
      const { lookups } = await this.writeOrderOf(config.objects);
      const related = await relatedRecordsOf({
        config,
        lookups,
        readSource: deps.readSourceRows,
        describeSource: deps.sourceFields,
        describeTarget: deps.describeTargetFields,
        bound: deps.sourceBound?.records,
        cancelled: () => deps.signal?.aborted === true,
      });
      const read = new Set(config.objects.map(({ objectApiName }) => objectApiName));
      for (const { name, records, cut } of related.searched) {
        if (cut && read.has(name)) deps.sourceBound?.onCut(name, records);
      }
      return related;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const nothing = buildResult(config.id, `sync-${startTime}`, [], startTime, 'failure');
      throw new SyncRunFailure(message, { ...nothing, error: message }, err);
    }
  }

  /** The records of the objects the run matches and never writes, found in the target (`matchParents`). */
  private matchedParentsOf(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    lookups: ReadonlyMap<string, readonly WriteLookup[]>,
  ): Promise<MatchedParents> {
    const { deps } = this;
    return matchParents({
      matched: config.matched ?? [],
      objects,
      lookups,
      among: this.related?.ids,
      readSource: deps.readSourceRows,
      query: deps.queryTargetRows,
      describeSource: deps.sourceFields,
      describeTarget: deps.describeTargetFields,
      transform: (record, object) => deps.transformPipeline.transformRecord(record, object),
      cancelled: () => deps.signal?.aborted === true,
    });
  }

  /**
   * `counted`, with the records the run updates to set the lookups earlier
   * runs left owed on them (`owedAtTheGate`), of the objects it writes, and
   * which of the rows left as an earlier run linked them (`left`) are linked
   * to a copy; and with the contacts its records name and the currencies it
   * reads ({@link withCurrenciesRead}).
   */
  private async withOwedLookups(
    counted: GateInput,
    left: AlreadyCopied,
    earlier: EarlierLinks,
    lookups: ReadonlyMap<string, readonly WriteLookup[]>,
    readsEveryContact: boolean,
    currencies: CurrenciesOnce,
  ): Promise<GateInput> {
    let measured = await this.withCurrenciesRead(
      await earlier.copies.said(counted, left),
      currencies,
    );
    // The contacts its rows name that the run does not read, a lookup each.
    const named = readsEveryContact
      ? 0
      : measured.objects.reduce(
          (sum, { objectApiName, rows, operation }) =>
            operation === 'delete' || rows <= 0
              ? sum
              : sum +
                rows *
                  (lookups.get(objectApiName) ?? []).filter(({ referenceTo }) =>
                    referenceTo.includes(CONTACT),
                  ).length,
          0,
        );
    if (named > 0 && (await this.personContactReads())) {
      measured = { ...measured, personContactsNamed: named };
    }
    if (!earlier.owed || earlier.owed.size === 0) return measured;
    const creating = new Set(
      measured.objects
        .filter((object) => object.rows > 0 && createsRecords(object.operation))
        .map((object) => object.objectApiName.toLowerCase()),
    );
    // The contact of a person account comes with the account.
    if (earlier.persons && creating.has(ACCOUNT.toLowerCase())) creating.add(CONTACT.toLowerCase());
    const query = this.deps.queryTargetRows;
    const owed = await owedAtTheGate({
      owed: earlier.owed,
      objects: measured.objects,
      links: linksBegunWith(earlier),
      mayCome: (name, field) => {
        const lookup = lookups
          .get(name)
          ?.find((one) => one.field.toLowerCase() === field.toLowerCase());
        // A lookup the target's describe did not tell may name any of them.
        return lookup === undefined
          ? creating.size > 0
          : lookup.referenceTo.some((parent) => creating.has(parent.toLowerCase()));
      },
      ...(query ? { query } : {}),
      ...(this.deps.signal ? { signal: this.deps.signal } : {}),
    });
    const owedLookups = measured.objects.flatMap(({ objectApiName, batchSize }) => {
      const rows = owed.get(objectApiName) ?? 0;
      return rows > 0
        ? [{ objectApiName, rows, ...(batchSize !== undefined ? { batchSize } : {}) }]
        : [];
    });
    return owedLookups.length > 0 ? { ...measured, owedLookups } : measured;
  }

  /**
   * What reads the contacts of person accounts of both orgs; undefined where
   * either has none, or cannot be asked.
   */
  private async personContactReads(): Promise<PersonContactReads | undefined> {
    const { querySourceRows, queryTargetRows } = this.deps;
    if (!querySourceRows || !queryTargetRows) return undefined;
    const target = await this.deps.describeTargetFields?.(ACCOUNT).catch(() => undefined);
    if (target?.personAccounts !== true) return undefined;
    if (!((await this.sourceFieldNames(ACCOUNT)) ?? []).some(isPersonAccountField)) {
      return undefined;
    }
    const rowsOf = (query: typeof querySourceRows) => async (soql: string) =>
      (await query(soql)) as Array<Record<string, unknown>>;
    return {
      source: rowsOf(querySourceRows),
      target: rowsOf(queryTargetRows),
      sourceHasPersonAccounts: () => Promise.resolve(true),
    };
  }

  /**
   * Tie the contacts of person accounts among `ids`, contacts of the source
   * the run holds no copy of, to those of their accounts in the target
   * (`tiePersonContactsNamed`). Named in the run's file too, for its
   * verification to read the lookups at them.
   */
  private async tiePersonContacts(
    ids: readonly string[],
    links: SyncRunLinks,
    simulated = false,
  ): Promise<readonly SyncLinkPair[]> {
    const unknown = ids.filter((id) => links.targetOf(id) === undefined);
    if (unknown.length === 0 || this.deps.signal?.aborted) return [];
    const reads = await this.personContactReads();
    if (!reads) return [];
    const tied = await tiePersonContactsNamed({ ids: unknown, links, reads, simulated });
    if (!simulated && tied.length > 0) this.deps.creations?.copies?.(CONTACT, tied);
    return tied;
  }

  /**
   * {@link tiePersonContacts}, of the contacts an object's rows name: not
   * where the run writes the contacts after it, whose lookups wait for them.
   */
  private async personContactsOfRows(
    objectConfig: SyncObjectConfig,
    prepared: Pick<PreparedObject, 'records' | 'sourceIds'>,
    run: RunContext,
    simulated: boolean,
  ): Promise<void> {
    const name = objectConfig.objectApiName;
    if (objectConfig.operation === 'delete' || !this.deps.querySourceRows) return;
    if (prepared.records.length === 0 || run.later?.get(name)?.has(CONTACT)) return;
    const target = await this.deps.describeTargetFields?.(name).catch(() => undefined);
    if (!target) return;
    const among = isContact(objectConfig) ? prepared.sourceIds : [];
    const named = contactsNamed(prepared.records, target.references, among);
    await this.tiePersonContacts(named, run.links, simulated);
  }

  /** Whether a run reads every contact of its source, and so names none it does not read. */
  private readsEveryContact(
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
  ): boolean {
    const contact = objects.find(isContact);
    return contact !== undefined && !contact.where?.trim() && load === undefined;
  }

  /**
   * `earlier`, with the records earlier runs of the configuration wrote
   * without the contact of a person account owed it (`personLookupsLeftEmpty`),
   * and the contacts what they are owed names. Looked for once an object, of
   * those a run leaves as they are: an insert's, and on a delta configuration
   * every one the source did not change. Nothing is kept of it here.
   */
  private async personLookupsOwed(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    earlier: EarlierLinks,
    load: DeltaRun | undefined,
  ): Promise<{ earlier: EarlierLinks; found?: PersonLookupsLeftEmpty }> {
    const { idMap, describeTargetFields: describe } = this.deps;
    if (!idMap || !describe || !earlier.links) return { earlier };
    const reads = await this.personContactReads();
    if (!reads) return { earlier };
    let found: PersonLookupsLeftEmpty | undefined;
    if (idMap.personsLooked && idMap.notePersonsLooked) {
      const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
      // Unread, the pairs were too: said, and refused for an insert.
      const looked = await idMap.personsLooked(config.id, orgs).catch(() => undefined);
      const left = objects.filter(
        ({ objectApiName, operation }) =>
          looked?.has(objectApiName.toLowerCase()) === false &&
          (operation === 'insert' || (operation !== 'delete' && load !== undefined)),
      );
      // The first run of a configuration follows none that left any.
      found =
        earlier.links.size === 0
          ? { owed: new Map(), looked: left.map((o) => o.objectApiName), unread: new Map() }
          : await personLookupsLeftEmpty({
              objects: left,
              earlier: earlier.links,
              ...(earlier.linked ? { linked: earlier.linked } : {}),
              describe,
              reads,
            });
    }
    const owed = new Map<string, readonly SyncOwedLookup[]>(earlier.owed);
    for (const [name, lookups] of found?.owed ?? []) {
      const known = new Set(
        (owed.get(name) ?? []).map(({ target, field }) => `${idKeyOf(target)}|${field}`),
      );
      const added = lookups.filter(
        ({ target, field }) => !known.has(`${idKeyOf(target)}|${field}`),
      );
      if (added.length > 0) owed.set(name, [...(owed.get(name) ?? []), ...added]);
    }
    const persons = await this.tiePersonContacts(
      parentsOwed(owed),
      linksBegunWith(earlier),
      // Noted in the run's file by the run alone, once its gate let it go.
      true,
    );
    return {
      earlier: { ...earlier, ...(owed.size > 0 ? { owed } : {}), persons },
      ...(found ? { found } : {}),
    };
  }

  /**
   * Keep what {@link personLookupsOwed} found with the pairs of its records,
   * before anything is written: a run cut short leaves it to the next.
   *
   * @returns Why it could not be looked for or kept, by object.
   */
  private async keepPersonLookups(
    config: SyncConfig,
    { found }: { found?: PersonLookupsLeftEmpty },
    idMap: SyncIdMapStore | undefined,
  ): Promise<ReadonlyMap<string, string>> {
    if (!found || !idMap?.notePersonsLooked) return new Map();
    const unread = new Map(found.unread);
    const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
    const kept: string[] = [];
    for (const name of found.looked) {
      const owed = found.owed.get(name) ?? [];
      const pairs = owed.flatMap(({ source, target }): SyncLinkPair[] =>
        source === undefined ? [] : [[source, target]],
      );
      try {
        if (pairs.length > 0) await idMap.record(config.id, orgs, name, pairs, false, owed);
        kept.push(name);
      } catch (err: unknown) {
        unread.set(name, err instanceof Error ? err.message : String(err));
      }
    }
    // Not noted, they are looked for again by the next run.
    await idMap.notePersonsLooked(config.id, orgs, kept).catch(() => undefined);
    return unread;
  }

  /**
   * Pay the lookups the records earlier runs of the configuration created
   * are owed, once the run's writes are through (`payOwedLookups`): of the
   * objects the run wrote, each lookup read in the target and set by an
   * update where it is empty and the record it names has a copy, `links`.
   * Paid, or found holding a value, it is owed no longer.
   */
  private async payOwed(
    config: SyncConfig,
    owed: ReadonlyMap<string, readonly SyncOwedLookup[]> | undefined,
    objects: readonly SyncObjectConfig[],
    links: SyncRunLinks,
    idMap: SyncIdMapStore | undefined,
  ): Promise<OwedLookupsPaid[]> {
    if (!owed || owed.size === 0) return [];
    await this.tiePersonContacts(parentsOwed(owed), links);
    const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
    const settle = idMap?.settleOwed?.bind(idMap);
    const query = this.deps.queryTargetRows;
    // The run its file names, whose removal owes again what it set.
    const runId = this.deps.creations?.runId;
    const pauseGate = this.deps.pauseGate;
    return payOwedLookups({
      owed,
      objects,
      links,
      setLookups: (objectConfig, pending, runLinks, asRead, options) =>
        this.deps.dataSync.setLookups(objectConfig, pending, runLinks, asRead, options),
      ...(query ? { query } : {}),
      ...(settle
        ? {
            settle: (name, paid, setByTheRun) =>
              setByTheRun && runId !== undefined
                ? settle(config.id, orgs, name, paid, runId)
                : settle(config.id, orgs, name, paid),
          }
        : {}),
      ...(this.deps.signal ? { signal: this.deps.signal } : {}),
      waitIfPaused: () => pauseGate?.whilePaused(this.deps.signal) ?? Promise.resolve(),
      isPaused: () => pauseGate?.isPaused === true,
    });
  }

  /**
   * Both orgs' record types, read the first time a run asks and kept for the
   * rest of it (`recordTypes`); nothing when the run was given no way to read
   * them. A read the orgs refuse fails the object that asked, before any of
   * its records is sent: sent with the source's ids, the target refuses them.
   */
  /**
   * What reads the target for the key of an object matched on fields
   * (`resolveMatchKeys`), under the run's cancel: the run's write and its
   * simulation ask the same. Absent without a statement over the target.
   */
  private matchKeysOfRun(): SyncWriteRun['matchKeys'] {
    const query = this.deps.queryTargetRows;
    if (!query) return undefined;
    const signal = this.deps.signal;
    const cancelled = (): boolean => signal?.aborted === true;
    return async ({ creates, ...input }) => {
      const resolution = await resolveMatchKeys({ ...input, query, cancelled });
      return creates
        ? refuseParentsNotHeld({ ...input, ...creates, resolution, query, cancelled })
        : resolution;
    };
  }

  /**
   * What asks the target, before the write of an object, which ids of the
   * lookups the run did not settle it does not hold (`lookupsNotHeld`), in as
   * many statements at most as the gate counted.
   */
  private lookupsAsked(): Pick<SyncWriteRun, 'lookupsNotHeld'> {
    const { queryTargetRows: query, signal } = this.deps;
    return {
      lookupsNotHeld: (input) =>
        lookupsNotHeld({
          ...input,
          ...(query ? { query } : {}),
          bounded: true,
          copies: true,
          ...(signal ? { signal } : {}),
        }),
    };
  }

  /**
   * What reads the target for the values its records hold in the fields it
   * takes only as they are created (`createOnlyKept`), under the run's
   * cancel. Absent without a statement over the target.
   */
  private createOnlyReads(): CreateOnlyReads | undefined {
    const { queryTargetRows: query, signal } = this.deps;
    return query ? { query, cancelled: () => signal?.aborted === true } : undefined;
  }

  /**
   * Of an object matched on fields, the fields of its key that hold
   * personal data the run anonymizes, or an email or a phone number it
   * neutralizes, which it writes as read: anonymized or neutralized, they
   * would find no record. Asked once the object's rows are prepared, which
   * is when the run chooses what of them it anonymizes.
   */
  private async keyKeptAsRead(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    run: RunContext,
  ): Promise<string[]> {
    const key = syncMatchKeyOf(objectConfig);
    if (!key) return [];
    const kept = new Set(
      (run.anonymizer?.keptAsReadOf(objectConfig.objectApiName) ?? []).map((f) => f.toLowerCase()),
    );
    if (config.keepContactPoints !== true && this.deps.describeTargetFields) {
      const target = await this.deps
        .describeTargetFields(objectConfig.objectApiName)
        .catch(() => undefined);
      for (const { name } of contactPointFieldsOf(target?.fields ?? [])) {
        kept.add(name.toLowerCase());
      }
    }
    return key.filter((field) => kept.has(field.toLowerCase()));
  }

  /**
   * What the run's read of the key of an object matched on fields would
   * find of the rows a simulation prepared, as the run reads it, or why the
   * run would refuse every record of it.
   */
  private async simulatedKeyRead(
    objectConfig: SyncObjectConfig,
    key: readonly string[],
    target: TargetWriteFields | null,
    rows: Pick<PreparedSyncRows, 'payloads' | 'settled'>,
    run: RunContext,
  ): Promise<{ fields: MatchKeyField[]; resolution: MatchKeyResolution } | { refusal: string }> {
    const name = objectConfig.objectApiName;
    const fields = target ? matchKeyFieldsOf(target, key, objectConfig.excludedFields) : undefined;
    if (fields && 'cause' in fields) {
      return {
        refusal: targetRefusalMessage(name, 'notAMatchKey', `${fields.field} (${fields.cause})`),
      };
    }
    if (!fields || !run.matchKeys) return { refusal: matchKeyNotReadMessage(name, key) };
    try {
      const resolution = await run.matchKeys({
        objectApiName: name,
        fields: fields.fields,
        rows: rows.payloads,
        ...(objectConfig.operation === 'upsert'
          ? { creates: { settled: rows.settled, target } }
          : {}),
      });
      return { fields: fields.fields, resolution };
    } catch (err: unknown) {
      if (err instanceof MatchKeyReadCancelled) throw err;
      return { refusal: matchKeyRefusedReadMessage(name, fields.fields, err, target?.externalIds) };
    }
  }

  private recordTypesOnce(): () => Promise<SyncRecordTypes | undefined> {
    let read: Promise<SyncRecordTypes | undefined> | undefined;
    return () => {
      const asked = this.deps.recordTypes;
      if (!asked) return Promise.resolve(undefined);
      read ??= asked().catch((err: unknown) => {
        throw new Error(
          `The record types of the two orgs could not be read, so none of these records was ` +
            `sent: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
      return read;
    };
  }

  /**
   * Both orgs' currencies, read the first time a run asks and kept for the
   * rest of it (`currencies`); nothing when the run was given no way to read
   * them, or a read fails: the rows then go as read, as they always did.
   */
  private currenciesOnce(): CurrenciesOnce {
    let read: Promise<RunCurrencies | undefined> | undefined;
    const once = (): Promise<RunCurrencies | undefined> => {
      const asked = this.deps.currencies;
      if (!asked) return Promise.resolve(undefined);
      read ??= asked().catch(() => undefined);
      return read;
    };
    return Object.assign(once, { asked: () => read !== undefined });
  }

  /**
   * `measured`, saying whether the run reads the target's currencies past its
   * gate: it writes an object whose records carry one, and `currencies` were
   * not read for the prices the gate settles. In an org with several, every
   * object of records with one holds it: the source's describe of the first
   * the target takes with one says whether its rows do. One it does not
   * answer for is taken to.
   */
  private async withCurrenciesRead(
    measured: GateInput,
    currencies: CurrenciesOnce,
  ): Promise<GateInput> {
    const { describeTargetFields: describe } = this.deps;
    if (!describe || !this.deps.currencies || currencies.asked()) return measured;
    for (const { objectApiName, operation, rows } of measured.objects) {
      if (operation === 'delete' || rows <= 0) continue;
      const target = await describe(objectApiName).catch(() => undefined);
      if (!target?.fields?.some(({ name }) => name === CURRENCY_FIELD)) continue;
      const names = await this.sourceFieldNames(objectApiName);
      return names === undefined || names.includes(CURRENCY_FIELD)
        ? { ...measured, currenciesRead: true }
        : measured;
    }
    return measured;
  }

  /**
   * Both orgs' standard price books, read the first time a run asks and kept
   * for the rest of it; nothing when the run was given no way to read them,
   * or a read fails.
   */
  private standardPricebooksOnce(): () => Promise<StandardPricebooks | undefined> {
    let read: Promise<StandardPricebooks | undefined> | undefined;
    return () => {
      const asked = this.deps.standardPricebooks;
      if (!asked) return Promise.resolve(undefined);
      read ??= asked().catch(() => undefined);
      return read;
    };
  }

  /**
   * The rows of an object's write as the platform takes them
   * (`settleSyncPrices`): the standard price book matched, once the run has
   * read both orgs', and the prices ordered and settled, those under a book,
   * a product or a selling model the run refused left as they are, for the
   * write to hold back. Hands the rows back as they are for any object whose
   * records name no price book.
   */
  private async pricesSettled(
    objectConfig: SyncObjectConfig,
    prepared: Pick<PreparedObject, 'records' | 'sources' | 'sourceIds'>,
    run: RunContext,
  ): Promise<SettledSyncRows> {
    const objectApiName = objectConfig.objectApiName;
    const standard =
      objectConfig.operation !== 'delete' && namesAPricebook(objectApiName, prepared.sources)
        ? await run.standardPricebooks?.()
        : undefined;
    if (standard) run.links.noteMatched(standard.source, standard.target);
    const currencies =
      standard &&
      objectApiName === PRICEBOOK_ENTRY_OBJECT &&
      prepared.sources.some(carriesACurrency)
        ? await run.currencies()
        : undefined;
    return settleSyncPrices(
      objectApiName,
      prepared,
      standard,
      currencies,
      (id) => run.links.refusedObjectOf(id) !== undefined,
    );
  }

  /**
   * The watermarks of a delta configuration, `undefined` for a full one —
   * `null` when none can be kept: a configuration that is not saved, or a
   * run given nowhere to keep them — with what the run anonymizes with and the
   * orgs that answer now, which they are read against.
   *
   * @param anonymizer - What anonymizes the run's rows, when it anonymizes.
   */
  private async deltaLoadOf(
    config: SyncConfig,
    anonymizer: SyncRunAnonymizer | undefined,
  ): Promise<DeltaRun | undefined> {
    if (config.mode !== 'delta') return undefined;
    const anonymizedWith = anonymizedWithOf(anonymizer);
    const run = {
      emptied: new Map<string, Promise<boolean>>(),
      fields: new Map<string, Promise<FieldsNow>>(),
      ...(anonymizedWith !== undefined ? { anonymizedWith } : {}),
    };
    if (!this.deps.deltaStore || !this.deps.deltaReads) return { stored: null, ...run };
    const stored = this.deps.deltaStore.load(config.id);
    const orgs = stored ? await this.deps.deltaReads.organizationIds?.() : undefined;
    if (!orgs) return { stored, ...run };
    if (stored?.kind !== 'stored') return { stored, orgs, ...run };
    const { state } = withReplacedOrgs(stored.state, config, orgs, new Date().toISOString());
    return { stored: { kind: 'stored', state }, orgs, ...run };
  }

  /** How the store says one object of a delta run is read (`planObjectRead`). */
  private storedPlanOf(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    load: DeltaRun,
  ): ObjectReadPlan {
    return planObjectRead(config, objectConfig, load.stored, load.anonymizedWith);
  }

  /**
   * How one object of a delta run is read: as the store says, or whole when
   * the target holds none of its records any more. An update makes no record:
   * read whole, it would only be refused.
   */
  private async planOf(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    load: DeltaRun,
  ): Promise<ObjectReadPlan> {
    const plan = this.storedPlanOf(config, objectConfig, load);
    if (plan.read !== 'delta') return plan;
    return (await this.foundEmptied(objectConfig, plan, load)) ? wholeWhereEmptied(plan) : plan;
  }

  /** Whether the target holds no record of an object an upsert would write, asked once. */
  private foundEmptied(
    { objectApiName, operation }: SyncObjectConfig,
    plan: ObjectReadPlan,
    load: DeltaRun,
  ): Promise<boolean> {
    const { deltaReads } = this.deps;
    if (operation !== 'upsert' || !deltaReads || !emptiedUntold(plan))
      return Promise.resolve(false);
    const asked =
      load.emptied.get(objectApiName) ??
      Promise.resolve(deltaReads.targetHoldsNone?.(objectApiName) ?? false).catch(() => false);
    load.emptied.set(objectApiName, asked);
    return asked;
  }

  /**
   * Keep, for the runs after this one, the objects the target holds no record
   * of as this one begins to write: it may end before it wrote them all.
   *
   * @returns Those that could not be kept so, and why; undefined for none.
   */
  private async keepEmptied(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
  ): Promise<{ objects: Set<string>; why: string } | undefined> {
    if (load?.stored?.kind !== 'stored') return undefined;
    const emptied: string[] = [];
    for (const object of objects) {
      if (this.deps.signal?.aborted) return undefined;
      const plan = this.storedPlanOf(config, object, load);
      if (await this.foundEmptied(object, plan, load)) emptied.push(object.objectApiName);
    }
    if (emptied.length === 0) return undefined;
    try {
      this.deps.deltaStore?.markEmptied?.(config.id, config, emptied, new Date().toISOString());
      return undefined;
    } catch (err: unknown) {
      return {
        objects: new Set(emptied),
        why: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * The source org's time, read once by a run before the first watermark it
   * takes, recorded with each: the next read starts from it. `undefined` when
   * the source will not say it, or the run keeps no watermark: they are then
   * recorded without it, and the next read starts five minutes before them.
   */
  private async timeBeforeTheMarks(load: DeltaRun | undefined): Promise<string | undefined> {
    const reads = this.deps.deltaReads;
    if (!load || load.stored === null || !reads?.serverTime) return undefined;
    return reads.serverTime().catch((): undefined => undefined);
  }

  /**
   * How one object of a delta configuration is read, and the watermark taken
   * from the source before it is. A source that will not say its latest
   * `SystemModstamp` has the object read whole, recording nothing: a delta
   * read filters on that same field.
   */
  private async readPlan(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    load: DeltaRun | undefined,
  ): Promise<{ plan: ObjectReadPlan | null; mark: string | null }> {
    if (load === undefined) return { plan: null, mark: null };
    const plan = await this.planOf(config, objectConfig, load);
    if (plan.read === 'delta') {
      plan.notFollowed = await this.notFollowedOf(objectConfig);
      plan.fieldsSince = (await this.fieldsNowOf(objectConfig, plan, load)).since;
    }
    const reads = this.deps.deltaReads;
    if (!reads || (plan.read === 'full' && plan.reason === 'not_saved')) {
      return { plan, mark: null };
    }
    try {
      return { plan, mark: await reads.latestModstamp(objectConfig.objectApiName) };
    } catch {
      // What the object's watermark said still holds beside it.
      const besides =
        plan.read === 'full' &&
        (plan.had || plan.reason === 'source_refreshed' || plan.otherReasons)
          ? [plan.reason, ...(plan.otherReasons ?? [])]
          : [];
      return {
        plan: {
          read: 'full',
          reason: 'no_modstamp',
          ...(besides.length > 0 ? { otherReasons: besides } : {}),
          fingerprint: plan.fingerprint,
        },
        mark: null,
      };
    }
  }

  /** The fields a delta run writes of an object, read once: those that came since are said, never a refusal. */
  private fieldsNowOf(
    objectConfig: SyncObjectConfig,
    plan: ObjectReadPlan,
    load: DeltaRun,
  ): Promise<FieldsNow> {
    const { objectApiName } = objectConfig;
    const asked = load.fields.get(objectApiName) ?? this.readFieldsNow(objectConfig, plan);
    load.fields.set(objectApiName, asked);
    return asked;
  }

  private async readFieldsNow(
    objectConfig: SyncObjectConfig,
    plan: ObjectReadPlan,
  ): Promise<FieldsNow> {
    const { deltaReads, describeTargetFields, maskedSourceFields, sourceFields } = this.deps;
    const { objectApiName } = objectConfig;
    try {
      const source = await sourceFields?.(objectApiName);
      const target = await describeTargetFields?.(objectApiName);
      if (!source || !target) return {};
      const masked = await maskedSourceFields?.(objectApiName);
      const sent = fieldsSent(objectConfig, source.fields, target.creatable, masked);
      if (plan.read !== 'delta' || !plan.fields || !deltaReads?.countInSource) return { sent };
      const since = await fieldsSinceWhole(
        objectConfig,
        plan.fields,
        sent,
        source.fields,
        changedSinceLiteral(plan.since, plan.readAt),
        async (where) => (await deltaReads.countInSource?.(objectApiName, where)) ?? Number.NaN,
      );
      return { sent, ...(since ? { since } : {}) };
    } catch {
      return {};
    }
  }

  /** What a delta read of `objectConfig` does not follow in its filter: said, never a refusal. */
  private async notFollowedOf(objectConfig: SyncObjectConfig): Promise<string[]> {
    const { objectApiName, where } = objectConfig;
    if (!where?.trim()) return [];
    const described = await this.deps.sourceFields?.(objectApiName).catch(() => undefined);
    return filterNotFollowed(objectApiName, where, described?.fields);
  }

  /**
   * Which records of the target to delete, of what the source deleted of an
   * object, and why the others stay.
   *
   * The deleted rows are read from the source's recycle bin, within the
   * object's filter, and each is tied to its target record by the key the
   * write matches on, computed by the same mapping and transforms the write
   * applies: see `tallyDeletions`. Only a target record that alone holds the
   * key of a record the source no longer holds is deleted — never one the run
   * cannot tie to a deleted source record.
   *
   * @param tallied - Those records, or why they could not be told.
   * @param hanging - The objects some records of which the run did not write
   *   as the source holds them, that may still hang from one of these in the
   *   target ({@link leftHangingUnder}): none is then deleted, and said.
   * @param run - The objects of the run, the records it kept so far and those
   *   that go with one of these: those with a record of one of these objects
   *   still under them are kept, the others deleted, and said
   *   ({@link stillHanging}).
   */
  private async planDeletions(
    objectConfig: SyncObjectConfig,
    tallied: { tally: DeletionTally; notes: string[] } | { error: string },
    hanging: HangingUnder,
    run: Pick<HangingInput, 'objects' | 'kept' | 'along'>,
  ): Promise<DeletionsPlanned> {
    if ('error' in tallied) {
      const { error } = tallied;
      return { named: [], ids: [], error, notes: [error], complete: false };
    }
    const { tally, notes } = tallied;
    const named = tally.ids;
    if (named.length === 0) {
      return { named, ids: [], notes, complete: !tally.truncated };
    }
    const kept = deletionsKeptWords(named.length, objectConfig.objectApiName, hanging);
    if (kept !== undefined) {
      return { named, ids: [], error: kept, notes: [kept, ...notes], complete: false };
    }
    const under = await this.stillHangingFrom(objectConfig.objectApiName, named, run);
    return {
      named,
      ids: named.filter((id) => !under.holds(id)),
      ...(under.said ? { error: under.said } : {}),
      notes: under.said ? [under.said, ...notes] : notes,
      complete: !tally.truncated && !under.said,
    };
  }

  /** What the target deletes along with the records the run deletes there: see {@link GoneAlong}. */
  private goneAlong(): GoneAlong {
    const { describeTargetFields, queryTargetRows, targetObjects, signal } = this.deps;
    return new GoneAlong({
      ...(describeTargetFields ? { describe: describeTargetFields } : {}),
      ...(queryTargetRows ? { query: queryTargetRows } : {}),
      ...(targetObjects ? { objects: targetObjects } : {}),
      ...(signal ? { signal } : {}),
    });
  }

  /** Which of the target records to delete the run keeps for what hangs from them: see {@link stillHanging}. */
  private async stillHangingFrom(
    objectApiName: string,
    ids: readonly string[],
    run: Pick<HangingInput, 'objects' | 'kept' | 'along' | 'settled'>,
  ): Promise<StillHanging> {
    const { describeTargetFields, queryTargetRows, signal } = this.deps;
    const under = await stillHanging({
      objectApiName,
      ids,
      ...run,
      ...(describeTargetFields ? { describe: describeTargetFields } : {}),
      ...(queryTargetRows ? { query: queryTargetRows } : {}),
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) throw new WriteCancelledError(objectApiName, []);
    return under;
  }

  /**
   * The objects of the run some records of which it did not write as the
   * source holds them, and whose lookups name `objectApiName`: refused, past
   * the read's bound, or written without that lookup, a record the source
   * moved to another parent still hangs from the old one in the target, which
   * deletes it with that parent. An object the target would not describe is
   * taken as one. By why, each with its own way out (`deletionsKeptWords`).
   */
  private async leftHangingUnder(
    objectApiName: string,
    results: ReadonlyArray<{
      objectApiName: string;
      failed: number;
      lookupsLeftOut?: ReadonlyArray<{ fields: readonly string[] }>;
      delta?: { lookupsOwed?: number };
    }>,
    notReadWhole: ReadonlyMap<string, NotReadWhole>,
  ): Promise<HangingUnder> {
    const hanging = new Map<NotCarriedBecause, string[]>();
    for (const result of results) {
      const name = result.objectApiName;
      const without = new Set((result.lookupsLeftOut ?? []).flatMap(({ fields }) => fields));
      const notWhole = notReadWhole.get(name);
      const why: NotCarriedBecause[] = [
        ...(result.failed > 0 && notWhole !== 'leftOut' ? (['refused'] as const) : []),
        ...(notWhole ? [notWhole] : []),
        ...((result.delta?.lookupsOwed ?? 0) > 0 ? (['withoutLookup'] as const) : []),
      ];
      if (name === objectApiName || (why.length === 0 && without.size === 0)) continue;
      const described = await this.deps.describeTargetFields?.(name).catch(() => undefined);
      const lookups = described?.fields?.filter((field) =>
        field.referenceTo?.includes(objectApiName),
      );
      if (why.length === 0 && lookups?.some((field) => without.has(field.name))) {
        why.push('withoutLookup');
      }
      if (lookups !== undefined && lookups.length === 0) continue;
      for (const each of why) {
        const names = hanging.get(each) ?? [];
        if (!names.includes(name)) hanging.set(each, [...names, name]);
      }
    }
    return hanging;
  }

  /**
   * The target records a deletion pass of `objectConfig` would delete, and
   * what it would leave alone, in words; or why it cannot run. Of an object
   * read for its related records alone, only those of related records, or of
   * records an earlier run copied (`links`).
   */
  private async tallyObjectDeletions(
    objectConfig: SyncObjectConfig,
    changedSince: string,
    links: SyncRunLinks,
  ): Promise<{ tally: DeletionTally; notes: string[] } | { error: string }> {
    const reads = this.deps.deltaReads;
    if (!reads) return { error: deletionsUnreadWords() };
    const key = deletionKeyOf(objectConfig);
    if ('refused' in key) return { error: key.refused };
    const where = sourceReadWhere(objectConfig.where, changedSince) ?? '';
    const name = objectConfig.objectApiName;
    const narrowed = this.related?.ids.has(name) ? this.relatedDeletions : undefined;
    try {
      const tally = await tallyDeletions(
        reads,
        objectConfig,
        key,
        where,
        (row) => {
          if (key.sourceField === 'Id') return row.Id;
          const mapped = this.deps.fieldMapping.apply(
            row,
            objectConfig.fieldMappings,
            objectConfig.excludedFields,
          );
          return this.deps.transformPipeline.transformRecord(mapped, objectConfig)[key.keyField];
        },
        narrowed && {
          fields: narrowed.fieldsOf(name),
          among: (rows) =>
            narrowed.among(name, rows, changedSince, (id) => links.targetOf(id) !== undefined),
        },
      );
      const notes = deletionNotes(tally, key.keyField);
      // The contact of a person account goes with its account alone.
      const query = this.deps.queryTargetRows;
      if (!query || !isContact(objectConfig) || tally.ids.length === 0) return { tally, notes };
      const account = await this.deps.describeTargetFields?.(ACCOUNT).catch(() => undefined);
      if (account?.personAccounts !== true) return { tally, notes };
      const { ids, note } = await deletedWithTheirAccount(
        tally.ids,
        async (soql) => (await query(soql)) as Array<Record<string, unknown>>,
      );
      return { tally: { ...tally, ids }, notes: note ? [...notes, note] : notes };
    } catch (err: unknown) {
      // A cancel that cut a lookup short is the cancel, said as the writer says one.
      if (this.deps.signal?.aborted) throw new WriteCancelledError(objectConfig.objectApiName, []);
      return { error: deletionsUnreadWords(err) };
    }
  }

  /**
   * The source records each object's read returns, counted before the first
   * write — a delta read from its watermark — with, of an account's or a
   * contact's, those of person accounts: what the write gate measures and
   * the Grappe threshold is held to. Nothing is counted when neither asks,
   * or when the run was given no count; a count the org refuses says why.
   *
   * @param gated - Whether the run is held to a write gate, which counts.
   */
  private async countRun(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
    gated: boolean,
  ): Promise<{ counted: ReadonlyMap<string, CountedRows> } | { unread: string } | { none: true }> {
    const count = this.deps.countSource;
    if ((!gated && !this.deps.grappeConfig?.enabled) || !count) return { none: true };
    const counted = new Map<string, CountedRows>();
    try {
      for (const objectConfig of objects) {
        const plan = load === undefined ? null : await this.planOf(config, objectConfig, load);
        const read: SourceRead | undefined =
          plan?.read === 'delta'
            ? { changedSince: changedSinceLiteral(plan.since, plan.readAt) }
            : undefined;
        const rows = read
          ? await count(config.sourceOrgId, objectConfig, read)
          : await count(config.sourceOrgId, objectConfig);
        if (!Number.isFinite(rows) || rows < 0) {
          throw new Error(`the source answered no count of ${objectConfig.objectApiName}`);
        }
        const persons =
          gated &&
          rows > 0 &&
          this.deps.countPersonAccounts &&
          PERSON_ACCOUNT_OBJECTS.has(objectConfig.objectApiName.toLowerCase())
            ? await this.deps.countPersonAccounts(objectConfig, read)
            : undefined;
        counted.set(objectConfig.objectApiName, {
          rows,
          ...(persons !== undefined && persons > 0 ? { personAccounts: persons } : {}),
          ...(read ? { read } : {}),
        });
      }
    } catch (err: unknown) {
      // Grappe only changes what the Grappe view is told: without a gate, a
      // count the org refuses must not stop a sync that would otherwise run.
      return { unread: err instanceof Error ? err.message : String(err) };
    }
    return { counted };
  }

  /**
   * The rows the run reads and does not send, as its gate tells them
   * ({@link rowsNotSentAtTheGate}): out of what it counts.
   *
   * @param counted - The rows of each object, as the source counted them.
   * @param gateReads - Receives what it reads of each object, for the object's
   *   own read to take ({@link GateReads}).
   */
  private async rowsNotSentOf(
    config: SyncConfig,
    ordered: readonly SyncObjectConfig[],
    counted: ReadonlyMap<string, CountedRows>,
    refused: ReadonlyMap<string, TargetRefusal>,
    copied: AlreadyCopied,
    earlier: ReadonlyMap<string, string> | undefined,
    gateReads: GateReads | undefined,
  ): Promise<RowsNotSent> {
    const { countSource, describeTargetFields, queryTargetRows } = this.deps;
    if (!countSource) return { left: new Map() };
    const { invitesNobody } = rowsLeftOutOf(ordered);
    return rowsNotSentAtTheGate({
      ordered,
      rows: (name) => counted.get(name)?.rows ?? 0,
      refused: (name) => refused.has(name),
      copied: (name) => copied.get(name),
      ...(earlier ? { earlier } : {}),
      ...(invitesNobody ? { invitesNobody } : {}),
      delta: config.mode === 'delta',
      personAccounts: (counted.get(ACCOUNT)?.personAccounts ?? 0) > 0,
      count: async (object, conditions) => {
        const own = object.where?.trim();
        const where = [...(own ? [`(${own})`] : []), ...conditions].join(' AND ');
        const { read } = counted.get(object.objectApiName) ?? {};
        return countSource(config.sourceOrgId, { ...object, where }, { ...read, narrowed: true });
      },
      ...(describeTargetFields ? { describe: describeTargetFields } : {}),
      sourceFields: (name) => this.sourceFieldNames(name),
      ...(queryTargetRows
        ? {
            queryTarget: async (soql) => (await queryTargetRows(soql)) as Record<string, unknown>[],
          }
        : {}),
      ...(gateReads
        ? {
            read: (object) => this.readAtTheGate(config, object, gateReads),
            among: async (object, ids) => {
              const held = gateReads.get(object.objectApiName);
              if (!held) return this.rowsAmong(config, object, ids);
              const wanted = new Set(ids.map(idKeyOf));
              return held.filter(({ Id: id }) => typeof id === 'string' && wanted.has(idKeyOf(id)));
            },
          }
        : {}),
    });
  }

  /**
   * The source records an earlier run of a saved configuration copied that
   * each insert of this run reads, whose copy is still in the target: left
   * as they are, as Forge links a record a run it retries wrote.
   *
   * Every re-run inserted every record again — Run again, a schedule, a saved
   * configuration run a second time — and the configuration's pairs of source
   * and target records (`idMap`) were read only to point lookups at earlier
   * copies. A copy deleted from the target since stands for nothing: its
   * record is inserted again. An upsert matches on its key, and an update or
   * a delete on the record's id; only an insert is told apart.
   *
   * @param earlier - The pairs earlier runs of the configuration kept, by the
   *   first fifteen characters of each source id.
   */
  private async alreadyCopiedOf(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    earlier: ReadonlyMap<string, string> | undefined,
  ): Promise<AlreadyCopied> {
    const copied = new Map<string, Set<string>>();
    const readIds = this.deps.readSourceIds;
    const find = this.deps.findInTarget;
    if (!earlier || earlier.size === 0 || !readIds || !find) return copied;
    for (const objectConfig of objects) {
      if (objectConfig.operation !== 'insert') continue;
      if (this.deps.signal?.aborted) break;
      /** The copy each source record the read returns has, by its source id's key. */
      const copies = new Map<string, string>();
      for (const id of await readIds(objectConfig)) {
        const copy = earlier.get(idKeyOf(id));
        if (copy !== undefined) copies.set(idKeyOf(id), copy);
      }
      if (copies.size === 0) continue;
      // Asked of the target by id: an id read back is compared by its
      // first fifteen characters, as the configuration's pairs keep them.
      const held = await find(config.targetOrgId, objectConfig, 'Id', [
        ...new Set(copies.values()),
      ]);
      const standing = new Set([...held.keys()].map((key) => key.slice(0, 15)));
      const left = new Set<string>();
      for (const [source, copy] of copies) {
        if (standing.has(copy.slice(0, 15).toLowerCase())) left.add(source);
      }
      if (left.size > 0) copied.set(objectConfig.objectApiName, left);
    }
    return copied;
  }

  /**
   * `copied`, less what went as the run tied emails an earlier run copied: the
   * tasks the platform deleted and none stands for, which their turn writes
   * again, and the relations of the ones another stands for, deleted with them.
   */
  private async copiedLessTheTasksGone(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    earlier: ReadonlyMap<string, string> | undefined,
    copied: AlreadyCopied,
    { lost, moved, tasks }: Pick<SyncLateTiesSettled, 'lost' | 'moved'> & { tasks: string },
  ): Promise<AlreadyCopied> {
    const less = new Map(copied);
    const left = copied.get(tasks);
    if (left && lost.length > 0) {
      const gone = new Set(lost.map(idKeyOf));
      less.set(tasks, new Set([...left].filter((id) => !gone.has(id))));
    }
    if (!moved) return less;
    for (const object of objects) {
      const name = object.objectApiName;
      if (name !== TASK_RELATION || !less.has(name)) continue;
      const again = await this.alreadyCopiedOf(config, [object], earlier).catch(() => undefined);
      if (again) less.set(name, again.get(name) ?? new Set());
    }
    return less;
  }

  /**
   * The objects in the order the run writes them (`syncWriteOrder`): the
   * parents a lookup of an object names before it, read from the target's
   * describe of each; and, from the same describes, the objects the target
   * will take no record of as the run writes them (`targetAccessOf`), which
   * the run holds to its gate before its first write. An object whose
   * describe fails keeps its place, ordered without its lookups.
   *
   * `typed` names the objects, of those the run creates records of, whose
   * target has a record type besides Master: a record created there without
   * one gets the type the target gives the user the run writes as, which the
   * run reads back once written.
   */
  private async writeOrderOf(objects: readonly SyncObjectConfig[]): Promise<{
    ordered: SyncObjectConfig[];
    order?: SyncWriteOrder;
    refused: ReadonlyMap<string, TargetRefusal>;
    typed: ReadonlySet<string>;
    /** Per object, the lookups its write carries, from the target's describe. */
    lookups: ReadonlyMap<string, readonly WriteLookup[]>;
    /** Per object it writes, what the keeper of what it writes over names its records by. */
    keys: ReadonlyMap<string, OverwriteKeyShape>;
    /** Per object, how the run reads what its records keep of the fields set only at creation. */
    createOnly: ReadonlyMap<string, 'each' | 'refused'>;
  }> {
    const describe = this.deps.describeTargetFields;
    const refused = new Map<string, TargetRefusal>();
    const typed = new Set<string>();
    const keys = new Map<string, OverwriteKeyShape>();
    const createOnly = new Map<string, 'each' | 'refused'>();
    if (!describe) {
      return {
        ordered: [...objects].sort((a, b) => a.insertOrder - b.insertOrder),
        refused,
        typed,
        lookups: new Map(),
        keys,
        createOnly,
      };
    }
    const lookups = new Map<string, WriteLookup[]>();
    /** Whether the target has person accounts, whose contact comes with the account. */
    let personAccounts = false;
    /** The objects as the run writes them, each upsert's key as the target names it. */
    const written: SyncObjectConfig[] = [];
    for (const objectConfig of objects) {
      if (objectConfig.operation === 'delete') {
        written.push(objectConfig);
        continue;
      }
      const keyed = syncMatchKeyOf(objectConfig);
      const access = await targetAccessOf(
        describe,
        objectConfig.objectApiName,
        objectConfig.operation,
        objectConfig.externalIdField,
        keyed ? { fields: keyed, excluded: objectConfig.excludedFields } : undefined,
      );
      if ('refused' in access) refused.set(objectConfig.objectApiName, access.refused);
      // The fields an SFDMU import's query selects alone, when it names them:
      // see `withFieldsOfItsQuery`. Its lookups are those it carries then.
      const asWritten =
        'target' in access && access.target
          ? withFieldsOfItsQuery(withKeyAsTargetNamesIt(objectConfig, access.target), access.target)
          : objectConfig;
      written.push(asWritten);
      // What the keeper of what it writes over reads its records by: an
      // update's, an upsert's, and the contact roles' and the relations' the
      // platform wrote, which the run updates with the fields its rows hold.
      // Nothing of an
      // object the target takes none of.
      if (
        !('refused' in access) &&
        (asWritten.operation === 'update' ||
          asWritten.operation === 'upsert' ||
          asWritten.objectApiName === OPPORTUNITY_CONTACT_ROLE ||
          mayMeetDirectRelations(asWritten))
      ) {
        // A record a key of fields finds is written over by its id.
        keys.set(
          objectConfig.objectApiName,
          overwriteKeyOf(
            asWritten.operation === 'upsert' && !keyed ? (asWritten.externalIdField ?? 'Id') : 'Id',
            'target' in access ? access.target : undefined,
          ),
        );
      }
      if ('target' in access && access.target) {
        const read = this.deps.queryTargetRows && createOnlyReadOf(asWritten, access.target);
        if (read) createOnly.set(objectConfig.objectApiName, read);
        if (access.target.personAccounts) personAccounts = true;
        lookups.set(objectConfig.objectApiName, lookupsOf(asWritten, access.target));
        if (
          createsRecords(objectConfig.operation) &&
          (access.target.recordTypes ?? []).some((type) => !type.master)
        ) {
          typed.add(objectConfig.objectApiName);
        }
      }
    }
    return {
      ...orderSyncObjects(written, lookups, { personAccounts }),
      refused,
      typed,
      lookups,
      keys,
      createOnly,
    };
  }

  /**
   * The rows of the objects after one the target takes none of that the run
   * would hold back (`heldBackOf`), each object read as the run reads it —
   * from its watermark on a delta configuration —, those an earlier run
   * copied left out, as the run leaves them, and the standard price book
   * matched as the run matches it; with what the run matches to a record of
   * the target rather than writes, among the price books and the prices it
   * creates (`HeldBackInput.matched`). Nothing is read when no object is left
   * out and the run creates no price book nor price.
   *
   * @param standardPricebooks - Both orgs' standard price books, the read the
   *   run itself goes on with.
   * @param currencies - Both orgs' currencies, the read the run goes on with.
   * @param gateReads - Receives what it read of each object, for the object's
   *   own read to take ({@link GateReads}).
   */
  private async heldBackOfRun(
    config: SyncConfig,
    ordered: readonly SyncObjectConfig[],
    unwritable: ReadonlyMap<string, TargetRefusal>,
    lookups: ReadonlyMap<string, readonly WriteLookup[]>,
    load: DeltaRun | undefined,
    earlier: ReadonlyMap<string, string> | undefined,
    copied: AlreadyCopied,
    standardPricebooks: () => Promise<StandardPricebooks | undefined>,
    currencies: () => Promise<RunCurrencies | undefined>,
    gateReads?: GateReads,
  ): Promise<CountedApart> {
    const matched = new Map<string, number>();
    const priced = ordered.some(
      (object) =>
        createsRecords(object.operation) &&
        (object.objectApiName === PRICEBOOK_OBJECT ||
          object.objectApiName === PRICEBOOK_ENTRY_OBJECT),
    );
    if (unwritable.size === 0 && !priced) return { heldBack: new Map(), matched };
    const heldBack = await heldBackOf({
      ordered,
      lookups,
      leftOut: new Set(unwritable.keys()),
      ...(earlier ? { earlier } : {}),
      copied,
      standardPricebooks,
      currencies,
      matched,
      read: async (objectConfig) => {
        const plan = load === undefined ? null : await this.planOf(config, objectConfig, load);
        if (plan?.read === 'delta') {
          return this.deps.querySource(config.sourceOrgId, objectConfig, {
            changedSince: changedSinceLiteral(plan.since, plan.readAt),
          });
        }
        const records = await this.deps.querySource(config.sourceOrgId, objectConfig);
        gateReads?.set(objectConfig.objectApiName, records);
        return records;
      },
    });
    return { heldBack, matched };
  }

  /**
   * Of the contact roles a run's gate counts, those the run links to the one
   * the platform writes itself as it takes an opportunity the run creates,
   * for the contact it goes in with (`rolesWrittenWithTheirOpportunity`):
   * told before anything is written, from the rows the run then takes
   * (`GateReads`). An opportunity an insert creates — not one an earlier run
   * copied — sent with its `ContactId`, of a contact the run writes before it
   * or one an earlier run wrote, and of it the role of that contact, the
   * primary one first (`rolesThePlatformWrites`).
   *
   * Counted from the source alone, the gate said "up to 1" of a role it
   * counted to write, which the run linked. One the target refuses its
   * opportunity or its contact goes in with neither, as its opportunity is
   * refused, and the run writes no more than the gate said. Undefined where
   * the rows cannot tell — the gate reads nothing on a delta configuration, an
   * upsert may update the opportunity, a mapping or a rule may change what it
   * sends, an object is left out or holds rows back — and the gate says how
   * many at most, counted in.
   *
   * @param earlier - What earlier runs of the configuration wrote, by source id.
   * @param gateReads - Receives what it reads of each object, for the object's
   *   own read to take ({@link GateReads}).
   */
  private async rolesLinkedAtTheGate(
    config: SyncConfig,
    ordered: readonly SyncObjectConfig[],
    unwritable: ReadonlyMap<string, TargetRefusal>,
    heldBack: ReadonlyMap<string, SyncHeldBackObject>,
    copied: AlreadyCopied,
    earlier: ReadonlyMap<string, string> | undefined,
    gateReads: GateReads | undefined,
  ): Promise<number | undefined> {
    const named = (name: string): SyncObjectConfig | undefined =>
      ordered.find((object) => object.objectApiName === name);
    const opportunity = named(OPPORTUNITY);
    const roles = named(OPPORTUNITY_CONTACT_ROLE);
    if (!opportunity || !roles || !createsRecords(roles.operation)) return undefined;
    // Not looked up in the target, every role goes as read.
    if (!this.deps.queryTargetRows) return 0;
    if (opportunity.excludedFields.includes(CONTACT_FIELD)) return 0;
    if (!gateReads || opportunity.operation !== 'insert') return undefined;
    const sendsAsRead = (object: SyncObjectConfig): boolean =>
      object.fieldMappings.length === 0 &&
      object.addOnFields.length === 0 &&
      object.transformRules.length === 0;
    if (!sendsAsRead(opportunity) || !sendsAsRead(roles)) return undefined;
    const kept = [OPPORTUNITY, OPPORTUNITY_CONTACT_ROLE, CONTACT];
    if (kept.some((name) => unwritable.has(name) || heldBack.has(name))) return undefined;
    const described = await this.deps.describeTargetFields?.(OPPORTUNITY).catch(() => undefined);
    if (!described) return undefined;
    if (!described.creatable.has(CONTACT_FIELD)) return 0;
    const rowsOf = (object: SyncObjectConfig): Promise<Record<string, unknown>[]> =>
      this.readAtTheGate(config, object, gateReads);
    const idOf = (row: Record<string, unknown>): string | undefined =>
      typeof row['Id'] === 'string' && row['Id'] !== '' ? row['Id'] : undefined;
    try {
      // The contacts in the target as each opportunity goes in: those an
      // earlier run wrote, and those the run creates before it.
      const inTheTarget = new Set([...(earlier?.keys() ?? [])].map(idKeyOf));
      const contact = named(CONTACT);
      if (
        contact &&
        createsRecords(contact.operation) &&
        ordered.indexOf(contact) < ordered.indexOf(opportunity)
      ) {
        for (const row of await rowsOf(contact)) {
          const id = idOf(row);
          if (id) inTheTarget.add(idKeyOf(id));
        }
      }
      const copiedOf = (name: string): ReadonlySet<string> => copied.get(name) ?? new Set();
      /** The contact each opportunity the run creates goes in with, by the opportunity's key. */
      const sentWith = new Map<string, string>();
      for (const row of await rowsOf(opportunity)) {
        const id = idOf(row);
        const sent = row[CONTACT_FIELD];
        if (!id || typeof sent !== 'string' || sent === '') continue;
        if (copiedOf(OPPORTUNITY).has(idKeyOf(id)) || !inTheTarget.has(idKeyOf(sent))) continue;
        sentWith.set(idKeyOf(id), sent);
      }
      if (sentWith.size === 0) return 0;
      const rows = (await rowsOf(roles)).filter((row) => {
        const id = idOf(row);
        return id !== undefined && !copiedOf(OPPORTUNITY_CONTACT_ROLE).has(idKeyOf(id));
      });
      return rolesThePlatformWrites(rows, (one) => sentWith.get(idKeyOf(one))).length;
    } catch {
      // A read that fails is the run's to meet at that object: here, the
      // gate says how many at most.
      return undefined;
    }
  }

  /** An object's rows as its own read then takes them ({@link GateReads}), read once. */
  private async readAtTheGate(
    config: SyncConfig,
    object: SyncObjectConfig,
    gateReads: GateReads,
  ): Promise<Record<string, unknown>[]> {
    const held = gateReads.get(object.objectApiName);
    if (held) return held;
    const records = await this.deps.querySource(config.sourceOrgId, object);
    gateReads.set(object.objectApiName, records);
    return records;
  }

  /**
   * Of the relations between contacts and accounts a run's gate counts,
   * those the run takes the platform's for ({@link directRelationsAtTheGate}),
   * told as {@link rolesLinkedAtTheGate} tells the roles.
   */
  private async relationsLinkedAtTheGate(
    config: SyncConfig,
    ordered: readonly SyncObjectConfig[],
    leftOut: (objectApiName: string) => boolean,
    copied: AlreadyCopied,
    earlier: ReadonlyMap<string, string> | undefined,
    gateReads: GateReads | undefined,
  ): Promise<number | undefined> {
    // Not looked up in the target, every relation goes as read.
    if (!this.deps.queryTargetRows) return 0;
    return directRelationsAtTheGate({
      ordered,
      leftOut,
      copied: (name) => copied.get(name),
      ...(earlier ? { earlier } : {}),
      takesAccount: async () =>
        (await this.deps.describeTargetFields?.(CONTACT).catch(() => undefined))?.creatable.has(
          ACCOUNT_FIELD,
        ),
      ...(gateReads ? { read: (object) => this.readAtTheGate(config, object, gateReads) } : {}),
    });
  }

  /** What asks the target for the prices it holds; absent without a statement over it. */
  private pricesHeldOfRun(): PricesHeld | undefined {
    const { queryTargetRows: query, runningUser } = this.deps;
    return query ? new PricesHeld(query, runningUser) : undefined;
  }

  /**
   * Of the prices a run's gate counts, those the run links to one the target
   * holds ({@link pricesLinkedAtTheGate}), told as
   * {@link rolesLinkedAtTheGate} tells the roles.
   */
  private async pricesLinkedAtTheGate(
    config: SyncConfig,
    ordered: readonly SyncObjectConfig[],
    leftOut: (objectApiName: string) => boolean,
    copied: AlreadyCopied,
    earlier: ReadonlyMap<string, string> | undefined,
    gateReads: GateReads | undefined,
    standardPricebooks: () => Promise<StandardPricebooks | undefined>,
    currencies: CurrenciesOnce,
    held = this.pricesHeldOfRun(),
  ): Promise<number | undefined> {
    const describe = this.deps.describeTargetFields;
    // Not looked up in the target, a price it holds is refused, and not linked.
    if (!held || !describe) return undefined;
    const matchKeys = this.matchKeysOfRun();
    return pricesLinkedAtTheGate({
      ordered,
      leftOut,
      copied: (name) => copied.get(name),
      ...(earlier ? { earlier } : {}),
      standardPricebooks,
      currencies,
      describe,
      ...(gateReads ? { read: (object) => this.readAtTheGate(config, object, gateReads) } : {}),
      ...(matchKeys ? { matchKeys } : {}),
      held,
    });
  }

  /**
   * The contacts of person accounts a run's gate counted that the run ties to
   * those of their accounts ({@link personContactsAtTheGate}), and the
   * accounts it may update with what they hold.
   */
  private async personContactsCounted(
    ordered: readonly SyncObjectConfig[],
    counted: ReadonlyMap<string, { rows: number; personAccounts?: number }>,
    copied: AlreadyCopied,
    load: DeltaRun | undefined,
  ): Promise<PersonContactsCounted | undefined> {
    const contact = ordered.find(isContact);
    const persons = contact ? (counted.get(contact.objectApiName)?.personAccounts ?? 0) : 0;
    if (!contact || persons === 0) return undefined;
    const left = copied.get(contact.objectApiName);
    const only = `${PERSON_ACCOUNT_FLAG} = true`;
    return personContactsAtTheGate({
      contact,
      account: accountWrittenBy(ordered),
      target: await this.deps.describeTargetFields?.(ACCOUNT).catch(() => undefined),
      persons,
      copied: async () => {
        if (!left || left.size === 0 || !this.deps.readSourceIds) return 0;
        const ids = await this.deps.readSourceIds({
          ...contact,
          where: contact.where ? `${only} AND (${contact.where})` : only,
        });
        return ids.filter((id) => left.has(idKeyOf(id))).length;
      },
      wholeAccounts: load === undefined,
      sourceFields: (name) => this.sourceFieldNames(name),
    });
  }

  /** The fields the source's user reads of an object; undefined where the source does not say. */
  private async sourceFieldNames(objectApiName: string): Promise<readonly string[] | undefined> {
    const described = await this.deps.sourceFields?.(objectApiName).catch(() => undefined);
    return described?.fields.map(({ name }) => name);
  }

  /** Check whether grappe mode should activate based on the counted records and config. */
  private isGrappeActive(totalRecords: number | undefined): boolean {
    const config = this.deps.grappeConfig;
    return !!(
      config?.enabled &&
      totalRecords !== undefined &&
      totalRecords >= config.autoActivateThreshold
    );
  }

  /**
   * What anonymizes the rows of a run of `config`, when it anonymizes: in the
   * mode everything, or as the configuration asks. The salt and the source's
   * classification of the objects are read here, once for the run.
   */
  private async anonymizerOf(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    earlierKeys: EarlierKeys | undefined,
  ): Promise<SyncRunAnonymizer | undefined> {
    if (!syncAnonymizes(config, this.deps.anonymization?.mode)) return undefined;
    const anonymizer = await SyncRunAnonymizer.begin(
      this.deps.anonymization,
      objects.map((object) => object.objectApiName),
    );
    if (earlierKeys) anonymizer.keepMatchedBefore(await earlierKeys.matchedBefore(objects));
    return anonymizer;
  }

  /**
   * Why a run is refused before its first write: an upsert that would find
   * none of the copies an earlier run made, which that run wrote with the key
   * anonymized or made unreachable (`EarlierKeys`). The rows are read as the
   * run reads them, for the objects the runs' files say so of alone: none, for
   * a configuration whose key did not change.
   */
  private async keysLost(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    deltaLoad: DeltaRun | undefined,
    earlierKeys: EarlierKeys | undefined,
  ): Promise<string | undefined> {
    const refusals: string[] = [];
    for (const object of objects) {
      const describe = async () => this.deps.describeTargetFields?.(object.objectApiName);
      if (this.deps.signal?.aborted) continue;
      if (!(await earlierKeys?.rewroteKeyOf(object, describe))) continue;
      const { plan } = await this.readPlan(config, object, deltaLoad);
      const changedSince =
        plan?.read === 'delta' ? changedSinceLiteral(plan.since, plan.readAt) : undefined;
      const { unsettled, sources } = await this.prepare(
        config,
        object,
        new RowsLeftToThePlatform(),
        plan ? { changedSince, rows: 0, cut: false } : undefined,
      );
      const refusal = await earlierKeys?.refusalOf(object, unsettled, sources, describe);
      if (refusal !== undefined) refusals.push(refusal);
    }
    return refusals.length > 0 ? `${refusals.join(' ')} Nothing was written.` : undefined;
  }

  /** What the runs kept before one of `config` say of the fields it matches on. */
  private earlierKeysOf(config: SyncConfig): EarlierKeys | undefined {
    const { earlierRuns: runs, queryTargetRows: query } = this.deps;
    const cancelled = (): boolean => this.deps.signal?.aborted === true;
    return runs && query ? new EarlierKeys(config, { runs, query, cancelled }) : undefined;
  }

  /**
   * What the names the texts of a run that anonymizes are read for come from
   * (`syncNames`): read with its first rows to write, a text going in before
   * the record it names is read.
   */
  private namesOf(
    anonymizer: SyncRunAnonymizer | undefined,
    objects: readonly SyncObjectConfig[],
  ): void {
    anonymizer?.namesOf(
      objects,
      async (name) => (await this.deps.describeTargetFields?.(name)) ?? null,
      () => this.deps.signal?.aborted === true,
    );
  }

  /**
   * What the run would do, object by object, without writing anything.
   *
   * Each object is read, mapped and settled exactly as {@link execute} reads
   * it, in the same order; then, where the run would write, the target is
   * asked whether it holds the key each record would be written on. Nothing
   * is handed to the writer. A read that fails stops the simulation at that
   * object, where it would stop the run; a cancel stops it before its next
   * object, with the objects it reached.
   */
  async simulate(config: SyncConfig): Promise<SyncSimulationResult> {
    const askedAt = Date.now();
    try {
      const related = await this.relatedOf(config);
      if (related) return await new SyncOrchestrator(this.deps, related).simulate(config);
    } catch (err: unknown) {
      if (!(err instanceof SyncRunFailure)) throw err;
      return {
        configId: config.id,
        operationId: `sync-simulation-${askedAt}`,
        direction: config.direction,
        conflictStrategy: config.conflictStrategy,
        objects: [],
        duration: Date.now() - askedAt,
        timestamp: new Date().toISOString(),
        error: err.message,
      };
    }
    const fieldless = fieldlessRefusalOf(config);
    if (fieldless !== undefined) throw new Error(fieldless);
    const unreadable = unreadablePatternRefusalOf(config);
    if (unreadable !== undefined) throw new Error(unreadable);
    const startTime = Date.now();
    const objects: SyncObjectSimulation[] = [];
    // Asked before the first read: what that run writes meanwhile is, or is
    // not, in what the simulation finds in the target.
    const runningNow = this.deps.runLock?.goingOn?.(config);
    // In the order the run writes them, said with the simulation.
    const {
      ordered,
      order: writeOrder,
      refused,
      typed,
      lookups,
      keys,
      createOnly,
    } = await this.writeOrderOf(config.objects);
    let filePlan: SyncFilePlan | undefined;
    let writeCheck: SyncWriteCheck | undefined;
    let writeCheckUnread: string | undefined;
    /** What was found of the objects a run matches and never writes. */
    let matched: MatchedParents | undefined;
    // What the simulation cannot evaluate, said beside what it predicts: the
    // target's validation rules on each object the run writes. Run against a
    // real target, a simulation predicted 652 accounts written and the run
    // wrote 21, the rest refused by rules on the running user's profile and
    // on company registration numbers.
    const validation = await this.validationRulesOf(ordered);
    /** What a run would anonymize, once the simulation has read what it reads. */
    const anonymized: { by?: SyncRunAnonymizer } = {};
    const answer = (ending: Partial<SyncSimulationResult> = {}): SyncSimulationResult => ({
      configId: config.id,
      operationId: `sync-simulation-${startTime}`,
      direction: config.direction,
      conflictStrategy: config.conflictStrategy,
      objects,
      duration: Date.now() - startTime,
      timestamp: new Date().toISOString(),
      ...(runningNow ? { runningNow } : {}),
      ...(filePlan ? { files: filePlan.storage } : {}),
      ...(anonymized.by ? { anonymization: anonymized.by.report(false) } : {}),
      ...(validation.unread !== undefined ? { validationRulesUnread: validation.unread } : {}),
      ...(writeOrder ? { writeOrder } : {}),
      ...(writeCheck ? { writeCheck } : {}),
      ...(writeCheckUnread !== undefined ? { writeCheckUnread } : {}),
      ...(matched && matched.outcomes.length > 0 ? { matched: matched.outcomes } : {}),
      ...(this.related ? { related: this.related.outcomes } : {}),
      ...ending,
    });

    // The rows anonymized as the run anonymizes them, which a bidirectional
    // configuration compares with the target's: said once the simulation
    // reads its objects.
    const earlierKeys = this.earlierKeysOf(config);
    const anonymizer = await this.anonymizerOf(config, ordered, earlierKeys);
    const unread = anonymizer && syncClassificationRefusal(config, anonymizer);
    if (unread !== undefined) return answer({ error: unread, errorCode: CLASSIFICATION_UNREAD });
    // What reads the target for the keys of the objects matched on fields,
    // as the run reads it.
    const matchKeys = this.matchKeysOfRun();
    // A simulation reads the watermarks a run would read, against what it
    // anonymizes with, and records none.
    const deltaLoad = await this.deltaLoadOf(config, anonymizer);
    // And finds the files a run would copy, as the run finds them before its
    // first write; what refuses the run stops the simulation there.
    try {
      filePlan = await this.planFiles(config, ordered, deltaLoad);
    } catch (err: unknown) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      return answer({
        error: err instanceof Error ? err.message : String(err),
        // The code the run is refused with, for a dry run to name it.
        ...(err instanceof SyncFilesRefusedError ? { errorCode: err.code } : {}),
      });
    }
    // What the run would write and refuse, object by object: the rows under
    // a record it would refuse are held back as the run holds them, record
    // types are mapped as the run maps them, from the same read, and a lookup
    // at a record an earlier run wrote names its copy, as the run names it.
    let earlier = await this.earlierLinks(config);
    // Refused by the run, as the run refuses it: an insert that cannot tell
    // what earlier runs copied would copy it a second time.
    const inserts = ordered.filter((o) => o.operation === 'insert');
    if (earlier.unread !== undefined && inserts.length > 0) {
      return answer({
        error: earlierUnreadRefusal(earlier.unread, inserts),
        errorCode: SYNC_EARLIER_UNREAD,
      });
    }
    const open = await earlierRunOpenOf(this.deps.earlierRuns, config, inserts, earlier.links);
    if (open.unread !== undefined) {
      return answer({
        error: earlierUnreadRefusal(open.unread, inserts),
        errorCode: SYNC_EARLIER_UNREAD,
      });
    }
    if (open.refusal !== undefined) {
      return answer({ error: open.refusal, errorCode: SYNC_EARLIER_RUN_OPEN });
    }
    try {
      const lost = await this.keysLost(config, ordered, deltaLoad, earlierKeys);
      if (lost !== undefined) return answer({ error: lost, errorCode: SYNC_KEY_ANONYMIZED });
    } catch (err: unknown) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      return answer({ error: err instanceof Error ? err.message : String(err) });
    }
    try {
      matched = await this.matchedParentsOf(config, ordered, lookups);
    } catch (err: unknown) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      return answer({ error: err instanceof Error ? err.message : String(err) });
    }
    earlier.links = linksWithMatched(earlier.links, matched);
    // The records an earlier run copied, which the run leaves as they are,
    // and what it writes, counted and measured as its gate measures them.
    let copied: AlreadyCopied;
    try {
      copied = await this.alreadyCopiedOf(config, ordered, earlier.links);
    } catch (err: unknown) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      return answer({ error: err instanceof Error ? err.message : String(err) });
    }
    ({ earlier } = await this.personLookupsOwed(config, ordered, earlier, deltaLoad));
    const gate = this.deps.writeGate;
    const standardPricebooks = this.standardPricebooksOnce();
    const currencies = this.currenciesOnce();
    // What the gate reads of an object, which the simulation then takes, as the run does.
    const gateReads: GateReads | undefined = deltaLoad === undefined ? new Map() : undefined;
    const pricesHeld = this.pricesHeldOfRun();
    const counts = gate ? await this.countRun(config, ordered, deltaLoad, true) : undefined;
    if (gate && counts && 'unread' in counts) {
      writeCheckUnread = `${counts.unread}${heavyReadAdvice(counts.unread)}`;
    }
    if (gate && counts && 'counted' in counts) {
      try {
        // With the requests a run sends to read back the record types the
        // target gave, the rows the objects left out hold back and those the
        // run matches rather than writes, as its gate counts them.
        const apart = await this.heldBackOfRun(
          config,
          ordered,
          refused,
          lookups,
          deltaLoad,
          earlier.links,
          copied,
          standardPricebooks,
          currencies,
          gateReads,
        );
        writeCheck = await gate.measure(
          await this.withOwedLookups(
            countedWriteOf(
              ordered,
              counts.counted,
              copied,
              refused,
              this.deps.queryTargetRows ? typed : new Set<string>(),
              apart.heldBack,
              apart.matched,
              earlier.linked,
              await this.rolesLinkedAtTheGate(
                config,
                ordered,
                refused,
                apart.heldBack,
                copied,
                earlier.links,
                gateReads,
              ),
              // What the run would send past its gate, which a dry run prices
              // as the run: the describes read again under a lease are its
              // own, whether or not the simulation was given a way to; and the
              // updates that set the lookups its rows wait for.
              {
                keys,
                createOnly,
                typed,
                lookups,
                relationsLinked: await this.relationsLinkedAtTheGate(
                  config,
                  ordered,
                  (name) => refused.has(name) || apart.heldBack.has(name),
                  copied,
                  earlier.links,
                  gateReads,
                ),
                pricesLinked: await this.pricesLinkedAtTheGate(
                  config,
                  ordered,
                  (name) => refused.has(name) || apart.heldBack.has(name),
                  copied,
                  earlier.links,
                  gateReads,
                  standardPricebooks,
                  currencies,
                  pricesHeld,
                ),
                persons: await this.personContactsCounted(
                  ordered,
                  counts.counted,
                  copied,
                  deltaLoad,
                ),
                later: laterInCycles(writeOrder),
                asks: this.deps.queryTargetRows !== undefined,
                dates:
                  OwnWritesOfRun.of(config, this.deps.ownWrites, this.deps.queryTargetRows) !==
                  undefined,
                ...(filePlan ? { files: plannedFileRequests(filePlan, earlier.links) } : {}),
                ...(earlier.links ? { earlier: earlier.links } : {}),
                carriesDeletions: this.carriesDeletions(config, ordered, deltaLoad),
                notSent: await this.rowsNotSentOf(
                  config,
                  ordered,
                  counts.counted,
                  refused,
                  copied,
                  earlier.links,
                  gateReads,
                ),
              },
            ),
            copied,
            earlier,
            lookups,
            this.readsEveryContact(ordered, deltaLoad),
            currencies,
          ),
        );
      } catch (err: unknown) {
        writeCheckUnread = err instanceof Error ? err.message : String(err);
      }
    }
    this.namesOf(anonymizer, ordered);
    if (anonymizer) anonymized.by = anonymizer;
    const links = linksBegunWith(earlier);
    const emailTasks = SyncEmailTasks.of(ordered, earlier.links);
    const run: RunContext = {
      links,
      leftOut: rowsLeftOutOf(ordered),
      earlierLinked: earlier.copies,
      recordTypes: this.recordTypesOnce(),
      currencies,
      currencyChangesById: new Map<string, CurrencyChange>(),
      standardPricebooks,
      later: laterInCycles(writeOrder),
      ...(gateReads ? { gateReads } : {}),
      ...(anonymizer ? { anonymizer } : {}),
      ...(matchKeys ? { matchKeys } : {}),
      ...(this.deps.queryTargetRows
        ? { stoodFor: new RecordsStoodFor(this.deps.queryTargetRows) }
        : {}),
      ...(pricesHeld ? { pricesHeld } : {}),
      emailsAsSent: new EmailsAsSent(),
      ...(config.propagateDeletes === true ? { deletions: new DeletionsSimulated() } : {}),
      account: accountWrittenBy(ordered),
      ...(emailTasks
        ? {
            emailTasks,
            // Written before the emails that name them, and counted at their own turn.
            writeTasksFirst: async (ids: readonly string[]) => {
              for (const { Id: id } of await this.rowsAmong(config, emailTasks.tasks, ids)) {
                if (typeof id === 'string') links.noteWritten(id, id);
              }
            },
          }
        : {}),
    };
    for (const [index, objectConfig] of ordered.entries()) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      this.deps.onSimulationProgress?.(index, ordered.length, objectConfig.objectApiName);
      try {
        const simulated = await this.simulateObject(
          config,
          objectConfig,
          deltaLoad,
          run,
          copied.get(objectConfig.objectApiName),
          refused.get(objectConfig.objectApiName),
        );
        const files = filePlan?.objects.get(objectConfig.objectApiName);
        const readRules = validation.byObject.get(objectConfig.objectApiName) ?? [];
        const { rules, onChange } = rulesFor(
          objectConfig.operation,
          readRules,
          await this.unreachableFieldsOf(config, objectConfig, readRules),
        );
        const notes = [
          ...simulated.notes,
          ...(files?.notes ?? []),
          ...(onChange.length > 0 ? [changeOnlyRulesNote(onChange)] : []),
        ];
        objects.push({
          ...simulated,
          ...(files ? { files: files.outcome } : {}),
          notes,
          ...(rules.length > 0 ? { validationRules: rules } : {}),
        });
      } catch (err: unknown) {
        // A lookup the cancel cut short is the cancel, not an error of the read.
        if (this.deps.signal?.aborted) return answer({ cancelled: true });
        return answer({
          error: err instanceof Error ? err.message : String(err),
          failedObject: objectConfig.objectApiName,
        });
      }
    }
    // The deletions the run would keep, for what hangs from them there.
    try {
      if (run.deletions) await this.simulateKept(objects, ordered, run.deletions, run.links);
    } catch (err: unknown) {
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      return answer({ error: err instanceof Error ? err.message : String(err) });
    }
    // What earlier runs left owed on records they created, as a run would
    // set it once its writes are through: read in the target, written never.
    if (earlier.owed && earlier.owed.size > 0) {
      const query = this.deps.queryTargetRows;
      await this.tiePersonContacts(parentsOwed(earlier.owed), run.links, true);
      const would = await simulateOwedLookups({
        owed: earlier.owed,
        objects: ordered.filter((object) => !refused.has(object.objectApiName)),
        links: run.links,
        ...(query ? { query } : {}),
        ...(this.deps.signal ? { signal: this.deps.signal } : {}),
      });
      if (this.deps.signal?.aborted) return answer({ cancelled: true });
      for (const { objectApiName, set, held, gone, kept, fields } of would) {
        const at = objects.findIndex((object) => object.objectApiName === objectApiName);
        if (at < 0) continue;
        const owed = { set, held, ...(gone !== undefined ? { gone } : {}), kept, fields };
        objects[at] = {
          ...objects[at],
          lookupsFromEarlierRuns: owed,
          notes: [...objects[at].notes, ...owedLookupsLines(owed, true)],
        };
      }
    }
    // A run's gate counts the source's rows before it reads one, so a
    // simulation measures what a run is measured by; it also knows what of
    // them the run holds back or the target refuses: "4 records to write"
    // said of a run that writes 2.
    if (writeCheck) {
      // The roles the gate told linked are measured with the objects it
      // counts, though none of them is left to write.
      const measured = new Set([
        ...writeCheck.objects.map((object) => object.objectApiName),
        ...((writeCheck.rolesLinked ?? 0) > 0 ? [OPPORTUNITY_CONTACT_ROLE] : []),
        ...((writeCheck.relationsLinked ?? 0) > 0 ? [ACCOUNT_CONTACT_RELATION] : []),
        ...((writeCheck.pricesLinked ?? 0) > 0 ? [PRICEBOOK_ENTRY_OBJECT] : []),
        ...((writeCheck.personContactsLinked ?? 0) > 0
          ? objects.filter(isContact).map((object) => object.objectApiName)
          : []),
        ...(emailTasks ? [emailTasks.tasks.objectApiName] : []),
        ...(writeCheck.leftToThePlatform ?? []).map(({ objectApiName }) => objectApiName),
      ]);
      const written = objects
        .filter((object) => measured.has(object.objectApiName))
        .reduce(
          (sum, object) =>
            sum +
            (object.operation === 'delete' ? object.delete : object.insert + object.update) +
            // Set by the run too, and in the gate's count.
            (writeCheck?.owedLookups !== undefined
              ? (object.lookupsFromEarlierRuns?.set ?? 0)
              : 0) +
            // The accounts it updates with what their contacts hold.
            (object.personContacts?.given ?? 0),
          0,
        );
      // The roles the platform writes with the opportunities, and the
      // relations it makes with the contacts, as the reading found them, out
      // of what the run writes and said apart, as the gate told them from the
      // rows — or counted in, where it could only say how many at most.
      const check: SyncWriteCheck = { ...writeCheck };
      delete check.rolesByThePlatform;
      delete check.rolesLinked;
      delete check.relationsByThePlatform;
      delete check.relationsLinked;
      delete check.tasksByThePlatform;
      delete check.emailsTiedLate;
      delete check.pricesLinked;
      delete check.personContactsLinked;
      delete check.personAccountsUpdated;
      delete check.leftToThePlatform;
      delete check.relationsMayBeUntied;
      const persons = objects.find((object) => isContact(object) && object.personContacts);
      const linkedPersons = persons?.personContacts?.records ?? 0;
      const accountsUpdated = persons?.personContacts?.given ?? 0;
      const linkedOf = (
        of: 'writtenByThePlatform' | 'directRelations' | 'pricesLinked',
        among: (name: string) => boolean = () => true,
      ): number =>
        objects
          .filter((object) => measured.has(object.objectApiName) && among(object.objectApiName))
          .reduce((sum, object) => sum + (object[of] ?? 0), 0);
      const tasksObject = emailTasks?.tasks.objectApiName;
      const linkedTasks = linkedOf('writtenByThePlatform', (name) => name === tasksObject);
      const linkedRoles = linkedOf('writtenByThePlatform', (name) => name !== tasksObject);
      const linkedRelations = linkedOf('directRelations');
      const tiedLate = objects.find((object) => object.emailsTiedLate)?.emailsTiedLate ?? 0;
      const linkedPrices = linkedOf('pricesLinked');
      // Counted from the source as the gate counted them, less what the
      // reading found linked rather than what the gate told.
      const toldApart = new Map([
        [OPPORTUNITY_CONTACT_ROLE, (writeCheck.rolesLinked ?? 0) - linkedRoles],
        [ACCOUNT_CONTACT_RELATION, (writeCheck.relationsLinked ?? 0) - linkedRelations],
        ...(tasksObject !== undefined ? ([[tasksObject, -linkedTasks]] as const) : []),
        [PRICEBOOK_ENTRY_OBJECT, (writeCheck.pricesLinked ?? 0) - linkedPrices],
        ...(persons || writeCheck.personContactsLinked !== undefined
          ? ([
              [
                objects.find(isContact)?.objectApiName ?? CONTACT,
                (writeCheck.personContactsLinked ?? 0) - linkedPersons,
              ],
              [
                run.account?.objectApiName ?? ACCOUNT,
                accountsUpdated - (writeCheck.personAccountsUpdated ?? 0),
              ],
            ] as const)
          : []),
      ]);
      // The rows it leaves to the platform, as the reading found them rather
      // than as the gate told them.
      const { heldBack: heldByTheGate = [], leftToThePlatform: leftByTheGate = [] } = writeCheck;
      const notSent = ordered.flatMap(({ objectApiName: name }) =>
        refused.has(name)
          ? []
          : lessHeldBack(
              run.leftOut?.counts(name) ?? [],
              heldByTheGate.find((o) => o.objectApiName === name)?.rows ?? 0,
            ),
      );
      for (const { objectApiName: name, rows } of [
        ...leftByTheGate,
        ...notSent.map(({ objectApiName, count }) => ({ objectApiName, rows: -count })),
      ]) {
        toldApart.set(name, (toldApart.get(name) ?? 0) + rows);
      }
      const total = [...toldApart.values()].reduce((sum, rows) => sum + rows, writeCheck.total);
      const notWritten = total - written;
      const counted = [
        ...check.objects,
        ...[...toldApart.keys()]
          .filter((name) => !check.objects.some((o) => o.objectApiName === name))
          .map((objectApiName) => ({ objectApiName, rows: 0 })),
      ];
      // None of what it counts written, it has nothing to write, as its lines
      // say: of 34 prices whose product and book name nothing the target
      // holds, its JSON said verdict "writes" and total 34 beside notWritten
      // 34, under "write gate: 0 record(s) to write". A question or a
      // refusal the run meets first stays said.
      const none = total > 0 && written === 0;
      writeCheck = {
        ...check,
        objects: counted
          .map((object) => {
            const apart = toldApart.get(object.objectApiName);
            return apart === undefined
              ? object
              : { ...object, rows: Math.max(0, object.rows + apart) };
          })
          .filter((object) => object.rows > 0),
        total,
        ...(linkedRoles > 0 ? { rolesLinked: linkedRoles } : {}),
        ...(linkedRelations > 0 ? { relationsLinked: linkedRelations } : {}),
        ...(linkedTasks > 0 ? { tasksLinked: linkedTasks } : {}),
        ...(tiedLate > 0 ? { emailsTiedLate: tiedLate } : {}),
        ...(linkedPrices > 0 ? { pricesLinked: linkedPrices } : {}),
        ...(linkedPersons > 0 ? { personContactsLinked: linkedPersons } : {}),
        ...(accountsUpdated > 0 ? { personAccountsUpdated: accountsUpdated } : {}),
        ...(notSent.length > 0 ? { leftToThePlatform: leftToThePlatformSaid(notSent) } : {}),
        ...(notWritten > 0 ? { notWritten } : {}),
        ...(none ? { total: 0 } : {}),
        ...(none && check.verdict === 'writes' ? { verdict: 'nothing' as const } : {}),
      };
    }
    return answer();
  }

  /**
   * The email and phone fields of an object the run makes unreachable before
   * it writes them, by the target's names (`contactPointFieldsOf`, as the
   * run's neutralizer finds them), the field it matches on left out as the
   * run leaves it: asked of the target only when a rule's formula was read,
   * and nothing for a configuration that keeps them as read, or a target that
   * would not describe the object.
   */
  private async unreachableFieldsOf(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    rules: readonly ReadRule[],
  ): Promise<Array<{ name: string; kind: 'email' | 'phone' }>> {
    const describe = this.deps.describeTargetFields;
    if (config.keepContactPoints === true || !describe) return [];
    if (!rules.some((rule) => rule.reads && rule.reads.length > 0)) return [];
    const target = await describe(objectConfig.objectApiName).catch(() => undefined);
    if (!target?.fields) return [];
    const match = new Set(
      syncMatchKeyOf(objectConfig) ??
        (objectConfig.externalIdField ? [objectConfig.externalIdField] : []),
    );
    return contactPointFieldsOf(target.fields.filter((field) => !match.has(field.name))).map(
      ({ name, kind }) => ({ name, kind }),
    );
  }

  /**
   * The target's active validation rules on the objects a run of `ordered`
   * writes, by object, or why the target would not list them. A run that
   * only deletes meets none: a validation rule is checked as a record is
   * saved.
   */
  private async validationRulesOf(ordered: readonly SyncObjectConfig[]): Promise<{
    byObject: ReadonlyMap<string, ReadRule[]>;
    unread?: string;
  }> {
    const read = this.deps.readValidationRules;
    const written = ordered.filter((o) => o.operation !== 'delete').map((o) => o.objectApiName);
    const byObject = new Map<string, ReadRule[]>();
    if (!read || written.length === 0) return { byObject };
    try {
      for (const { objectApiName, ...rule } of await read(written)) {
        byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), rule]);
      }
      return { byObject };
    } catch (err: unknown) {
      return { byObject, unread: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * One object's line of {@link simulate}. On a delta configuration the
   * object is read as the run would read it — from its watermark, or whole
   * for the same reason — and the deletions a run would carry are counted,
   * tied to their target records as a run ties them.
   *
   * The rows the write would hold back — a record type it cannot write, a
   * record under one the run would refuse — are held back from the same
   * preparation (`prepareSyncRows`), and the rows the target refuses for a
   * field of theirs it knows of (`refusedOnTheirFields`) are counted refused:
   * both are added to what the run would refuse, for the objects after.
   *
   * @param run - What the simulation found the run would write and refuse
   *   before this object, and both orgs' record types.
   * @param copied - The source records an earlier run copied, which the run
   *   leaves as they are, by the first fifteen characters of their id.
   * @param refusal - Why the target takes none of the object's records, when
   *   it takes none: every record read is counted refused, none written.
   */
  private async simulateObject(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    deltaLoad: DeltaRun | undefined,
    run: RunContext,
    copied?: ReadonlySet<string>,
    refusal?: TargetRefusal,
  ): Promise<SyncObjectSimulation> {
    const find = this.deps.findInTarget;
    if (!find) throw new Error('A simulation needs to look records up in the target org.');
    const leftOut = run.leftOut ?? rowsLeftOutOf(config.objects);
    const { plan } = await this.readPlan(config, objectConfig, deltaLoad);
    const read: ObjectRead = {
      changedSince:
        plan?.read === 'delta' ? changedSinceLiteral(plan.since, plan.readAt) : undefined,
      rows: 0,
      cut: false,
    };
    const asRead = await this.emailsToWrite(
      objectConfig,
      await this.prepare(
        config,
        objectConfig,
        leftOut,
        plan ? read : undefined,
        copied,
        run.gateReads,
        run.earlierLinked,
        run.anonymizer,
        undefined,
        run.recordTypes,
      ),
      run,
      true,
    );
    await this.personContactsOfRows(objectConfig, asRead, run, true);
    // The price books and prices as the run writes them: see `pricesSettled`.
    const settled =
      asRead.records.length > 0 ? await this.pricesSettled(objectConfig, asRead, run) : undefined;
    const priced = settled ? { ...asRead, ...settled } : asRead;

    // An object the target takes none of: the simulation counted each of its
    // records written, then the run had every one refused, after the objects
    // before it were written.
    if (refusal && priced.records.length > 0) {
      noteSourcesRefused(run.links, objectConfig, priced.sources);
      // The prices left out for one of them are refused with it, as the run
      // counts them among the records it leaves out.
      const heldWith = settled ? linkWhatStoodIn(run.links, objectConfig, settled.standsFor) : [];
      return withEncryptedLeftOut<SyncObjectSimulation>(
        {
          objectApiName: objectConfig.objectApiName,
          operation: objectConfig.operation,
          read: priced.read,
          insert: 0,
          update: 0,
          delete: 0,
          skipped: priced.alreadyCopied,
          ...alreadyFieldsOf(priced),
          refused: priced.records.length + heldWith.length,
          conflicts: 0,
          conflictFields: [],
          notes: [refusal.message],
        },
        priced,
      );
    }

    // The roles the platform writes with the run's opportunities, linked as
    // the run links them, and out of what the write would send.
    const roles = rolesSimulatedWithTheirOpportunity(objectConfig, priced, run.links);
    const relations = await this.relationsSimulatedWithTheirContact(
      objectConfig,
      roles.prepared,
      run,
    );
    const persons = await this.personContactsTied(objectConfig, relations.prepared, run, true);
    const personsSaid = await persons.simulated();
    const emails = await this.emailRelationsTied(
      config,
      objectConfig,
      persons.prepared,
      run,
      leftOut,
    );
    if (writesEmailRelations(objectConfig)) run.emailTasks?.noteTied(emails.prepared.sources);
    // The emails an earlier run copied that they tie, whose tasks the platform writes again.
    const tiedLate = writesEmailRelations(objectConfig)
      ? emailsTiedLate(emails.prepared, (id) => run.links.earlierCopyOf(id))
      : 0;
    // The tasks the platform is to write with the emails, or as it ties them.
    const theirs = run.emailTasks?.isTasks(objectConfig)
      ? run.emailTasks.simulated(emails.prepared, run.links)
      : { prepared: emails.prepared, linked: 0 };
    const prepared = theirs.prepared;

    // What the target lets a write carry, the describe the write reads too.
    let target: TargetWriteFields | null = null;
    if (prepared.records.length > 0 && this.deps.describeTargetFields) {
      try {
        const described = await this.deps.describeTargetFields(objectConfig.objectApiName);
        target = described.creatable.size > 0 ? described : null;
      } catch {
        target = null;
      }
    }

    // What the write would send, and the rows it would hold back.
    const writeRun = await writeRunOf(
      run,
      prepared.records,
      prepared.sources,
      objectConfig.objectApiName,
    );
    const rows = prepareSyncRows({
      config: { ...objectConfig, fieldMappings: [], addOnFields: [] },
      records: prepared.records,
      target,
      run: writeRun,
    });
    const sentRecords = rows.sentAt.map((at) => prepared.records[at]);

    // Of an object matched on fields, what the run's read of its key finds,
    // from the rows as the run writes them: it stands in for the lookup of
    // the field a write is told by, never beside it. An object whose key no
    // read could find has every record refused, as the run refuses it.
    const keyNames = syncMatchKeyOf(objectConfig);
    const keyRead =
      keyNames && sentRecords.length > 0
        ? await this.simulatedKeyRead(objectConfig, keyNames, target, rows, run)
        : undefined;
    if (keyRead && 'refusal' in keyRead) {
      noteSourcesRefused(run.links, objectConfig, priced.sources);
      const heldWith = settled ? linkWhatStoodIn(run.links, objectConfig, settled.standsFor) : [];
      return withEncryptedLeftOut<SyncObjectSimulation>(
        {
          objectApiName: objectConfig.objectApiName,
          operation: objectConfig.operation,
          read: priced.read,
          insert: 0,
          update: 0,
          delete: 0,
          skipped: priced.alreadyCopied,
          ...alreadyFieldsOf(priced),
          refused: priced.records.length + heldWith.length,
          conflicts: 0,
          conflictFields: [],
          notes: [keyRead.refusal],
        },
        priced,
      );
    }
    const keyRows = keyRead?.resolution.rows;
    keyRows?.forEach((found, k) => {
      const id = prepared.sources[rows.sentAt[k]]?.['Id'];
      if ('found' in found || typeof id !== 'string') return;
      Object.assign(rows.payloads[k], prepared.textsIfCreated?.get(id));
    });
    const keyRefused = keyRead
      ? matchKeySimulatedRefusals(
          objectConfig.objectApiName,
          keyRead.fields,
          keyRead.resolution.rows,
          objectConfig.operation,
        )
      : undefined;

    const keyField = keyNames ? null : targetKeyOf(objectConfig);
    // A key the target tells apart by its case is two records' in `K1` and
    // `k1`: the run writes both, and a simulation said both refused.
    const tellsCase = new Set(
      (target?.fields ?? []).flatMap((f) => (f.caseSensitive === true ? [f.name] : [])),
    );
    const byCase = keyField !== null && tellsCase.has(keyField);
    let inTarget: ReadonlyMap<string, number> = new Map();
    if (keyField !== null) {
      const keys = new Map<string, string | number | boolean>();
      for (const record of sentRecords) {
        const value = record[keyField];
        const key = simulationKey(value, byCase);
        if (key !== null) keys.set(key, value as string | number | boolean);
      }
      if (keys.size > 0) {
        inTarget = await askedByKey([...keys.values()], byCase, async (asked) =>
          find(config.targetOrgId, objectConfig, keyField, asked),
        );
      }
    }

    // What the write would do with each record sent, and of those it would
    // write, the ones the target refuses for a field of theirs: a field it
    // requires is asked only of a record it would create.
    const simulated: SimulatedRecord[] = sentRecords.map((record, k) => {
      const found = keyRows?.[k];
      if (!found) return simulateRecord(objectConfig, record, inTarget, byCase);
      if (keyRefused?.refusedAt.has(k)) return 'noKey';
      return 'found' in found ? 'update' : 'insert';
    });
    // Of an upsert's records, those whose key another carries, in the calls
    // the writer sends them in: refused in the same call, the record an
    // earlier call created updated in a later one. On the Id, the source's
    // records carry each their own.
    const repeated =
      objectConfig.operation === 'upsert' && keyField !== null && keyField.toLowerCase() !== 'id'
        ? repeatedKeysOf(
            keyField,
            sentRecords.map((record) => simulationKey(record[keyField], byCase)),
            simulated,
            writeCallsOf(
              sentRecords.length,
              objectConfig.batchSize,
              this.deps.bulkThreshold ?? SF_LIMITS.REST_API_BATCH_SIZE,
            ),
          )
        : undefined;
    for (const k of repeated?.updated ?? []) simulated[k] = 'update';
    const writes = simulated.flatMap((kind, k) =>
      (kind === 'insert' || kind === 'update') && repeated?.refused.has(k) !== true ? [k] : [],
    );
    const checked =
      target?.fields !== undefined && writes.length > 0
        ? refusedOnTheirFields(
            objectConfig.objectApiName,
            writes.map((k) => ({
              payload: rows.payloads[k],
              source: prepared.sources[rows.sentAt[k]] ?? {},
              creates: simulated[k] === 'insert',
            })),
            target.fields,
          )
        : { refused: new Set<number>(), notes: [], refusedFor: [] };
    // Of the others, those that hold a value a list of the target does not:
    // the run writes them without it, or with another.
    const goesOn = writes.filter((_, position) => !checked.refused.has(position));
    const matchedOn = keyNames ?? (keyField === null ? [] : [keyField]);
    const unlisted = await valuesNotListed(
      objectConfig.objectApiName,
      goesOn.map((k) => ({
        payload: rows.payloads[k],
        source: {},
        creates: simulated[k] === 'insert',
      })),
      target ?? {},
      new RequiredLists(this.deps.refusalReads),
      matchedOn,
    );
    const refusedAt = new Set([
      ...[...checked.refused].map((position) => writes[position]),
      ...[...unlisted.refused].map((position) => goesOn[position]),
      ...(repeated?.refused ?? []),
      ...(keyRefused?.refusedAt ?? []),
    ]);

    // Of the records it would write, those a lookup the run did not settle
    // names an id the target does not hold: the run is refused them, and
    // writes them without those lookups.
    const query = this.deps.queryTargetRows;
    const keyLookups = keyRead?.fields.map((field) => field.name) ?? [];
    const { lacking } = await lookupsNotHeld({
      objectApiName: objectConfig.objectApiName,
      writes: writes.filter((k) => !refusedAt.has(k)),
      payloads: rows.payloads,
      // Its key's fields are never left out, as the run never leaves them out.
      settled: rows.settled.map((kept) => new Set([...kept, ...keyLookups])),
      target,
      ...(query ? { query } : {}),
    });
    const lookups = sentAgainWithoutLookups(lacking, simulated, target);
    for (const k of lookups.refused) refusedAt.add(k);

    // Of the records an insert would create, those a field the target keeps
    // unique refuses: a value it holds already, asked of it as a key is, or
    // one a record sent before holds.
    const creating = writes.filter((k) => simulated[k] === 'insert' && !refusedAt.has(k));
    const uniques =
      objectConfig.operation === 'insert'
        ? (target?.fields ?? []).filter((f) => f.unique === true && f.createable)
        : [];
    const made = fieldsTheRunMakes(objectConfig, run.anonymizer);
    const heldByField = new Map<string, ReadonlyMap<string, number>>();
    for (const field of uniques) {
      const values = new Map<string, string | number | boolean>();
      for (const k of creating) {
        const value = rows.payloads[k][field.name];
        const key = simulationKey(value, tellsCase.has(field.name));
        if (key !== null) values.set(key, value as string | number | boolean);
      }
      if (values.size === 0) continue;
      heldByField.set(
        field.name,
        await askedByKey([...values.values()], tellsCase.has(field.name), async (asked) =>
          find(config.targetOrgId, objectConfig, field.name, asked),
        ),
      );
    }
    const unique = refusedOnUniqueValues(
      creating.map((k) => rows.payloads[k]),
      heldByField,
      (position) => {
        const k = creating[position];
        return ownFieldsOfRow(
          {
            sent: rows.payloads[k],
            source: prepared.sources[rows.sentAt[k]] ?? {},
            mappings: objectConfig.fieldMappings,
          },
          made,
        );
      },
      tellsCase,
    );
    for (const position of unique.refused) refusedAt.add(creating[position]);
    // Linked to the record the target holds, as the run links them: neither
    // written nor refused, and what hangs from them follows them there.
    const linkedAt = new Set([...unique.linked].map((position) => creating[position]));
    const toCopies =
      linkedAt.size > 0 && this.deps.queryTargetRows && run.earlierLinked
        ? await copiesHoldingValues({
            objectApiName: objectConfig.objectApiName,
            rows: [...linkedAt].map((k) => rows.payloads[k]),
            heldByField,
            caseSensitive: tellsCase,
            query: this.deps.queryTargetRows,
            earlier: run.earlierLinked,
          })
        : [];

    // And the prices the target holds already, linked the same way: under the
    // target's own id, at the amount it holds them at.
    const priceAt = new Map<number, string>();
    let pricesUnread: string | undefined;
    if (objectConfig.objectApiName === PRICEBOOK_ENTRY_OBJECT && run.pricesHeld) {
      const asked = creating.filter((k) => !refusedAt.has(k) && !linkedAt.has(k));
      const payloads = asked.map((k) => rows.payloads[k]);
      const answer = await run.pricesHeld.of(payloads, target, run.stoodFor);
      if ('unread' in answer) pricesUnread = answer.unread;
      else for (const [at, id] of answer.held) priceAt.set(asked[at], id);
      for (const k of priceAt.keys()) linkedAt.add(k);
    }

    // The record of the target each of the others is linked to, by the value it
    // holds: what the lookups at it stand for.
    for (const k of linkedAt) {
      if (priceAt.has(k)) continue;
      const id = prepared.sources[rows.sentAt[k]]?.['Id'];
      const by = uniques.find(({ name }) => {
        const value = simulationKey(rows.payloads[k][name], tellsCase.has(name));
        return value !== null && heldByField.get(name)?.get(value) === 1;
      });
      const kind = target && by ? stoodUnder(target, by.name) : undefined;
      if (typeof id !== 'string' || !kind) continue;
      run.stoodFor?.note(id, objectConfig.objectApiName, kind, rows.payloads[k][kind.name]);
    }

    // The records left to the target's say, as the run would send them.
    const kept = sentRecords.flatMap((_, k) => (refusedAt.has(k) || linkedAt.has(k) ? [] : [k]));
    const keptAt = new Set(kept.map((k) => rows.sentAt[k]));
    const unsettled = prepared.unsettled.filter((_, at) => keptAt.has(at));
    // Of its prices, those that use the standard one, at the amount the run
    // would send them at.
    const standard =
      objectConfig.objectApiName === PRICEBOOK_ENTRY_OBJECT && objectConfig.operation !== 'delete'
        ? await run.pricesHeld?.atStandard(
            kept.flatMap((k) =>
              REFUSED_BY_THE_TARGET.has(simulated[k]) ? [] : [rows.payloads[k]],
            ),
            target,
            run.stoodFor,
            {
              updatedBy: objectConfig,
              found: new Map(
                keyRows?.flatMap((row, k) =>
                  'found' in row ? [[rows.payloads[k], row.found]] : [],
                ),
              ),
            },
          )
        : undefined;
    const outcome = simulateObjectOutcome({
      objectConfig,
      read: prepared.read,
      records: kept.map((k) => sentRecords[k]),
      leftOut: leftOut.counts(objectConfig.objectApiName),
      inTarget,
      simulated: kept.map((k) => simulated[k]),
      conflicts: prepared.conflicts,
      unsettled,
      matchField: prepared.matchField,
      writable: target?.creatable ?? null,
    });

    // Of those it would update, the ones that would keep the target's own value
    // of a field it takes only as a record is created, as the run counts them.
    const byKey = keyField !== null && keyField.toLowerCase() !== 'id';
    const keyedOn = target && byKey ? stoodUnder(target, keyField) : undefined;
    const reads = byKey && !keyedOn ? undefined : this.createOnlyReads();
    const createOnlyKept =
      reads && target
        ? await createOnlyKeptOf({
            config: { ...objectConfig, fieldMappings: [], addOnFields: [] },
            target,
            rows: kept.flatMap((k) => {
              if (simulated[k] !== 'update') return [];
              const found = keyRows?.[k];
              const lacks = new Set(lacking.get(k));
              const sent = Object.entries(rows.payloads[k]).filter(([field]) => !lacks.has(field));
              return [
                {
                  key:
                    found && 'found' in found ? found.found : sentRecords[k][keyedOn?.name ?? 'Id'],
                  record: sentRecords[k],
                  payload: Object.fromEntries(sent),
                  settled: rows.settled[k],
                },
              ];
            }),
            copyOf: (id) => run.links.targetOf(id),
            reads,
            ...(keyedOn ? { by: keyedOn } : {}),
            ...(run.stoodFor ? { stoodFor: run.stoodFor } : {}),
          })
        : undefined;

    // What the run would write and refuse, by source id, for the objects after.
    // A row matched on fields and refused names no record the run knows.
    const creates =
      objectConfig.operation === 'insert' ||
      objectConfig.operation === 'upsert' ||
      keyNames !== undefined;
    const idOf = (at: number): string | undefined => {
      const id = prepared.sources[at]?.['Id'];
      return typeof id === 'string' && id !== '' ? id : undefined;
    };
    /** The prices left out for one the write would not take, held back with it. */
    let heldWith: string[] = [];
    if (objectConfig.operation !== 'delete') {
      for (const { index } of rows.held) {
        const id = idOf(index);
        if (id && creates) run.links.noteRefused(id, objectConfig.objectApiName);
      }
      rows.sentAt.forEach((at, k) => {
        const id = idOf(at);
        if (!id) return;
        if (refusedAt.has(k) || REFUSED_BY_THE_TARGET.has(simulated[k])) {
          if (creates) run.links.noteRefused(id, objectConfig.objectApiName);
        } else {
          // Nothing is written: the record stands for its copy — or for the
          // record of the target its key finds, which what names it names.
          const found = keyRows?.[k];
          const copy = found && 'found' in found ? found.found : (priceAt.get(k) ?? id);
          run.links.noteWritten(id, copy);
          if (simulated[k] === 'insert' && !linkedAt.has(k)) run.pricesHeld?.noteMade(id);
          if (simulated[k] === 'insert') {
            run.emailsAsSent?.note(objectConfig.objectApiName, copy, rows.payloads[k] ?? {});
          }
          // A price it links stays at the amount the target holds it at.
          if (!linkedAt.has(k)) {
            run.links.prices.noteWritten(objectConfig.objectApiName, copy, rows.payloads[k]);
          }
          if (keyedOn && simulated[k] === 'update') {
            const key = sentRecords[k][keyedOn.name];
            run.stoodFor?.note(id, objectConfig.objectApiName, keyedOn, key);
          }
        }
      });
      // The contact each opportunity it would create goes in with, as the
      // run notes it once written: the platform writes a role of that contact.
      if (objectConfig.objectApiName === OPPORTUNITY && creates) {
        for (const k of kept) {
          const id = idOf(rows.sentAt[k]);
          const contact = rows.payloads[k]?.[CONTACT_FIELD];
          if (simulated[k] !== 'insert' || !id || typeof contact !== 'string' || contact === '') {
            continue;
          }
          run.links.noteSentWithContact(id, contact);
        }
      }
      // And the account each contact it would write goes in with: the
      // platform makes the relation of the two.
      if (objectConfig.objectApiName === CONTACT) {
        for (const k of kept) {
          const id = idOf(rows.sentAt[k]);
          if (!id || REFUSED_BY_THE_TARGET.has(simulated[k])) continue;
          const found = keyRows?.[k];
          run.links.noteContactWritten(
            found && 'found' in found ? found.found : id,
            writtenContactOf(rows.payloads[k] ?? {}, simulated[k] === 'insert'),
          );
        }
      }
      // And what it would write of each account of an org with person
      // accounts: what the contact of one is told by.
      if (target?.personAccounts) {
        noteAccountsWritten(
          objectConfig,
          kept.map((k) => rows.payloads[k]),
          kept.map((k) => {
            const id = idOf(rows.sentAt[k]);
            return {
              success: id !== undefined && !REFUSED_BY_THE_TARGET.has(simulated[k]),
              id: id === undefined ? undefined : (run.links.targetOf(id) ?? id),
              created: simulated[k] === 'insert',
            };
          }),
          run.links,
        );
      }
      // And a price left out for one of them follows it, as in the run.
      if (settled) heldWith = linkWhatStoodIn(run.links, objectConfig, settled.standsFor);
    }

    // Of the records it would create, those it sends without a record type,
    // and the type the target's describe says it gives them: what the run
    // reads back once written. An update keeps the record's own.
    const recordTypeGiven = recordTypeGivenOfRows(
      objectConfig.objectApiName,
      kept.flatMap((k) => {
        const why =
          simulated[k] === 'insert' ? rows.withoutRecordType.get(rows.sentAt[k]) : undefined;
        return why ? [why] : [];
      }),
      namedTargetRecordTypes(target?.recordTypes ?? [], writeRun.recordTypes),
    );

    // The refusals whose code the target names, as the run names them.
    const refusedFor = [
      ...(repeated?.refusedFor ?? []),
      ...(keyRefused?.refusedFor ?? []),
      ...checked.refusedFor,
      ...unlisted.refusedFor,
      ...unique.refusedFor,
    ];
    const matchKey = keyRead
      ? {
          fields: keyRead.fields.map((field) => field.name),
          ...keyRead.resolution.counts,
          keptAsRead: await this.keyKeptAsRead(config, objectConfig, run),
        }
      : undefined;
    const withHeld: SyncObjectSimulation = {
      ...outcome,
      skipped:
        outcome.skipped +
        linkedAt.size +
        prepared.alreadyCopied +
        roles.linked +
        relations.linked +
        (personsSaid?.records ?? 0) +
        emails.linked.size +
        theirs.linked,
      ...alreadyFieldsOf(prepared),
      ...(roles.linked + theirs.linked > 0
        ? { writtenByThePlatform: roles.linked + theirs.linked }
        : {}),
      ...simulatedDirectRelations(relations.linked),
      ...(tiedLate > 0 ? { emailsTiedLate: tiedLate } : {}),
      ...(priceAt.size > 0 ? { pricesLinked: priceAt.size } : {}),
      ...(personsSaid
        ? {
            personContacts: {
              records: personsSaid.records,
              given: personsSaid.given,
              ...(personsSaid.kept ? { kept: personsSaid.kept } : {}),
            },
          }
        : {}),
      ...withEncryptedLeftOut<EncryptedLeftOut>({}, prepared),
      ...(recordTypeGiven ? { recordTypeGiven } : {}),
      ...(matchKey ? { matchKey } : {}),
      ...(createOnlyKept ? { createOnlyKept } : {}),
      ...withListPricesLeftOut<{ listPricesLeftOut?: number }>(
        {},
        rows.listPricesLeftOut.filter(
          (k) => simulated[k] === 'insert' && keptAt.has(rows.sentAt[k]),
        ).length,
      ),
      ...withPricesAtStandard<{ pricesAtStandard?: number }>({}, standard?.taken.size),
      refused: outcome.refused + rows.held.length + refusedAt.size + heldWith.length,
      ...(refusedFor.length > 0 ? { refusedFor } : {}),
      notes: [
        ...(settled?.standardMatched ? [STANDARD_PRICEBOOK_MATCHED_NOTE] : []),
        // Said as the command line says them: the simulation's notes are text.
        ...describeSettledPrices(settled ? pricesHeldWithTheirs(settled, heldWith) : []).map(
          (sentence) => `${sentence}.`,
        ),
        ...(roles.linked > 0 ? [rolesLinkedNote(roles.linked)] : []),
        ...(theirs.linked > 0 ? [tasksLinkedNote(theirs.linked)] : []),
        ...relations.notes,
        ...(personsSaid ? personContactsNotes(objectConfig, personsSaid, personsSaid.fields) : []),
        ...emailRelationNotes(emails.said),
        ...(tiedLate > 0 ? [emailsTiedLateNote(tiedLate)] : []),
        ...outcome.notes,
        ...(repeated?.notes ?? []),
        ...(keyRefused?.notes ?? []),
        ...(keyRead ? parentsNotAskedNotes(keyRead.fields, keyRead.resolution) : []),
        ...rows.notes,
        ...(heldWith.length > 0
          ? [pricesHeldWithTheirsNote(objectConfig.objectApiName, heldWith.length)]
          : []),
        // Said as the command line says them: the simulation's notes are text.
        ...rows.currencies.map((entry) => `${describeCurrencyReplaced(entry)}.`),
        ...checked.notes,
        ...unlisted.notes,
        ...lookups.notes,
        ...unique.notes,
        ...toCopies,
        ...pricesLinkedNotes(priceAt.size, pricesUnread),
        ...standardAmountsUnreadNotes(standard?.unread),
      ],
    };
    if (!plan) return withHeld;

    // What the run would have done with these records before it deletes any.
    if (run.deletions) {
      const written = new Map(
        kept.map((k) => {
          const without = new Set(lacking.get(k));
          const sent = Object.entries(rows.payloads[k]).filter(([field]) => !without.has(field));
          return [k, Object.fromEntries(sent)] as const;
        }),
      );
      const placeOf = new Map(rows.sentAt.map((at, k) => [at, k]));
      const later = (lookups: typeof rows.deferred, asRead: boolean) =>
        lookups.flatMap(({ index, field, parent }) => {
          const row = written.get(placeOf.get(index) ?? -1);
          return row ? [{ row, field, parent, asRead }] : [];
        });
      run.deletions.writes(
        objectConfig.objectApiName,
        keyField,
        [...written].map(([k, row]) => {
          const found = keyRows?.[k];
          const key = found && ('found' in found ? found.found : null);
          return { key: found ? key : rows.payloads[k][keyField ?? 'Id'], row };
        }),
        byCase,
        [...later(rows.deferred, false), ...later(rows.deferredAcross, true)],
      );
      run.deletions.goesWithout(objectConfig.objectApiName, [...lacking.values()].flat());
    }
    if (read.cut) {
      run.deletions?.cut.set(objectConfig.objectApiName, read.raisable ? 'cut' : 'cutAtMost');
    }
    // The deletions a run would carry: tied as a run ties them, deleted by none.
    const propagates = config.propagateDeletes === true;
    const deletedSince = propagates ? deletionsFrom(plan) : undefined;
    if (deletedSince !== undefined) {
      const tallied = await this.tallyObjectDeletions(objectConfig, deletedSince, run.links);
      if ('error' in tallied) {
        return {
          ...withHeld,
          notes: [...withHeld.notes, tallied.error],
          delta: deltaOutcomeOf(plan, read.rows, {
            deleted: 0,
            deleteFailed: 0,
            error: tallied.error,
          }),
        };
      }
      const wouldDelete = tallied.tally.ids.length;
      run.deletions?.names(objectConfig.objectApiName, tallied.tally.ids);
      return {
        ...withHeld,
        delete: withHeld.delete + wouldDelete,
        notes: [...withHeld.notes, ...tallied.notes],
        delta: deltaOutcomeOf(plan, read.rows, { deleted: wouldDelete, deleteFailed: 0 }),
      };
    }
    return {
      ...withHeld,
      delta: deltaOutcomeOf(plan, read.rows, undefined, undefined, 0, propagates),
    };
  }

  /**
   * Take out of what each object would delete the records the run keeps for
   * what hangs from them, as {@link planDeletions} keeps them and in the
   * same order, and say why.
   */
  private async simulateKept(
    objects: SyncObjectSimulation[],
    ordered: readonly SyncObjectConfig[],
    simulated: DeletionsSimulated,
    links: SyncRunLinks,
  ): Promise<void> {
    const { describeTargetFields: describe, queryTargetRows: query, signal } = this.deps;
    // With no deletion to judge, nothing is asked of the target.
    if ([...simulated.named.values()].every((ids) => ids.length === 0)) return;
    await simulated.setLater(links, {
      ...(describe ? { describe } : {}),
      ...(query ? { query } : {}),
      ...(signal ? { signal } : {}),
    });
    const kept = new Map<string, ReadonlySet<string>>();
    const results = objects.map(({ objectApiName, refused }) => ({
      objectApiName,
      failed: refused,
      lookupsLeftOut: [{ fields: [...(simulated.without.get(objectApiName) ?? [])] }],
    }));
    const inOrder = await deletionOrder([...simulated.named.keys()], describe);
    for (const name of inOrder) {
      const ids = simulated.named.get(name) ?? [];
      if (ids.length === 0) continue;
      const hanging = await this.leftHangingUnder(name, results, simulated.cut);
      const all = deletionsKeptWords(ids.length, name, hanging);
      const under: StillHanging =
        all === undefined
          ? await this.stillHangingFrom(name, ids, {
              objects: ordered,
              kept,
              settled: simulated.settled,
            })
          : { holds: () => true, said: all };
      if (under.said === undefined) continue;
      const staying = ids.filter(under.holds);
      kept.set(name, keptKeys(staying));
      const at = objects.findIndex((object) => object.objectApiName === name);
      const { delta, delete: deletes, notes } = objects[at];
      objects[at] = {
        ...objects[at],
        delete: deletes - staying.length,
        notes: [...notes, under.said],
        ...(delta
          ? { delta: { ...delta, deleted: ids.length - staying.length, deletionError: under.said } }
          : {}),
      };
    }
    const going = (name: string): string[] =>
      (simulated.named.get(name) ?? []).filter((id) => !kept.get(name)?.has(idKey(id)));
    const along = this.goneAlong();
    for (const name of inOrder) await along.under(name, going(name));
    for (const name of inOrder) {
      const said = along.said(name, going(name).length, wouldGoAlongWords);
      const at = objects.findIndex((object) => object.objectApiName === name);
      const { delta, notes } = objects[at];
      objects[at] = {
        ...objects[at],
        notes: [...notes, ...said.notes],
        ...(delta ? { delta: { ...delta, ...said.delta } } : {}),
      };
    }
    const lost = await foreseeNeverBack({
      written: ordered.map((object) => object.objectApiName).filter((n) => simulated.named.has(n)),
      named: async (name) => going(name),
      ...(describe ? { describe } : {}),
      ...(query ? { query } : {}),
      ...(signal ? { signal } : {}),
      relationsUnread: (why) => {
        const at = objects.findIndex((object) => object.objectApiName === ACCOUNT);
        if (at < 0) return;
        const notes = [...objects[at].notes, RUN_NOTES.relationsUnread(why)];
        objects[at] = { ...objects[at], notes };
      },
    });
    for (const [name, count] of lost) {
      const own = objects.findIndex((object) => object.objectApiName === name);
      // The relations of contacts, where the run writes none: said with the accounts they go with.
      const at = own >= 0 ? own : objects.findIndex((object) => object.objectApiName === ACCOUNT);
      if (at < 0) continue;
      const { delta, notes } = objects[at];
      const told = own >= 0 ? { notComingBack: count } : { relationsNotComingBack: count };
      objects[at] = {
        ...objects[at],
        notes: [...notes, await foreseenWords(count, name, describe)],
        ...(delta ? { delta: { ...delta, ...told } } : {}),
      };
    }
  }

  /** Whether a run deletes in its target what was deleted in its source since its last one. */
  private carriesDeletions(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
  ): boolean {
    return (
      load !== undefined &&
      config.propagateDeletes === true &&
      objects.some((object) => deletionsFrom(this.storedPlanOf(config, object, load)) !== undefined)
    );
  }

  /**
   * The records a run's deletions would name, of them those its removal would
   * not bring back, and what the target would delete along with them, at most:
   * what its question says before the first write, the relations of contacts it
   * could not read among them. Undefined when each would come back and nothing
   * goes with them, or when the deletions could not be told — the run says why
   * as it carries them.
   */
  private async deletionsForeseen(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
    links: SyncRunLinks,
  ): Promise<SyncDeletionsForeseen | undefined> {
    if (load === undefined || config.propagateDeletes !== true) return undefined;
    const { describeTargetFields: describe, queryTargetRows: query, signal } = this.deps;
    const since = new Map(
      objects.flatMap((object) => {
        const from = deletionsFrom(this.storedPlanOf(config, object, load));
        return from === undefined ? [] : [[object.objectApiName, { object, from }] as const];
      }),
    );
    const read = new Map<string, readonly string[]>();
    const named = async (name: string): Promise<readonly string[]> => {
      const waiting = since.get(name);
      if (!waiting) return [];
      const held = read.get(name);
      if (held) return held;
      const tallied = await this.tallyObjectDeletions(waiting.object, waiting.from, links);
      const ids = 'error' in tallied ? [] : tallied.tally.ids;
      read.set(name, ids);
      return ids;
    };
    let relationsUnread: string | undefined;
    const lost = await foreseeNeverBack({
      written: [...since.keys()],
      named,
      ...(describe ? { describe } : {}),
      ...(query ? { query } : {}),
      ...(signal ? { signal } : {}),
      relationsUnread: (why) => {
        relationsUnread = why;
      },
    }).catch((): undefined => undefined);
    if (!lost) return undefined;
    const along = this.goneAlong();
    if (this.deps.targetObjects) {
      for (const name of since.keys()) await along.under(name, await named(name));
    }
    const { goneAlong, goneAlongUnread } = along.all;
    const nothing = lost.size === 0 && relationsUnread === undefined;
    if (nothing && !goneAlong && goneAlongUnread === undefined) return undefined;
    const relations = lost.get(ACCOUNT_CONTACT_RELATION);
    return {
      records: [...read.values()].reduce((sum, ids) => sum + ids.length, 0),
      notComingBack: [...lost].flatMap(([objectApiName, rows]) =>
        objectApiName === ACCOUNT_CONTACT_RELATION ? [] : [{ objectApiName, rows }],
      ),
      ...(relations !== undefined ? { relationsMadeAgain: relations } : {}),
      ...(relationsUnread !== undefined ? { relationsUnread } : {}),
      ...(goneAlong ? { goneAlong } : {}),
      ...(goneAlongUnread !== undefined ? { goneAlongUnread } : {}),
    };
  }

  /**
   * Read an object the run leaves out as {@link simulateObject} reads it, and
   * note each record of it the run set out to create refused
   * (`noteSourcesRefused`); nothing of it is written.
   *
   * @param copied - The source records an earlier run copied, by the first
   *   fifteen characters of their id: an insert leaves them out of the read.
   */
  private async noteLeftOutRefused(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    deltaLoad: DeltaRun | undefined,
    run: RunContext,
    copied?: ReadonlySet<string>,
  ): Promise<void> {
    if (!createsRecords(objectConfig.operation)) return;
    const { plan } = await this.readPlan(config, objectConfig, deltaLoad);
    const read: ObjectRead = {
      changedSince:
        plan?.read === 'delta' ? changedSinceLiteral(plan.since, plan.readAt) : undefined,
      rows: 0,
      cut: false,
    };
    const asRead = await this.prepare(
      config,
      objectConfig,
      rowsLeftOutOf([objectConfig]),
      plan ? read : undefined,
      copied,
      run.gateReads,
      run.earlierLinked,
    );
    if (asRead.records.length === 0) return;
    const settled = await this.pricesSettled(objectConfig, asRead, run);
    noteSourcesRefused(run.links, objectConfig, settled.sources);
    linkWhatStoodIn(run.links, objectConfig, settled.standsFor);
  }

  /**
   * Read, map and write one object: its result, or {@link NOT_WRITTEN} when a
   * cancel came while it was being read, before anything of it was written.
   *
   * @param leftOut - Receives the rows the read leaves to the platform.
   * @param run - What the run wrote and refused before this object, and both
   *   orgs' record types: what the write maps and holds back by.
   * @param read - On a delta configuration: how the source is read, filled in
   *   with what the read returned.
   * @param written - Receives the records the write took, source id to target id.
   * @param onWritten - Told what the write did, record by record, once it
   *   answers — also the records it wrote before a cancel stopped it — with
   *   the source id of each record, but of those a call noted as it answered
   *   (`RunContext.noteLinksOfCall`) and the write answers alike.
   * @param copied - The source records an earlier run copied, left as they
   *   are, by the first fifteen characters of their id.
   * @param onLookupsToSet - Told the lookups the records written left out at
   *   an object written after this one, which a cycle ties to it, and what
   *   `onWritten` was not told of those records: their pairs, kept once the
   *   cycle's pass has set their lookups (`settleCycle`). Kept as the object's
   *   write returned, a run killed while the next object of the cycle was
   *   written left accounts paired without their primary contact, and the
   *   next run left them so, saying success.
   */
  private async syncObject(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    leftOut: RowsLeftToThePlatform,
    run: RunContext,
    read?: ObjectRead,
    written?: Map<string, string>,
    onWritten?: (
      outcomes: readonly OperationOutcome[],
      sourceIds: ReadonlyArray<string | undefined>,
    ) => void,
    copied?: ReadonlySet<string>,
    onLookupsToSet?: (pending: PendingLookup[], held: WrittenHeld) => void,
  ): Promise<SyncObjectResult | typeof NOT_WRITTEN> {
    const asRead = await this.emailsToWrite(
      objectConfig,
      await this.prepare(
        config,
        objectConfig,
        leftOut,
        read,
        copied,
        run.gateReads,
        run.earlierLinked,
        run.anonymizer,
        run.emailTasks?.isTasks(objectConfig) ? run.emailTasks.writtenFirst : undefined,
        run.recordTypes,
      ),
      run,
      false,
    );
    await this.personContactsOfRows(objectConfig, asRead, run, false);
    // The roles the platform wrote with the run's opportunities are linked,
    // and out of what the write sends.
    const roles = await this.rolesWrittenWithTheirOpportunity(objectConfig, asRead, run, onWritten);
    // So are the relations it made with the contacts and their accounts.
    const relations = await this.relationsMadeWithTheirContact(
      objectConfig,
      roles.prepared,
      run,
      onWritten,
    );
    // And so are the contacts it wrote with their person accounts, whose
    // accounts are given what they hold once the others are in.
    const persons = await this.personContactsTied(
      objectConfig,
      relations.prepared,
      run,
      false,
      written,
    );
    // And the relations of emails go tied to a record the target holds, or not.
    const emails = await this.emailRelationsTied(
      config,
      objectConfig,
      persons.prepared,
      run,
      leftOut,
    );
    // Of the emails they tie, the tasks of those an earlier run copied are noted first.
    if (run.lateTies && writesEmailRelations(objectConfig)) {
      await run.lateTies.about(emails.prepared, (id) => run.links.targetOf(id));
    }
    if (emails.linked.size > 0) {
      onWritten?.(
        [...emails.linked.values()].map((id) => ({ success: false, errors: [], existingId: id })),
        [...emails.linked.keys()],
      );
    }
    // And the tasks the platform wrote for the run's emails are linked to them.
    const prepared = await this.tasksWrittenForTheirEmails(
      objectConfig,
      emails.prepared,
      run,
      onWritten,
      written,
    );
    run.ownWrites?.read(objectConfig.objectApiName, prepared.sources);
    // Named in the run's file before the first call: what its verification
    // leaves out of the fields the target rewrote.
    if (run.anonymizer) {
      const chosen = run.anonymizer.chosenOf(objectConfig.objectApiName);
      this.deps.creations?.notAsRead?.(objectConfig.objectApiName, chosen);
    }
    // And those read masked: an upsert on one, once they can be read, finds none of these copies.
    const readMasked = fieldsFilledFrom(
      objectConfig.fieldMappings,
      prepared.encryptedLeftOut ?? [],
    );
    if (readMasked.length > 0) {
      this.deps.creations?.notAsRead?.(objectConfig.objectApiName, { readMasked });
    }
    const keptAsRead = await this.keyKeptAsRead(config, objectConfig, run);
    const asCopied = async (result: SyncObjectResult): Promise<SyncObjectResult> =>
      withPersonContacts(
        withKeptAsRead(
          withEmailRelations(
            withDirectRelations(
              withRolesOfTheirOpportunity(
                withEncryptedLeftOut(withAlreadyCopied(result, prepared), prepared),
                roles.said,
              ),
              relations.said,
            ),
            emails.said,
          ),
          keptAsRead,
        ),
        await persons.give(),
      );
    if (prepared.records.length === 0) {
      return asCopied(withRowsLeftOut(createEmptyResult(objectConfig), leftOut));
    }
    const settled = await this.pricesSettled(objectConfig, prepared, run);
    const { records, sourceIds, sources } = settled;
    if (records.length === 0) {
      return asCopied(
        withRowsLeftOut(withPricesSettled(createEmptyResult(objectConfig), settled), leftOut),
      );
    }
    // What each call of the write notes of the records it wrote as it
    // answers, which what the write answers once it returns does not note
    // again (`PairsNotedByCall`).
    const byCall = new PairsNotedByCall();
    const noteLinksOfCall = run.noteLinksOfCall;
    const targetReads = this.createOnlyReads();
    // Of a run that settles its conflicts: what someone changes in the target
    // from the comparison to each call, which goes by the strategy too.
    const late =
      config.direction === 'bidirectional' && writesOverHeld(objectConfig)
        ? LateEdits.of({
            strategy: config.conflictStrategy,
            keyField: prepared.matchField,
            unsettled: prepared.unsettled,
            conflicts: prepared.conflicts,
            ...(settlesByDate(config) ? { runUser: await this.deps.runUser?.() } : {}),
          })
        : undefined;
    const writeRun: SyncWriteRun = {
      ...(await writeRunOf(run, records, sources, objectConfig.objectApiName)),
      // The write is handed the rows once mapped, without their mappings.
      mappings: objectConfig.fieldMappings,
      ownFields: fieldsTheRunMakes(objectConfig, run.anonymizer),
      ...this.lookupsAsked(),
      ...(targetReads ? { targetReads } : {}),
      ...(settled.standardFirst > 0 ? { standardFirst: settled.standardFirst } : {}),
      ...(prepared.textsIfCreated ? { textsIfCreated: prepared.textsIfCreated } : {}),
      ...(late ? { leaves: late.leaves } : {}),
      ...(noteLinksOfCall
        ? {
            answered: (places: readonly number[], outcomes: readonly OperationOutcome[]) =>
              noteLinksOfCall(objectConfig, outcomes, byCall.ofCall(places, outcomes, sourceIds)),
          }
        : {}),
    };
    // A price left out for the source's own in the currency written is linked
    // to that one's copy once the write has made it, or refused with it.
    const linkStandIns = (): string[] =>
      linkWhatStoodIn(run.links, objectConfig, settled.standsFor);

    // Reading a large object takes a while: a pause or a cancel that came
    // meanwhile is honoured before its first record is written.
    await this.deps.pauseGate?.whilePaused(this.deps.signal);
    if (this.deps.signal?.aborted) return NOT_WRITTEN;

    // The records are mapped, transformed and carry their add-ons, so DataSync
    // is handed nothing left to apply — as Real-time hands it. Given the
    // object's own mappings, it mapped every record a second time, by source
    // field name, on records that hold target names: a rename, a constant or a
    // formula found nothing there and wrote its field empty. A delta read
    // needs what the write's second pass left unset, which keeps its
    // watermark (`ObjectRead.lookupsUnset`).
    const settles = run.conflictsSettled !== undefined && prepared.conflicts.length > 0;
    const emailTasks = run.emailTasks?.isEmails(objectConfig) ? run.emailTasks : undefined;
    const { lateTies } = run;
    if (written || onWritten || onLookupsToSet || read || settles || emailTasks || lateTies) {
      // A run that copies files needs each record the write took, and its id
      // in the target: the files of a record go to its copy there. A run that
      // keeps what it creates needs each record the write created. One that
      // settles conflicts counts those of the records the target took.
      const note = (outcomes: readonly OperationOutcome[], held?: ReadonlySet<string>): void => {
        emailTasks?.noteEmails(objectConfig, outcomes, sourceIds);
        lateTies?.noteEmails(objectConfig, outcomes);
        outcomes.forEach((outcome, at) => {
          const sourceId = sourceIds[at];
          if (written && outcome.success && outcome.id && sourceId) {
            written.set(sourceId, outcome.id);
          }
        });
        const settledOn = {
          conflicts: prepared.conflicts,
          unsettled: prepared.unsettled,
          matchField: prepared.matchField,
          writable: prepared.writable ?? null,
          written: records.filter((_, at) => outcomes[at]?.success === true),
        };
        const conflicts = settles
          ? conflictsSettledBy(config.conflictStrategy, late?.counted(settledOn) ?? settledOn)
          : undefined;
        if (conflicts) run.conflictsSettled?.set(objectConfig.objectApiName, conflicts);
        const left = byCall.left(outcomes, sourceIds);
        const waits = (outcome: OperationOutcome | undefined): boolean =>
          held !== undefined && outcome?.id !== undefined && held.has(outcome.id);
        onWritten?.(
          outcomes,
          left.map((id, at) => (waits(outcomes[at]) ? undefined : id)),
        );
      };
      try {
        const {
          outcomes,
          notes,
          currencies,
          lookupsLeftOut,
          writtenWithoutFields,
          lookupsToSet,
          lookupsUnset,
          lookupsOwed,
          matchKey,
          createOnlyKept,
          listPricesLeftOut,
          pricesAtStandard,
        } = await this.deps.dataSync.write(
          { ...objectConfig, fieldMappings: [], addOnFields: [] },
          records,
          writeRun,
        );
        if (read && lookupsUnset !== undefined) read.lookupsUnset = lookupsUnset;
        // The records that wait for a lookup the cycle's pass sets are noted
        // with it, once it has run (`onLookupsToSet`).
        const across =
          lookupsToSet && onLookupsToSet ? new Set(lookupsToSet.map(({ id }) => id)) : undefined;
        // Owed before the pairs of the records are noted: kept with them, for
        // the next insert, which leaves the records as they are, to set.
        if (lookupsOwed) run.oweLookups?.(objectConfig.operation, lookupsOwed);
        note(outcomes, across);
        const heldWith = linkStandIns();
        if (lookupsToSet) {
          const at = outcomes.flatMap((outcome, k) =>
            outcome.id !== undefined && across?.has(outcome.id) ? [k] : [],
          );
          onLookupsToSet?.(lookupsToSet, {
            outcomes: at.map((k) => outcomes[k]),
            sourceIds: at.map((k) => sourceIds[k]),
          });
        }
        return asCopied(
          withRowsLeftOut(
            withPricesHeldWithTheirs(
              withMatchKey(
                withCurrencies(
                  withPricesAtStandard(
                    withListPricesLeftOut(
                      withCreateOnlyKept(
                        buildObjectResult(
                          objectConfig.objectApiName,
                          objectConfig.operation,
                          outcomes,
                          notes,
                          lookupsLeftOut,
                          writtenWithoutFields,
                        ),
                        createOnlyKept,
                      ),
                      listPricesLeftOut,
                    ),
                    pricesAtStandard,
                  ),
                  currencies,
                ),
                matchKey?.outcome,
              ),
              settled,
              heldWith,
            ),
            leftOut,
          ),
        );
      } catch (err: unknown) {
        if (err instanceof WriteCancelledError) {
          // Owed before the pairs of the records it wrote are noted: the
          // lookups they waited for are kept with them, in their line.
          run.oweLookups?.(objectConfig.operation, err.lookupsToSet);
          note(err.written);
        }
        throw err;
      }
    }
    const synced = await this.deps.dataSync.sync(
      { ...objectConfig, fieldMappings: [], addOnFields: [] },
      records,
      writeRun,
    );
    const heldWith = linkStandIns();
    return asCopied(withRowsLeftOut(withPricesHeldWithTheirs(synced, settled, heldWith), leftOut));
  }

  /**
   * Of the contact roles an insert or an upsert is about to write, each the
   * platform wrote itself as it took an opportunity this run created, for the
   * contact the opportunity went in with (`rolesThePlatformWrote`), read from
   * the target: linked to that record — what names the role names it, and a
   * saved configuration keeps the pair, as it keeps a record linked to one
   * the target held (`onWritten`) — given by an update the source's fields
   * it lacks, its role, which the platform leaves empty, and out of what the
   * write sends. Sent, the source's role stood beside the platform's: two
   * primary roles of one contact where the source held one, as a Forge clone
   * left them before it linked them.
   *
   * Not looked up — the run reads nothing of the target, or the read failed
   * — the roles go as read, and the result says why an opportunity may then
   * hold the role of its contact twice; so does a role whose opportunity
   * holds several of its contact made with it, which nothing tells apart. A
   * role made after the opportunity is never linked. An update the target
   * refuses leaves the platform's record as it wrote it, linked all the
   * same, and said.
   */
  private async rolesWrittenWithTheirOpportunity(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    onWritten?: (
      outcomes: readonly OperationOutcome[],
      sourceIds: ReadonlyArray<string | undefined>,
    ) => void,
  ): Promise<{ prepared: PreparedObject; said?: RolesOfTheirOpportunity }> {
    const query = this.deps.queryTargetRows;
    if (
      objectConfig.objectApiName !== OPPORTUNITY_CONTACT_ROLE ||
      (objectConfig.operation !== 'insert' && objectConfig.operation !== 'upsert') ||
      !query ||
      !run.links.sentWithAContact ||
      prepared.records.length === 0
    ) {
      return { prepared };
    }
    const inTheTarget = (value: unknown): string | undefined =>
      typeof value === 'string' && value !== '' ? run.links.targetOf(value) : undefined;
    // As the write sends them: the role's opportunity and contact in the target.
    const rows = prepared.records.map((record, at) => ({
      OpportunityId: inTheTarget(record['OpportunityId']),
      [CONTACT_FIELD]: inTheTarget(record[CONTACT_FIELD]),
      IsPrimary: prepared.sources[at]?.['IsPrimary'] ?? record['IsPrimary'],
    }));
    const describe = await this.deps
      .describeTargetFields?.(OPPORTUNITY_CONTACT_ROLE)
      .catch(() => undefined);
    const given = (field: string): boolean =>
      field !== 'Id' &&
      field !== 'OpportunityId' &&
      field !== CONTACT_FIELD &&
      (describe?.creatable.has(field) ?? true);
    const fields = [...new Set(prepared.records.flatMap((record) => Object.keys(record)))].filter(
      given,
    );
    let pairedWith: PlatformRolesFound;
    try {
      pairedWith = await rolesThePlatformWrote(
        async (soql) => (await query(soql)) as Array<Record<string, unknown>>,
        rows,
        (opportunity) => run.links.contactSentWith(opportunity),
        fields,
      );
    } catch (err: unknown) {
      return {
        prepared,
        said: { records: 0, given: 0, unread: err instanceof Error ? err.message : String(err) },
      };
    }
    const { found, alike } = pairedWith;
    // Several made with the opportunity: sent as read, and said.
    for (const at of alike) run.links.roleLinkedFor(String(rows[at].OpportunityId));
    const madeAlike = alike.length > 0 ? { alike: alike.length } : {};
    if (found.size === 0) {
      return alike.length > 0
        ? { prepared, said: { records: 0, given: 0, ...madeAlike } }
        : { prepared };
    }

    // Their emails and phone numbers made unreachable first, as the write
    // makes those of the rows it sends: given as read, an address of the
    // source went into the sandbox on a role the platform had written.
    const asGiven = new Map([...found.keys()].map((at) => [at, { ...prepared.records[at] }]));
    if (run.contactPoints && describe?.fields) {
      neutralizeSyncRows(run.contactPoints, OPPORTUNITY_CONTACT_ROLE, describe.fields, [
        ...asGiven.values(),
      ]);
    }
    const updates: Array<Record<string, unknown>> = [];
    /** The row each update gives the fields of, whose emails and phones it counts once taken. */
    const rowOf: Array<Record<string, unknown>> = [];
    for (const [at, record] of found) {
      const row = asGiven.get(at) ?? {};
      const lacks = Object.entries(row).filter(
        ([field, value]) =>
          given(field) &&
          value !== null &&
          value !== undefined &&
          String(record[field] ?? '') !== String(value),
      );
      if (lacks.length === 0) continue;
      updates.push({ Id: String(record['Id']), ...Object.fromEntries(lacks) });
      rowOf.push(row);
    }
    let givenTheirFields = 0;
    let refusal: string | undefined;
    if (updates.length > 0) {
      try {
        const { answers } = await this.updateOwn(run, objectConfig, updates, {
          asLeft: asThePlatformLeft,
        });
        updates.forEach((update, at) => {
          const answer = answers[at];
          const sent = takenOf(update, answer);
          if (sent) {
            givenTheirFields++;
            run.contactPoints?.wrote(OPPORTUNITY_CONTACT_ROLE, rowOf[at], { sent });
          } else if (!answer?.success)
            refusal ??= `${String(update['Id'])}: ${answer?.errors[0] ?? 'not updated'}`;
        });
      } catch (err: unknown) {
        refusal = err instanceof Error ? err.message : String(err);
      }
    }
    const linkedIds: string[] = [];
    const linkedOutcomes: OperationOutcome[] = [];
    for (const [at, record] of found) {
      const sourceId = prepared.sourceIds[at];
      const roleId = String(record['Id']);
      run.links.roleLinkedFor(String(rows[at].OpportunityId));
      if (sourceId === undefined) continue;
      run.links.noteWritten(sourceId, roleId);
      linkedIds.push(sourceId);
      linkedOutcomes.push({ success: false, errors: [], existingId: roleId });
    }
    onWritten?.(linkedOutcomes, linkedIds);
    const sent = (_: unknown, at: number): boolean => !found.has(at);
    return {
      prepared: {
        ...prepared,
        records: prepared.records.filter(sent),
        sourceIds: prepared.sourceIds.filter(sent),
        sources: prepared.sources.filter(sent),
      },
      said: {
        records: found.size,
        given: givenTheirFields,
        ...(refusal !== undefined ? { refusal } : {}),
        ...madeAlike,
      },
    };
  }

  /**
   * Of the relations between contacts and accounts an insert or an upsert is
   * about to write, those the target holds the direct one of
   * (`directRelations`), as the write would send them: their lookups at the
   * target's records. `undefined` when none is to be looked for.
   */
  private async directRelationsMet(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    query: SyncOrchestratorDeps['queryTargetRows'],
    simulated: boolean,
  ): Promise<
    | {
        rows: RelationRow[];
        fields: string[];
        target: TargetWriteFields | null;
        found: Map<number, DirectRelation>;
      }
    | undefined
  > {
    if (!mayMeetDirectRelations(objectConfig) || prepared.records.length === 0) return undefined;
    if (!query && !simulated) return undefined;
    const target =
      (await this.deps.describeTargetFields?.(objectConfig.objectApiName).catch(() => undefined)) ??
      null;
    const asSent = prepareSyncRows({
      config: { ...objectConfig, fieldMappings: [], addOnFields: [] },
      records: prepared.records,
      target: target && target.creatable.size > 0 ? target : null,
      run: await writeRunOf(run, prepared.records, prepared.sources, objectConfig.objectApiName),
    });
    const rows = asSent.payloads.map((payload, k) => ({ at: asSent.sentAt[k], payload }));
    const fields = givenFieldsOf(rows, target);
    const rowsOf = query
      ? { query: async (soql: string) => (await query(soql)) as Array<Record<string, unknown>> }
      : {};
    const { runningUser } = this.deps;
    const currency = simulated
      ? await currencyOfNewRelations({ fields, ...rowsOf, runningUser })
      : undefined;
    const found = await directRelationsOf({
      config: objectConfig,
      rows,
      fields,
      links: run.links,
      ...rowsOf,
      simulated,
      ...(currency !== undefined ? { currency } : {}),
    });
    return { rows, fields, target, found };
  }

  /**
   * The relations the target holds of the contacts and accounts of a run's
   * relations, taken for the source's: each linked to its record, as a role
   * to the one the platform wrote ({@link rolesWrittenWithTheirOpportunity}),
   * given the source's fields it lacks, and out of what the write sends.
   * Sent, the target refused each for the relation it holds already.
   *
   * Not looked up, the relations go as read, and the result says why the
   * target refuses some.
   */
  private async relationsMadeWithTheirContact(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    onWritten?: (
      outcomes: readonly OperationOutcome[],
      sourceIds: ReadonlyArray<string | undefined>,
    ) => void,
  ): Promise<{ prepared: PreparedObject; said?: DirectRelationsSaid | { unread: string } }> {
    let met;
    try {
      const query = this.deps.queryTargetRows;
      met = await this.directRelationsMet(objectConfig, prepared, run, query, false);
    } catch (err: unknown) {
      return { prepared, said: { unread: err instanceof Error ? err.message : String(err) } };
    }
    // A pause or a cancel that came meanwhile is honoured before an update.
    if (!met || met.found.size === 0) return { prepared };
    await this.deps.pauseGate?.whilePaused(this.deps.signal);
    if (this.deps.signal?.aborted) return { prepared };
    const said = await giveDirectRelations({
      ...met,
      ...(run.contactPoints ? { contactPoints: run.contactPoints } : {}),
      update: (records, leaves) =>
        this.deps.dataSync.updateRecords(
          objectConfig.objectApiName,
          records,
          objectConfig.batchSize,
          leaves,
        ),
    });
    const linkedIds: string[] = [];
    const linked: OperationOutcome[] = [];
    for (const [at, { id }] of met.found) {
      const sourceId = prepared.sourceIds[at];
      if (sourceId === undefined || id === undefined) continue;
      run.links.noteWritten(sourceId, id);
      linkedIds.push(sourceId);
      linked.push({ success: false, errors: [], existingId: id });
    }
    onWritten?.(linked, linkedIds);
    return { prepared: withoutTaken(prepared, met.found), said };
  }

  /**
   * The contacts of person accounts among an object's rows, each tied to the
   * contact the target holds with its account — what names it names that one,
   * and a saved configuration keeps the pair as a link — and out of what the
   * write sends (`personContacts`). One whose account the target does not hold
   * is held back by the write, which says why (`SyncRunLinks.holdPersonContact`).
   *
   * `give` then gives their accounts what they hold, once the contacts the
   * run writes are in, for a lookup of theirs at one of them; and says what
   * it came to. The pair of a contact whose account was not given it, for a
   * stop or a refusal, is not kept: the next insert, which leaves out the
   * records it holds a pair of, reads that contact again and gives it.
   * `simulated` says what it would, and writes nothing.
   */
  private async personContactsTied(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    simulated: boolean,
    written?: Map<string, string>,
  ): Promise<{
    prepared: PreparedObject;
    give: () => Promise<SyncPersonContacts | undefined>;
    simulated: () => Promise<(SyncPersonContacts & { fields: string[] }) | undefined>;
  }> {
    const none = {
      prepared,
      give: () => Promise.resolve(undefined),
      simulated: () => Promise.resolve(undefined),
    };
    if (!isContact(objectConfig) || prepared.records.length === 0) return none;
    // Nothing is asked of the target for a source without person accounts.
    let sourceFields: Promise<readonly string[] | undefined> | undefined;
    const sourceHasPersonAccounts = async (): Promise<boolean> =>
      ((await (sourceFields ??= this.sourceFieldNames(ACCOUNT))) ?? []).some(isPersonAccountField);
    if (!(await mayHoldPersonContacts(prepared.sources, sourceHasPersonAccounts))) return none;
    const target = await this.deps.describeTargetFields?.(ACCOUNT).catch(() => undefined);
    if (target?.personAccounts !== true) return none;
    const query = this.deps.queryTargetRows;
    const met = await personContactsOf({
      config: objectConfig,
      rows: prepared.records.map((record, at) => ({ source: prepared.sources[at], record })),
      links: run.links,
      sourceHasPersonAccounts,
      ...(query
        ? { query: async (soql) => (await query(soql)) as Array<Record<string, unknown>> }
        : {}),
      simulated,
    });
    for (const { at, why } of met.held) {
      const id = prepared.sourceIds[at];
      if (id !== undefined) run.links.holdPersonContact(id, why);
    }
    if (met.ties.length === 0) return none;
    const inserts = objectConfig.operation === 'insert';
    /** Whether an account is one an earlier run of the configuration wrote, not one it linked. */
    const wroteEarlier = ({ at, accountId }: PersonContactTie): boolean => {
      const own = prepared.sources[at]?.['AccountId'];
      if (typeof own !== 'string') return false;
      if ((run.earlierLinked?.linkedAmong([own]) ?? []).length > 0) return false;
      const copy = run.links.earlierCopyOf(own);
      return copy !== undefined && idKeyOf(copy) === idKeyOf(accountId);
    };
    const ties: PersonContactTie[] = [];
    for (const tie of met.ties) {
      if (!inserts || tie.written?.created === true || !wroteEarlier(tie)) {
        ties.push(tie);
        continue;
      }
      // That run carried what the source's user reads on the account itself:
      // emptied in the target since, it stays so.
      sourceFields ??= this.sourceFieldNames(ACCOUNT);
      const fields =
        tie.written?.fields ??
        new Set(((await sourceFields) ?? []).filter((name) => target.creatable.has(name)));
      ties.push({ ...tie, written: { created: true, person: true, fields }, earlier: true });
    }
    const pairs = ties.flatMap((tie): Array<{ tie: PersonContactTie; id: string }> => {
      const id = prepared.sourceIds[tie.at];
      return id === undefined ? [] : [{ tie, id }];
    });
    const deletes = objectConfig.operation === 'delete';
    if (!deletes) {
      for (const { tie, id } of pairs) {
        run.links.noteWritten(id, tie.contactId);
        // Its files go to it as those of a record written, but where an
        // insert leaves the person the target held as it is.
        if (!inserts || tie.written?.created === true) {
          written?.set(id, tie.contactId);
        }
      }
      if (!simulated) {
        // Named in the run's file too: its verification reads the lookups at
        // them against the contacts they are tied to.
        this.deps.creations?.copies?.(
          objectConfig.objectApiName,
          pairs.map(({ tie, id }) => [id, tie.contactId] as const),
        );
      }
    }
    /** Keep the pairs, but of the accounts still to give what their contact holds. */
    const keep = (owed: readonly PersonAccountGiven[] = []): void => {
      if (deletes) return;
      const waiting = new Set(owed.map(({ tie }) => idKeyOf(tie.accountId)));
      // Each with its account, which the platform deletes it with: a removal
      // of the run takes the account alone, and a later run named the
      // contact gone with it.
      run.keepPersons?.(
        objectConfig.objectApiName,
        pairs.flatMap(({ tie, id }) =>
          waiting.has(idKeyOf(tie.accountId))
            ? []
            : [[id, tie.contactId, { account: tie.accountId }] as const],
        ),
      );
    };
    const { records, sources } = prepared;
    const accounts = async (): Promise<{ given: PersonAccountGiven[]; kept: number }> =>
      deletes
        ? { given: [], kept: 0 }
        : accountsGiven({
            config: objectConfig,
            ties,
            rowAt: (at) => ({ source: sources[at], record: records[at] }),
            ...(run.account ? { account: run.account } : {}),
            target,
            ...(run.anonymizer
              ? {
                  asRead: (at) =>
                    this.deps.fieldMapping.apply(
                      sources[at],
                      objectConfig.fieldMappings,
                      objectConfig.excludedFields,
                    ),
                  // A cancel is read once they are, by what gives them.
                  anonymize: async (rows, of) => {
                    const account = run.account ?? accountUpdateOf(objectConfig);
                    const key = syncMatchedOn(account);
                    const by = run.anonymizer;
                    return (
                      by && lettingOthersAnswer(by.anonymizing(account, target, key, rows, of))
                    );
                  },
                }
              : {}),
          });
    const said = (kept: number, given: number): SyncPersonContacts => ({
      records: ties.length,
      given,
      ...(kept > 0 ? { kept } : {}),
    });
    const targetRows = query
      ? async (soql: string) => (await query(soql)) as Array<Record<string, unknown>>
      : undefined;
    return {
      prepared: withoutTaken(prepared, new Set(ties.map(({ at }) => at))),
      simulated: async () => {
        const { given: all, kept } = await accounts();
        // Unread, all of it at most: the run says what the target answers.
        const given = await accountsStillWithout(all, targetRows).catch(() => all);
        const fields = new Set(given.flatMap(({ record }) => Object.keys(record)));
        fields.delete('Id');
        return { ...said(kept, given.length), fields: [...fields].sort() };
      },
      give: async () => {
        const { given: all, kept } = await accounts();
        let given: PersonAccountGiven[];
        try {
          given = await accountsStillWithout(all, targetRows);
        } catch (err: unknown) {
          keep(all);
          return { ...said(kept, 0), refusal: err instanceof Error ? err.message : String(err) };
        }
        if (given.length > 0) await this.deps.pauseGate?.whilePaused(this.deps.signal);
        if (given.length > 0 && this.deps.signal?.aborted) {
          keep(given);
          return { ...said(kept, 0), notReached: given.length };
        }
        const { owed, ...answer } =
          given.length > 0
            ? await this.givePersonAccounts(objectConfig, given, target, run)
            : { owed: [], given: 0 };
        keep(owed);
        return { ...said(kept, answer.given), ...answer };
      },
    };
  }

  /**
   * Give person accounts what their contacts hold and their own write did not
   * carry, by an update of the accounts: written as the run writes any
   * account, its lookups at the target's records, its amounts in the target's
   * currencies, its emails and phone numbers made unreachable, and what it
   * writes over kept for the removal of the run. A lookup at a record the
   * target refused goes left out, and is named. What someone gave an account
   * since it was read stays (`filledSince`).
   */
  private async givePersonAccounts(
    contact: SyncObjectConfig,
    given: readonly PersonAccountGiven[],
    target: TargetWriteFields,
    run: RunContext,
  ): Promise<PersonAccountsGave> {
    const without = { records: 0, fields: new Set<string>() };
    const rows = given.map(({ record }) => {
      const kept = { ...record };
      for (const field of Object.keys(record)) {
        const value = record[field];
        if (!target.references.has(field) || typeof value !== 'string') continue;
        if (run.links.targetOf(value) !== undefined) continue;
        if (run.links.refusedObjectOf(value) === undefined) continue;
        delete kept[field];
        without.fields.add(field);
      }
      if (Object.keys(kept).length < Object.keys(record).length) without.records++;
      return kept;
    });
    const sources = given.map(({ source }) => source);
    const since = filledSince(given);
    /** What the write itself left out of the rows it wrote. */
    const leftOut = (
      answer: Pick<WriteCancelledError, 'lookupsLeftOut' | 'writtenWithoutFields'>,
    ): void => {
      for (const { records, fields } of answer.lookupsLeftOut) {
        without.records += records;
        for (const field of fields) without.fields.add(field);
      }
      if (answer.writtenWithoutFields) {
        without.records += answer.writtenWithoutFields.rows;
        for (const { field } of answer.writtenWithoutFields.fields) without.fields.add(field);
      }
    };
    const answerOf = (
      outcomes: readonly OperationOutcome[],
      refusal?: string,
      stopped = false,
    ): PersonAccountsGave => {
      run.ownWrites?.read(ACCOUNT, sources);
      run.ownWrites?.wrote(ACCOUNT, outcomes);
      run.ownWrites?.wrote(
        contact.objectApiName,
        outcomes.map((outcome, at) => ({ ...outcome, id: given[at]?.tie.contactId })),
      );
      const fell = outcomes.findIndex((outcome) => !outcome.success);
      const words =
        refusal ??
        (fell < 0
          ? undefined
          : `${given[fell].tie.accountId}: ${outcomes[fell].errors[0] ?? 'not updated'}`);
      const notReached = stopped ? given.length - outcomes.length : 0;
      return {
        owed: given.filter((_, at) => outcomes[at]?.success !== true),
        given: outcomes.filter(
          (outcome, at) => outcome.success && !since.none(given[at]?.tie.accountId ?? ''),
        ).length,
        ...(notReached > 0 ? { notReached } : {}),
        ...(words !== undefined ? { refusal: words } : {}),
        ...(without.records > 0
          ? { without: { records: without.records, fields: [...without.fields].sort() } }
          : {}),
      };
    };
    try {
      const answer = await this.deps.dataSync.write(accountUpdateOf(contact), rows, {
        ...(await writeRunOf(run, rows, sources, ACCOUNT)),
        leaves: since.leaves,
      });
      leftOut(answer);
      return answerOf(answer.outcomes);
    } catch (err: unknown) {
      // What was answered before the run's stop stands, and the rest is no refusal.
      if (err instanceof WriteCancelledError) {
        leftOut(err);
        return answerOf(err.written, undefined, true);
      }
      return answerOf([], err instanceof Error ? err.message : String(err));
    }
  }

  /** What the run gives the records it wrote once they are in; none where it cannot read the target. */
  private ownRecords(): OwnRecords | undefined {
    const { queryTargetRows: query, targetClock, runningUser } = this.deps;
    if (!query) return undefined;
    const read = askedWithArchived(query);
    return new OwnRecords(
      async (soql) => [...((await read(soql)) as Array<Record<string, unknown>>)],
      targetClock ?? new OrgClock({}),
      runningUser,
      // In its file, which its removal reads; the records it wrote over with those it made.
      new ChangedBefore(
        new Date(),
        (found) => this.deps.creations?.changedBefore?.(found),
        0,
        true,
      ),
    );
  }

  /** Update records of the run's own by {@link OwnRecords}, or as given where the run has none. */
  private async updateOwn(
    { own }: Pick<RunContext, 'own'>,
    { objectApiName, batchSize }: Pick<SyncObjectConfig, 'objectApiName' | 'batchSize'>,
    records: Record<string, unknown>[],
    left?: Pick<WhereLeft, 'asLeft'>,
  ): Promise<{ answers: readonly OwnRecordUpdated[] }> {
    const { dataSync } = this.deps;
    if (own) return dataSync.updateOwnRecords(own, objectApiName, records, batchSize, left);
    try {
      return { answers: await dataSync.updateRecords(objectApiName, records, batchSize) };
    } catch (err: unknown) {
      if (err instanceof WriteCancelledError) return { answers: err.written };
      throw err;
    }
  }

  /**
   * The relations of emails a write sends, tied to records the target holds:
   * see `tieEmailRelations`. The posts of a feed the platform wrote itself,
   * linked to its own: see `linkFeedPosts`. The rows of another object are
   * left as they are.
   */
  private async emailRelationsTied(
    { mode }: Pick<SyncConfig, 'mode'>,
    config: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    leftOut: RowsLeftToThePlatform,
  ): Promise<{ prepared: PreparedObject; linked: Map<string, string>; said?: LinkedSaid }> {
    const {
      describeTargetFields,
      queryTargetRows: query,
      querySourceRows: querySource,
    } = this.deps;
    if (writesFeedPosts(config)) {
      return linkFeedPosts({
        config,
        prepared,
        links: run.links,
        // A simulation keeps the emails it would send.
        simulated: run.emailsAsSent !== undefined,
        ...(query ? { query } : {}),
        ...(querySource ? { querySource } : {}),
      });
    }
    const target =
      writesEmailRelations(config) && prepared.records.length > 0
        ? await describeTargetFields?.(config.objectApiName).catch(() => undefined)
        : undefined;
    return tieEmailRelations({
      config,
      prepared,
      links: run.links,
      leftOut,
      ...(run.emailsAsSent ? { asSent: run.emailsAsSent } : {}),
      delta: mode === 'delta',
      target: target && target.creatable.size > 0 ? target : null,
      ...(query ? { query } : {}),
      ...(run.contactPoints ? { contactPoints: run.contactPoints } : {}),
    });
  }

  /**
   * The emails about to be created, each without the task it names when a
   * relation of the run is to tie it, once the tasks the others name are
   * written: see `SyncEmailTasks`. The rows of another object are left as they are.
   */
  private async emailsToWrite(
    config: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    simulated: boolean,
  ): Promise<PreparedObject> {
    const { emailTasks, links } = run;
    if (!emailTasks?.isEmails(config) || prepared.records.length === 0) return prepared;
    const { querySourceRows: source, queryTargetRows: query } = this.deps;
    const { prepared: emails, first } = await emailTasks.emailsRead(prepared, {
      copyOf: (id) => links.targetOf(id),
      relations: async (ids, where) => {
        if (!source) throw new Error('the run reads nothing of the source but its objects');
        const read = async (soql: string) => (await source(soql)) as Record<string, unknown>[];
        const relations = await relationsOfEmails(read, ids, where);
        const contacts = contactsNamed(relations, new Set([TIED_TO]));
        await this.tiePersonContacts(contacts, links, simulated);
        return relations;
      },
      notWritten: (id) =>
        links.refusedObjectOf(id) !== undefined || links.personContactHeld(id)?.named !== undefined,
      ...(query
        ? { target: async (soql: string) => (await query(soql)) as Record<string, unknown>[] }
        : {}),
    });
    if (first.length > 0) await run.writeTasksFirst?.(first);
    return emails;
  }

  /** The records of an object the run reads whose ids are among `ids`. */
  private async rowsAmong(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    const wanted = new Set(ids.map(idKeyOf));
    const rows = new Map<string, Record<string, unknown>>();
    for (const among of idLists([...ids])) {
      for (const row of await this.deps.querySource(config.sourceOrgId, objectConfig, { among })) {
        const id = typeof row['Id'] === 'string' ? idKeyOf(row['Id']) : '';
        if (wanted.has(id)) rows.set(id, row);
      }
    }
    return [...rows.values()];
  }

  /**
   * Of the tasks about to be created, those the platform wrote itself for an
   * email of the run, linked to its own and given the source's fields, out of
   * what the write sends (`SyncEmailTasks.link`). Each is one the run created,
   * for its pairs, its files and its removal: no other record of the target
   * hangs from it, and the email it goes with is the run's.
   */
  private async tasksWrittenForTheirEmails(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
    onWritten?: (
      outcomes: readonly OperationOutcome[],
      sourceIds: ReadonlyArray<string | undefined>,
    ) => void,
    written?: Map<string, string>,
  ): Promise<PreparedObject> {
    const { emailTasks, links, contactPoints } = run;
    if (!emailTasks?.isTasks(objectConfig) || prepared.records.length === 0) return prepared;
    const name = objectConfig.objectApiName;
    const described = await this.deps.describeTargetFields?.(name).catch(() => undefined);
    const target = described && described.creatable.size > 0 ? described : null;
    const asSent = prepareSyncRows({
      config: { ...objectConfig, fieldMappings: [], addOnFields: [] },
      records: prepared.records,
      target,
      run: await writeRunOf(run, prepared.records, prepared.sources, name),
    });
    const rowsOf = (read: SyncOrchestratorDeps['queryTargetRows']) =>
      read && (async (soql: string) => (await read(soql)) as Record<string, unknown>[]);
    const [query, source] = [rowsOf(this.deps.queryTargetRows), rowsOf(this.deps.querySourceRows)];
    return emailTasks.link(prepared, {
      rows: asSent.payloads.map((payload, k) => ({
        at: asSent.sentAt[k],
        payload,
        settled: asSent.settled[k],
      })),
      target,
      ...(query ? { query } : {}),
      ...(source ? { source } : {}),
      copyOf: (id) => links.targetOf(id),
      ...(run.lateTies ? { known: run.lateTies.free } : {}),
      ready: (payloads) => {
        if (contactPoints && target?.fields) {
          neutralizeSyncRows(contactPoints, name, target.fields, payloads);
        }
      },
      linked: (pairs) => {
        for (const [sourceId, id] of pairs) {
          links.noteWritten(sourceId, id);
          written?.set(sourceId, id);
        }
        const ids = pairs.map(([, id]) => id);
        this.deps.madeForTheRun?.(name, ids);
        onWritten?.(
          ids.map((id) => ({ success: true, created: true, errors: [], id })),
          pairs.map(([sourceId]) => sourceId),
        );
      },
      gave: (payload, sent) => contactPoints?.wrote(name, payload, { sent }),
      update: async (records, asLeft) => {
        await this.deps.pauseGate?.whilePaused(this.deps.signal);
        // What was answered before the run's stop stands: the rest is said not reached.
        return [...(await this.updateOwn(run, objectConfig, records, { asLeft })).answers];
      },
      stopped: () => this.deps.signal?.aborted === true,
    });
  }

  /**
   * What {@link relationsMadeWithTheirContact} would take for the source's,
   * from what the simulation noted of the contacts the run would write and
   * what the target holds of the others: read, and nothing written.
   */
  private async relationsSimulatedWithTheirContact(
    objectConfig: SyncObjectConfig,
    prepared: PreparedObject,
    run: RunContext,
  ): Promise<{ prepared: PreparedObject; linked: number; notes: string[] }> {
    const found = (query: SyncOrchestratorDeps['queryTargetRows']) =>
      this.directRelationsMet(objectConfig, prepared, run, query, true);
    const unread: string[] = [];
    const met = await found(this.deps.queryTargetRows).catch((err: unknown) => {
      unread.push(directRelationsUnreadNote(err instanceof Error ? err.message : String(err)));
      return found(undefined);
    });
    if (!met || met.found.size === 0) return { prepared, linked: 0, notes: unread };
    for (const [at, { id }] of met.found) {
      const sourceId = prepared.sourceIds[at];
      if (sourceId !== undefined) run.links.noteWritten(sourceId, id ?? sourceId);
    }
    return {
      prepared: withoutTaken(prepared, met.found),
      linked: met.found.size,
      notes: [...directRelationsNotes(met.rows, met.found, met.fields), ...unread],
    };
  }

  /**
   * Anonymize an object's rows in place, the process given back between two of
   * them: a pause holds it there, and a cancel ends the run before it writes
   * any of them.
   */
  private anonymizeRows(
    by: SyncRunAnonymizer,
    objectConfig: SyncObjectConfig,
    target: TargetWriteFields | null,
    rows: Record<string, unknown>[],
    sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): Promise<TextsUnsure> {
    return lettingOthersAnswer(
      by.anonymizing(objectConfig, target, syncMatchedOn(objectConfig), rows, sources),
      async () => {
        await this.deps.pauseGate?.whilePaused(this.deps.signal);
        if (this.deps.signal?.aborted) throw new WriteCancelledError(objectConfig.objectApiName);
      },
    );
  }

  /**
   * Read one object and make its records what the write is handed: the rows
   * left to the platform set aside, mapped, transformed, with their add-ons,
   * and on a bidirectional run of an upsert or an update every conflict with
   * the target settled by the strategy. {@link execute} writes them;
   * {@link simulate} only looks.
   *
   * @param leftOut - Receives the rows the read leaves to the platform.
   * @param asked - On a delta configuration: how the source is read, filled in
   *   with the rows the read returned and whether a bound cut it short. The
   *   target of a bidirectional run is read by the keys of those rows: a
   *   conflict is a record both orgs hold, whenever either changed it.
   * @param copied - The source records an earlier run copied, which an insert
   *   leaves as they are, by the first fifteen characters of their id.
   * @param gateReads - What the gate read of the objects, which the read of
   *   this one takes rather than reading it again ({@link GateReads}).
   * @param linked - What tells, of the source records earlier runs wrote,
   *   those they linked rather than copied ({@link RunContext.earlierLinked}).
   * @param writtenFirst - The records this run wrote already, out of the
   *   object's turn, by the first fifteen characters of their id: left out.
   * @param recordTypes - The record types of both orgs matched, asked for a
   *   record the anonymization leaves without a picklist the target requires.
   */
  private async prepare(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    leftOut: RowsLeftToThePlatform,
    asked?: ObjectRead,
    copied?: ReadonlySet<string>,
    gateReads?: GateReads,
    linked?: EarlierCopies,
    anonymizer?: SyncRunAnonymizer,
    writtenFirst?: ReadonlySet<string>,
    recordTypes?: RunContext['recordTypes'],
  ): Promise<PreparedObject> {
    // What the gate read of the object, taken once: see `GateReads`.
    const atTheGate = asked ? undefined : gateReads?.get(objectConfig.objectApiName);
    if (atTheGate) gateReads?.delete(objectConfig.objectApiName);
    const every = asked
      ? await this.deps.querySource(config.sourceOrgId, objectConfig, {
          changedSince: asked.changedSince,
          onBoundReached: (raisable) => {
            asked.cut = true;
            asked.raisable = raisable;
          },
        })
      : (atTheGate ?? (await this.deps.querySource(config.sourceOrgId, objectConfig)));
    if (asked) asked.rows = every.length;
    const read =
      writtenFirst && writtenFirst.size > 0
        ? every.filter(({ Id: id }) => typeof id !== 'string' || !writtenFirst.has(idKeyOf(id)))
        : every;
    if (asked && (asked.changedSince !== undefined || asked.cut)) {
      anonymizer?.readsPartOf(objectConfig.objectApiName);
    }
    const matchField = objectConfig.externalIdField ?? 'Id';
    // The field the write finds its record by, which a conflict is matched on:
    // an update goes by id, whatever External ID its object also names.
    const addressedField = targetKeyOf(objectConfig) ?? matchField;

    // An encrypted field the source's user reads masked goes nowhere: the
    // value read is the mask, which the run copied into the target. Named in
    // the object's result.
    const maskedOf = this.deps.maskedSourceFields;
    const masked: readonly string[] =
      read.length > 0 && maskedOf
        ? await maskedOf(objectConfig.objectApiName).catch((): readonly string[] => [])
        : [];
    const encryptedLeftOut = masked.filter((field) =>
      read.some((record) => Object.prototype.hasOwnProperty.call(record, field)),
    );
    for (const record of read) for (const field of encryptedLeftOut) delete record[field];
    const leftOutNamed =
      encryptedLeftOut.length > 0 ? { encryptedLeftOut, ...encryptedUnreadOf(maskedOf) } : {};

    // What the platform writes itself is left out of a write that creates
    // records, and said: see `writtenByThePlatform`. Sent, a tracked change is
    // refused — "Cannot directly insert FeedItem with type TrackedChange". An
    // update or a delete creates none, and the target says whether it takes
    // it, but for the copies of an event (`leavesRowsOut`). What hangs from a
    // tracked change is left to the write: a sync copies ids as it reads them,
    // and the target may hold the change a comment answers.
    const creates = objectConfig.operation === 'insert' || objectConfig.operation === 'upsert';
    const kept = leavesRowsOut(objectConfig)
      ? leftOut.keep(objectConfig.objectApiName, read)
      : read;
    // What an earlier run copied stays as it is: inserted again, it was a
    // second copy of every record each time the configuration ran.
    const sourceRecords =
      copied && copied.size > 0 && objectConfig.operation === 'insert'
        ? kept.filter(
            (record) => !(typeof record.Id === 'string' && copied.has(idKeyOf(record.Id))),
          )
        : kept;
    const alreadyCopied = kept.length - sourceRecords.length;
    // Of them, those an earlier run linked rather than copied, and to what.
    const leftLinked =
      alreadyCopied > 0 && linked
        ? linked.linkedAmong(
            kept.flatMap(({ Id: id }) =>
              typeof id === 'string' && copied?.has(idKeyOf(id)) === true ? [id] : [],
            ),
          )
        : [];
    const alreadyLinked = leftLinked.length;
    const alreadyLinkedToCopies = (await linked?.ofLinked(leftLinked)) ?? [];

    if (sourceRecords.length === 0) {
      return {
        read: read.length,
        records: [],
        sourceIds: [],
        sources: [],
        conflicts: [],
        unsettled: [],
        matchField: addressedField,
        alreadyCopied,
        alreadyLinked,
        alreadyLinkedToCopies,
        ...leftOutNamed,
      };
    }

    const mapped = sourceRecords.map((record) =>
      this.deps.fieldMapping.apply(record, objectConfig.fieldMappings, objectConfig.excludedFields),
    );
    // Anonymized as mapped, under the target's names, before the transforms
    // and the add-ons, whose values are the configuration's own; and before a
    // bidirectional run compares them with the target's, which holds the
    // pseudonyms an earlier run wrote.
    /** Per row, its texts that may say a name the source did not give: see `textsLeftOut`. */
    let unsure: ReadonlyArray<ReadonlySet<string> | undefined> | undefined;
    /** Per row, the values given in the required picklists the anonymization emptied. */
    let given: Awaited<ReturnType<typeof fillEmptiedLists>> = new Map();
    if (anonymizer) {
      const target = this.deps.describeTargetFields
        ? await this.deps.describeTargetFields(objectConfig.objectApiName).catch(() => null)
        : null;
      await anonymizer.namesFor(objectConfig, target, mapped, sourceRecords);
      const emptied = emptiedSince(mapped, target?.requiredLists?.keys() ?? []);
      unsure = await this.anonymizeRows(anonymizer, objectConfig, target, mapped, sourceRecords);
      given = await fillEmptiedLists({
        objectApiName: objectConfig.objectApiName,
        rows: mapped,
        emptied,
        target,
        lists: new RequiredLists(this.deps.refusalReads),
        recordTypes,
      });
      anonymizer.noteLeftOut(objectConfig, encryptedLeftOut, mapped);
    }
    const mappedRecords = mapped.map((record) =>
      this.deps.transformPipeline.transformRecord(record, objectConfig),
    );

    // Nor does a record it creates carry a lookup the platform fills in
    // itself: an email's task, unless the email is on a case. Sent with the id
    // read from the source, the email is refused, "you cannot modify this
    // field". See `lookupsThePlatformFills`.
    let recordsWithAddOns = mappedRecords.map((record) => {
      const withAddOns = this.deps.fieldMapping.applyAddOns(record, objectConfig.addOnFields);
      return creates
        ? withoutWhatThePlatformFills(objectConfig.objectApiName, withAddOns)
        : withAddOns;
    });
    anonymizer?.noteGiven(objectConfig.objectApiName, givenStillHeld(given, recordsWithAddOns));

    let conflicts: ConflictRecord[] = [];
    let finalRecords = recordsWithAddOns;
    let writable: ReadonlySet<string> | null = null;
    const textsIfCreated = new Map<string, Record<string, unknown>>();

    // The strategy settles what a write puts over a record the target holds,
    // which an upsert finds by its key and an update by its id. An insert
    // creates a record whatever the target holds: settled, a copy between two
    // sandboxes of one production, whose ids match, went in as a second
    // record carrying the target's values. A delete writes no value.
    if (config.direction === 'bidirectional' && writesOverHeld(objectConfig)) {
      const targetRecords = await this.deps.queryTarget(
        config.targetOrgId,
        objectConfig,
        addressedField,
        keysCarried(recordsWithAddOns, addressedField),
      );
      // Compared without the encrypted fields the source read leaves out: a
      // field the source no longer carries differs from every record's, and
      // the target's value, which may be its own mask, was written back.
      for (const record of targetRecords) {
        for (const field of encryptedLeftOut) delete record[field];
      }

      const described = await this.deps
        .describeTargetFields?.(objectConfig.objectApiName)
        .catch(() => undefined);
      conflicts = this.deps.conflictResolver.detectConflicts(
        recordsWithAddOns,
        targetRecords,
        addressedField,
        described?.fields?.find((field) => field.name === addressedField)?.caseSensitive === true,
      );
      if (anonymizer && unsure) {
        const left = await this.textsLeftOutOf(
          config,
          objectConfig,
          recordsWithAddOns,
          unsure,
          addressedField,
          { conflicts, held: targetRecords },
        );
        conflicts = left.conflicts;
        finalRecords = recordsWithAddOns = left.records;
        anonymizer.noteTextsLeft(objectConfig.objectApiName, left.left);
      }
      writable = described?.creatable ?? null;

      if (conflicts.length > 0) {
        const resolved = this.deps.conflictResolver.resolve(
          conflicts,
          config.conflictStrategy,
          settlesByDate(config)
            ? ownWritesOf(this.deps.ownWrites, config, objectConfig.objectApiName)
            : [],
        );

        // What the target keeps is left out of the row, never copied into it:
        // see `ResolvedRecord.leftToTarget`.
        const keptBy = new Map(resolved.map((r) => [r.recordId, new Set(r.leftToTarget)]));
        finalRecords = recordsWithAddOns.map((record) => {
          const kept = keptBy.get(String(record[addressedField] ?? ''));
          if (!kept || kept.size === 0) return record;
          return Object.fromEntries(Object.entries(record).filter(([field]) => !kept.has(field)));
        });
      }
    } else if (anonymizer && unsure && objectConfig.operation !== 'delete') {
      const left = await this.textsLeftOutOf(
        config,
        objectConfig,
        recordsWithAddOns,
        unsure,
        addressedField,
      );
      finalRecords = recordsWithAddOns = left.records;
      anonymizer.noteTextsLeft(objectConfig.objectApiName, left.left);
      for (const [at, texts] of left.ifCreated) {
        const { Id } = sourceRecords[at];
        if (typeof Id === 'string') textsIfCreated.set(Id, texts);
      }
    }

    return {
      read: read.length,
      records: finalRecords,
      sourceIds: sourceRecords.map((record) =>
        typeof record.Id === 'string' ? record.Id : undefined,
      ),
      sources: sourceRecords,
      conflicts,
      unsettled: recordsWithAddOns,
      matchField: addressedField,
      ...(conflicts.length > 0 ? { writable } : {}),
      ...(textsIfCreated.size > 0 ? { textsIfCreated } : {}),
      alreadyCopied,
      alreadyLinked,
      alreadyLinkedToCopies,
      ...leftOutNamed,
    };
  }

  /**
   * The rows of an object without the texts that may say a name the source
   * did not give the run (`leaveTextsOut`). Which rows the target holds is
   * asked of it only where a text it requires is left out of one: that text
   * is made up on a record the run creates, never written over one the target
   * holds. Where that cannot be told, it is left out alone, and the target
   * refuses the record it would have created.
   *
   * @param compared - Of a bidirectional run: what differs from the target's
   *   records, and these records.
   */
  private async textsLeftOutOf(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    records: readonly Record<string, unknown>[],
    unsure: ReadonlyArray<ReadonlySet<string> | undefined>,
    keyField: string,
    compared?: { conflicts: ConflictRecord[]; held: readonly Record<string, unknown>[] },
  ): Promise<TextsLeftOut> {
    const described = await this.deps
      .describeTargetFields?.(objectConfig.objectApiName)
      .catch(() => undefined);
    const required = requiredTextsOf(described?.fields ?? []);
    const byCase = described?.fields?.find((f) => f.name === keyField)?.caseSensitive === true;
    const { operation } = objectConfig;
    const keyOf = (record: Record<string, unknown>): string | null =>
      simulationKey(record[keyField], byCase);
    let heldKeys: ReadonlySet<string> | undefined;
    if (compared) {
      heldKeys = new Set(compared.held.flatMap((record) => keyOf(record) ?? []));
    } else if (operation === 'upsert' && syncMatchKeyOf(objectConfig) === undefined) {
      const asked = records.filter((_, at) =>
        [...(unsure[at] ?? [])].some((field) => required.has(field.toLowerCase())),
      );
      const keys = keysCarried(asked, keyField);
      if (keys.length > 0) {
        const find = this.deps.findInTarget;
        heldKeys =
          find &&
          (await askedByKey(keys, byCase, async (asked) =>
            find(config.targetOrgId, objectConfig, keyField, asked),
          ).then(
            (held) => new Set(held.keys()),
            () => undefined,
          ));
      }
    }
    return leaveTextsOut({
      objectConfig,
      records,
      unsure,
      ...(compared ? { conflicts: compared.conflicts } : {}),
      keyField,
      held: (at) => {
        if (operation === 'insert') return false;
        if (operation === 'update') return true;
        return heldKeys?.has(keyOf(records[at]) ?? '');
      },
      required,
    });
  }

  /**
   * The files of every object of a configuration that copies them, found and
   * measured before anything is written: each object from the read the run
   * will make of it — on a delta read, from its watermark. `undefined` for a
   * configuration that copies none, which reads no file at all.
   *
   * @throws {SyncFilesRefusedError} When the run may not copy files: see `planRunFiles`;
   *   or when it anonymizes its records and the files were not accepted as they are.
   */
  private async planFiles(
    config: SyncConfig,
    objects: readonly SyncObjectConfig[],
    load: DeltaRun | undefined,
  ): Promise<SyncFilePlan | undefined> {
    const option = config.files;
    if (!option) return undefined;
    // A file cannot be anonymized: a run that anonymizes its records copies
    // their files as the source holds them, content and name, once the user
    // accepted it — as a Forge clone does (`fileCopyRefusal`). Sync copied
    // them unasked, while it said every personal field was anonymized.
    const anonymizes = syncAnonymizes(config, this.deps.anonymization?.mode);
    if (fileCopyRefusal(anonymizes, option.acceptedAsIs === true) !== null) {
      throw new SyncFilesRefusedError(SYNC_FILES_AS_IS_REFUSAL, 'FILES_NOT_ACCEPTED');
    }
    const deps = this.deps.files;
    if (!deps) {
      throw new SyncFilesRefusedError(
        'This session cannot copy files: it reads no file content or file storage. ' +
          'Nothing was read or written.',
        'FILES_NOT_COPYABLE',
      );
    }
    return planRunFiles({
      config,
      option,
      deps,
      tie: (objectConfig, sourceIds) => this.tieToTarget(config, objectConfig, sourceIds),
      objects: await Promise.all(
        objects.map(async (objectConfig) => {
          const plan = load === undefined ? null : await this.planOf(config, objectConfig, load);
          return {
            objectConfig,
            ...(plan?.read === 'delta'
              ? {
                  changedSince: changedSinceLiteral(plan.since, plan.readAt),
                  ...(plan.filesSeen !== undefined ? { filesSeen: plan.filesSeen } : {}),
                }
              : {}),
          };
        }),
      ),
    });
  }

  /**
   * The copies an earlier run made in the target of `sourceIds`, records this
   * run does not write: each tied by the key the object's write matches on,
   * computed by the same mapping and transforms the write applies, as a
   * deletion is tied. The files those records gained since the last run go to
   * their copies. A record whose key ties it to no target record, or to more
   * than one, is left out.
   */
  private async tieToTarget(
    config: SyncConfig,
    objectConfig: SyncObjectConfig,
    sourceIds: readonly string[],
  ): Promise<TiedRecords> {
    const reads = this.deps.deltaReads;
    const files = this.deps.files;
    if (!reads || !files) return { held: new Map(), refused: 'the target cannot be asked' };
    const key = deletionKeyOf(objectConfig);
    if ('refused' in key) return { held: new Map(), refused: key.refused };
    const name = objectConfig.objectApiName;
    const keys = new Map<string, string | number | boolean>();
    if (key.sourceField === 'Id') {
      for (const id of sourceIds) keys.set(id, id);
    } else {
      const object = sanitizeSoqlObjectName(name);
      const field = assertSoqlIdentifier(key.sourceField);
      for (const list of idLists(sourceIds)) {
        const rows = await files.copy.queryRecords(
          config.sourceOrgId,
          `SELECT Id, ${field} FROM ${object} WHERE Id IN (${list})`,
        );
        for (const row of rows) {
          const mapped = this.deps.fieldMapping.apply(
            row,
            objectConfig.fieldMappings,
            objectConfig.excludedFields,
          );
          const value = this.deps.transformPipeline.transformRecord(mapped, objectConfig)[
            key.keyField
          ];
          if (typeof row.Id === 'string' && simulationKey(value) !== null) {
            keys.set(row.Id, value as string | number | boolean);
          }
        }
      }
    }
    if (keys.size === 0) return { held: new Map() };
    const found = await reads.targetIdsByKey(name, key.keyField, [...new Set(keys.values())]);
    const held = new Map<string, string>();
    for (const [sourceId, value] of keys) {
      const ids = found.get(simulationKey(value) as string) ?? [];
      if (ids.length === 1) held.set(sourceId, ids[0]);
    }
    return { held };
  }
}

/**
 * What a write adds to its configuration's pairs (`idMap`): each record an
 * insert or an upsert wrote — created or updated — and each it linked to a
 * record the target holds (`linkedRecordOf`), by its source id. An update
 * finds its record by the source's id, which names it in both orgs already.
 */
function linkPairs(
  objectConfig: Pick<SyncObjectConfig, 'operation' | 'matchKey'>,
  outcomes: readonly OperationOutcome[],
  sourceIds: ReadonlyArray<string | undefined>,
): { written: SyncLinkPair[]; linked: SyncLinkPair[]; found: SyncLinkPair[] } {
  const operation = objectConfig.operation;
  const written: SyncLinkPair[] = [];
  const linked: SyncLinkPair[] = [];
  /** Of an object matched on fields, the records the key found, which the run wrote over. */
  const found: SyncLinkPair[] = [];
  const keyed = syncMatchKeyOf(objectConfig) !== undefined;
  if (operation !== 'insert' && operation !== 'upsert' && !keyed) return { written, linked, found };
  outcomes.forEach((outcome, at) => {
    const sourceId = sourceIds[at];
    if (sourceId === undefined) return;
    if (outcome.success && typeof outcome.id === 'string' && outcome.id !== '') {
      if (keyed && outcome.created !== true) found.push([sourceId, outcome.id]);
      else written.push([sourceId, outcome.id]);
      return;
    }
    const target = linkedRecordOf(operation, outcome);
    if (target !== undefined) linked.push([sourceId, target]);
  });
  return { written, linked, found };
}

/**
 * `result`, its key's fields kept as read named, when the object is matched
 * on fields: the run writes them as the source holds them.
 */
function withKeptAsRead(result: SyncObjectResult, keptAsRead: readonly string[]): SyncObjectResult {
  return result.matchKey
    ? { ...result, matchKey: { ...result.matchKey, keptAsRead: [...keptAsRead] } }
    : result;
}

/** A record to create, without the lookups the platform fills in itself. */
function withoutWhatThePlatformFills(
  objectApiName: string,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const filled = lookupsThePlatformFills(objectApiName, record);
  if (filled.length === 0) return record;
  const kept = { ...record };
  for (const field of filled) delete kept[field];
  return kept;
}

/**
 * An object's result, with the rows its read left to the platform counted as
 * skipped and each kind said, as `leftToThePlatformNote` words it.
 */
function withRowsLeftOut(
  result: SyncObjectResult,
  leftOut: RowsLeftToThePlatform,
): SyncObjectResult {
  const counts = leftOut.counts(result.objectApiName);
  if (counts.length === 0) return result;
  return {
    ...result,
    skipped: result.skipped + counts.reduce((sum, { count }) => sum + count, 0),
    errors: [
      ...result.errors,
      ...counts.map(({ why, count }) => leftToThePlatformNote(count, why)),
    ],
  };
}

/**
 * Create an empty result for an object with no records to sync.
 */
function createEmptyResult(objectConfig: SyncObjectConfig): SyncObjectResult {
  return {
    objectApiName: objectConfig.objectApiName,
    operation: objectConfig.operation,
    processed: 0,
    success: 0,
    failed: 0,
    skipped: 0,
    conflictCount: 0,
    errors: [],
  };
}

/** The result of an object whose write a stop cut short: the records it wrote before, and how many it never sent. */
function resultOfStopped(
  objectConfig: SyncObjectConfig,
  err: WriteCancelledError,
): SyncObjectResult {
  return {
    ...buildObjectResult(
      objectConfig.objectApiName,
      objectConfig.operation,
      err.written,
      err.notes,
      err.lookupsLeftOut,
      err.writtenWithoutFields,
    ),
    ...(err.notSent > 0 ? { notSent: err.notSent } : {}),
  };
}

/**
 * The result of a run a cancel stopped: the objects it reached, and a status
 * that is never `success`, since the objects after the cancel were not synced.
 * `error` names them, for the history entry that says why the run ended early.
 */
export function stoppedResult(
  configId: string,
  operationId: string,
  objectResults: SyncObjectResult[],
  startTime: number,
  notReached: readonly SyncObjectConfig[],
  reason?: string,
): SyncExecutionResult {
  const reached = determineStatus(objectResults) === 'failure' ? 'failure' : 'partial';
  const names = notReached.map((o) => o.objectApiName);
  const before =
    names.length > 0
      ? `Cancelled before ${names.join(', ')} ${names.length === 1 ? 'was' : 'were'} synced.`
      : 'Cancelled.';
  return {
    ...buildResult(configId, operationId, objectResults, startTime, reached),
    cancelled: true,
    error: reason ? `${reason} ${names.length > 0 ? before : ''}`.trim() : before,
  };
}

/** Why a run stopped before it gave person accounts what their contacts hold. */
export function personAccountsNotGiven(count: number): string {
  return (
    `Cancelled before ${count} person account${count === 1 ? ' was' : 's were'} given the fields ` +
    `of ${count === 1 ? 'its' : 'their'} contact: the next run gives them.`
  );
}

/** Why a run stopped while the files of an object's records were copied. */
export function filesNotCopied(objectConfig: SyncObjectConfig): string {
  return (
    `Cancelled while the files of ${objectConfig.objectApiName} were copied: those copied stay ` +
    'in the target, the others are copied by the next run.'
  );
}

/**
 * Determine the overall status from individual object results.
 *
 * @param namesMissing - The run anonymized, and the source did not give it all
 *   the names it reads the texts for: one it wrote may still name someone.
 */
function determineStatus(
  results: SyncObjectResult[],
  namesMissing = false,
): 'success' | 'partial' | 'failure' {
  if (results.length === 0) {
    return 'success';
  }

  const allFailed = results.every((r) => r.failed > 0 && r.success === 0);
  if (allFailed) {
    return 'failure';
  }

  // A deletion the target refused, or a deletion pass that could not run, is
  // an object the run did not finish, however its records were written.
  // So is one whose files were not all copied: the target lacks them.
  // So is one that could not read, or set, the lookups its records were owed,
  // or that left one as the target holds it for want of knowing who put it there,
  // or whose records linked to one the platform made were refused the source's
  // fields: a role is not in the target.
  const hasFailed = results.some(
    (r) =>
      r.failed > 0 ||
      deletionsFell(r.delta) ||
      (r.files?.failed ?? 0) > 0 ||
      owedFell(r.lookupsFromEarlierRuns) ||
      (r.lookupsLeftOut ?? []).some(({ reason }) => reason === 'whoseNotKnown') ||
      directRelationsFell(r.directRelations) ||
      r.personContacts?.refusal !== undefined ||
      r.personContacts?.notReached !== undefined ||
      r.writtenByThePlatform?.refusal !== undefined ||
      (r.linkedWithout?.length ?? 0) > 0 ||
      (r.emailTasksLeft ?? 0) > 0,
  );
  if (hasFailed || namesMissing) {
    return 'partial';
  }

  return 'success';
}

/** Whether an object's deletions were not all carried: refused, or never read. */
function deletionsFell(delta: SyncDeltaOutcome | undefined): boolean {
  return delta !== undefined && (delta.deleteFailed > 0 || delta.deletionError !== undefined);
}

/**
 * Build the final SyncExecutionResult.
 */
function buildResult(
  configId: string,
  operationId: string,
  objectResults: SyncObjectResult[],
  startTime: number,
  status: 'success' | 'partial' | 'failure',
): SyncExecutionResult {
  let totalProcessed = 0;
  let totalSuccess = 0;
  let totalFailed = 0;
  let totalSkipped = 0;

  for (const r of objectResults) {
    totalProcessed += r.processed;
    totalSuccess += r.success;
    totalFailed += r.failed;
    totalSkipped += r.skipped;
  }

  return {
    configId,
    operationId,
    status,
    objectResults,
    totalProcessed,
    totalSuccess,
    totalFailed,
    ...mayHaveWrittenOf(objectResults.map(({ errors }) => errors)),
    totalSkipped,
    duration: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}
