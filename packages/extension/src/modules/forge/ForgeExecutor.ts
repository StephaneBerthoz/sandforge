import type {
  CurrencyReplaced,
  ForgeContactPointsReport,
  ForgeCreatedRecords,
  ForgeDecisionApplied,
  ForgeExecutionError,
  ForgeGap,
  ForgeRecordTypeMapping,
  ForgeFieldExclusionUnmatched,
  ForgeFieldNotWritten,
  ForgeFieldsAnonymized,
  NamesInTexts,
  ForgeFieldsLeftOut,
  ForgeFileObject,
  ForgeFileObjectReport,
  ForgeFilesReport,
  ForgeFileUnderWay,
  ForgeGraph,
  ForgeGraphEdge,
  ForgeGraphNode,
  ForgeLookupsOwed,
  ForgeParentsNotCopied,
  ForgeLookupsLeftEmpty,
  ForgeNodeStatus,
  ForgeOrphanParentsCapped,
  ForgeOrphanParentsCopied,
  ForgeParentsLeftAlone,
  ForgeOwnersChoice,
  ForgeOwnersReport,
  ForgePicklistValuesChanged,
  ForgeReadRecords,
  ForgeRemapObjectCounts,
  ForgeRootsFrom,
  ForgeRunRoots,
  ForgeWrittenBetween,
  ForgeArticles,
  ForgeDirectRelations,
  ForgeSentAgainForALock,
  ForgeWrittenWithoutFields,
  RecordTypeGiven,
  WholeOrgSample,
  WholeOrgSampleLimit,
  WholeOrgSampleResult,
  ForgeSampleOptions,
  ForgeSamplingProgress,
} from '@sandforge/shared';
import {
  BYTES_PER_MB,
  FORGE_SAMPLE_DEFAULTS,
  fileCopyRefusal,
  followedEdges,
  isFileContentField,
} from '@sandforge/shared';
import { IdRemapper } from './IdRemapper.js';
import { FieldsNotWritten, definitionsOfOrg, rowsSentIn } from './fieldsNotWritten.js';
import {
  DUPLICATE_RULE_FALLBACK_OBJECTS,
  FORGE_BULK_MIN_ROWS,
  FORGE_REST_ONLY_OBJECTS,
  ForgeBatchStrategy as ForgeBatchStrategyService,
} from './ForgeBatchStrategy.js';
import { isNotFound } from './ForgeMetadataDiff.js';
import { isNeverCopied, isNeverCopiedWhenPicked } from './excludedObjects.js';
import type { ChildRelationship } from './GraphDiscoveryService.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import { StandardAmounts } from '../../core/common/standardPriceAmounts.js';
import {
  READ_RETRIES,
  READ_RETRY_DELAY_MS,
  isExpiredCursor,
  isPassingFailure,
  sleep,
} from '../../core/common/passingFailure.js';
import { ARCHIVED_ACTIVITIES } from '../../core/removal/tableIds.js';
import { logger } from '../../logger.js';
import type { SaveErrorDetail, SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { asId18 } from '../../core/common/salesforceId.js';
import { objectsNamedBy } from '../../core/common/keyPrefixes.js';
import { RecordScopeCache } from './RecordScopeCache.js';
import { ScopedSoqlBuilder } from './ScopedSoqlBuilder.js';
import { ReferenceDataMapper } from './ReferenceDataMapper.js';
import { CONCURRENT_DESCRIBE_LIMIT } from './orgConcurrency.js';
import {
  RecordTypeMapper,
  namesMasterRecordType,
  warnUnmappedRecordType,
} from '../sync/RecordTypeMapper.js';
import {
  RECORD_TYPE_READ_BACK_IDS,
  givenRecordTypeId,
  predictedRecordTypeOf,
  recordTypeGivenOf,
  recordTypeReadBackSoql,
  recordTypesReadBack,
} from '../../core/metadata/recordTypeGiven.js';
import type { RecordTypeMapping } from '../sync/RecordTypeMapper.js';
import { resolveStageConfig, type ForgeStageConfig } from './stages/ForgeStageConfig.js';
import {
  DecisionTally,
  recordTypeDecisionMappings,
  withRecordTypeDecisions,
  type ForgeRunDecisions,
  type RecordTypesOfAnObject,
} from './stages/RunDecisions.js';
import {
  CURRENCY_FIELD,
  SIMULATION_DECISIONS,
  SimulationGaps,
  currencyGapOf,
  picklistGapsOfRows,
  recordTypeGapOf,
  requiredLeftEmpty,
  rowGapsOf,
} from './stages/SimulationGaps.js';
import {
  buildNodeQuery,
  cappedQuery,
  CATALOG_OBJECTS,
  CATALOG_READ_ORDER,
  catalogBeyond,
  columnsToRead,
  fieldsToSelect,
  followsToItsParent,
  matchFieldExclusions,
  ordersTheWrite,
  PRODUCT_OBJECT,
  queryNodeRecords,
  readsFromAbove,
  seedOwnIds,
  seedScopeCache,
  sortNodesAskedAgain,
  sortNodesForExecution,
  withObjectsLeftOut,
  withWhatTheFieldsSayOfEdges,
  type CatalogNodeAskedAgain,
  type NodeQueryInput,
  type NodeQueryResult,
} from './stages/ScopeResolver.js';
import { ownerOfAParent } from './stages/parentOwner.js';
import { bringsItsParentAlone, scopeOfTheRun } from './stages/ParentsBrought.js';
import { sayWhatFiltersLeftOut } from './stages/LeftOutByFilter.js';
import { sayPeopleNotInThePlan } from './peopleNotInThePlan.js';
import { sayWhatIsLeftOut } from './stages/LeftOutOfScope.js';
import { RowsNoStatusNeeds, noteReadUnder, sayWhatIsPastTheGraph } from './stages/PastTheGraph.js';
import { leaveOutRootsNotRead } from './stages/RootsRead.js';
import { leaveUntied, leaveUntiedOfTheRound } from './stages/EmailRelationsTied.js';
import { directRelationsOfTheTables, relationsAtTheGate } from './stages/relationsAtTheGate.js';
import {
  PERSON_CONTACT_NOT_SENT,
  RecordsNotWritten,
  rowsThatNeedOne,
  withParentRefused,
} from './stages/recordsNotWritten.js';
import { leftByAnEarlierPart, lostSince, refusedEarlierReports } from './stages/refusedEarlier.js';
import { keysByValueSent } from './stages/mappedNames.js';
import {
  listPricesNote,
  noteOrderPrices,
  orderPricesSaid,
  takeStandardAmounts,
} from './stages/orderLinePrices.js';
import { SimulatedPrices } from './stages/simulatedPrices.js';
import {
  rolesWithTheirOpportunityNote,
  tasksWithTheirEmailNote,
  teamLinkedNote,
  withTheirAccountNote,
  writtenIn,
} from './stages/platformNotes.js';
import { sayArchivedActivities } from './stages/ArchivedActivities.js';
import { referenceDataUnmatchedSamples } from './stages/ReferenceDataReport.js';
import { OrphanExpander } from './stages/OrphanExpander.js';
import {
  OPPORTUNITY_LINE_OBJECT,
  OPPORTUNITY_OBJECT,
  PAIRED_PRODUCT_FIELD,
  QUOTE_FIELD,
  QUOTE_LINE_OBJECT,
  SYNCED_QUOTE_FIELD,
  copiesOfTheLines,
  fieldsTheCopyLacks,
  quoteLinesUnder,
  syncCopiesNote,
  type QuoteLineToPair,
} from './stages/SyncedQuoteLines.js';
import {
  inPagesOf,
  pagesOfStatement,
  readingInColumnGroups,
  rowsHeldBy,
  rowsOfStatement,
} from './stages/PagedRows.js';
import { leaveWhatIsHeld } from './stages/heldValues.js';
import { explainRefusedUnread, fitToTheRecordsHeld, sayHeldUnread } from './stages/UpsertedOver.js';
import { SimulatedSecondPass, type JudgesTheSecondPass } from './stages/SimulatedSecondPass.js';
import { simulatedWrites } from './stages/SimulatedWrites.js';
import { ShortOfRows } from './stages/ShortOfRows.js';
import { giveBackTheJournals, StatusRestorer } from './stages/StatusRestorer.js';
import { firstColumns, idsPerStatement } from '../../core/common/wideRead.js';
import { FORGE_QUERY_MAX_RECORDS } from './queryAllPages.js';
import {
  ContactPointNeutralizer,
  FICTIONAL_NUMBERS,
  contactPointFieldsOf,
  unreachableFieldsOf,
} from './stages/ContactPointNeutralizer.js';
import {
  cleanNodeRecords,
  describeTargetFieldSets,
  intersect,
  settledTargetFieldSets,
  type CleanedRecord,
  type CleanNodeRecordsInput,
  type SettledTargetFieldSets,
  type TargetFieldSets,
} from './stages/RecordCleaner.js';
import {
  PicklistChangeTally,
  RecordTypePicklistReads,
  picklistChangesNote,
  recordTypeReadSample,
  type PicklistField,
  type RecordTypeReadNote,
  type RecordTypeValues,
} from './stages/RecordTypePicklists.js';
import { requiredChoicesOf } from './stages/requiredPicklists.js';
import {
  recordTypeGivenOfTally,
  withoutRecordTypeWhy,
  type RecordTypeTally,
} from './stages/recordTypeTally.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { withCurrenciesRead } from './currencyRequests.js';
import { countOrphanParentCopied, parentsBroughtOf } from './stages/orphanParentsCopied.js';
import { parentsForNobody } from './stages/parentsForNobody.js';
import { withParentsFetched } from './stages/parentsFetched.js';
import { asTheTargetRequires, targetMayRequireMore } from './stages/targetRequiredLookups.js';
import { singlePassOrder, writeOrderByFields } from './stages/writeOrder.js';
import {
  CurrencyReplacementTally,
  currencyFieldsOf,
  currencyReplacementsNote,
  readRunCurrencies,
  followsItsParentsCurrency,
  replacementCurrency,
  CURRENCY_FOLLOWS,
  CURRENCY_REQUESTS_MOST,
  type CurrencyChange,
  type RunCurrencies,
} from '../../core/common/recordCurrencies.js';
import {
  LINES_PRICED,
  LINE_PRICE_FIELD,
  describePriceCurrencies,
  priceInCurrency,
  priceKeyOf,
  pricesToAsk,
  settlePriceCurrencies,
  wantedAt,
  type PriceCurrencyInput,
  type PriceCurrencySaid,
} from './stages/PriceCurrencies.js';
import {
  ArticlePublisher,
  articlesLeftToPublish,
  type PublishArticle,
} from './stages/ArticlePublisher.js';
import {
  BatchWriter,
  addWrittenWithoutFields,
  carriesRecordTypeId,
  emptyBatchWriteResult,
  noteRefused,
  summarizeRecordForError,
  writtenWithoutFieldsNote,
  type BatchWriteResult,
  type BulkTransport,
  type PendingFkUpdate,
  type TableUpsertKeys,
  type WrittenWithoutFields,
} from './stages/BatchWriter.js';
import {
  draftsAgainFor,
  draftsLeftAtAStop,
  oweStatusesWrittenBefore,
  StatusesLookedAt,
  type StatusOrg,
  type StatusOwed,
} from './stages/DraftStatuses.js';
import { owedAsRead } from './stages/LookupsAsRead.js';
import { leftAsSetIn, valueSetByOthersNote } from './stages/LookupsLeftOwed.js';
import { isToBeSet, nameLookupsLeft } from './stages/lookupsAtTheStop.js';
import type { LookedAtIn } from './stages/RetriedRows.js';
import { withoutThoseFilledInSince } from './stages/InsertOnlyLookups.js';
import { oweLookupsOfRowsWrittenBefore, owedToThePass } from './stages/LookupsOwedAgain.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
  EMAIL_MESSAGE,
  OPPORTUNITY_CONTACT_ROLE,
  PERSON_CONTACT_FIELD,
  RowsLeftToThePlatform,
  STATUS_LIFECYCLES,
  STATUS_NEEDS_CHILDREN,
  TASK,
  TEAM_USER_FIELD,
  draftStartOf,
  flagsNotKeptNote,
  isOpportunityTeamObject,
  isPersonAccountRow,
  isPrimaryRole,
  leftToThePlatformNote as leftOutNote,
  leftToThePlatformReason,
  leftToThePlatformSummary,
  contactRolesOf,
  opportunityTeamOf,
  personContactsOfAccounts,
  platformRolesOf,
  rolesMadeAlikeWords,
  rolesThePlatformWrites,
  statusCategories,
  waitsForItsTask,
  withFlagsNotKept,
  writtenWithWords,
  type FlagsNotKept,
  type OpportunityTeamRows,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { UNSCOPED_NO_PARENT_REASON } from './ScopedSoqlBuilder.js';
import { rowsSent, type CalendarRowsNotSent } from '../../core/common/calendarRows.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { asThePlatformMade } from '../../core/common/fillWhereLeft.js';
import { OwnRecords, takenOf } from '../../core/common/ownRecords.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { idLists } from '../dataops/RecordRemoval.js';
import {
  inactiveOwnersOf,
  whatTheTargetHolds,
  writesInactiveOwnersOnce,
  type TargetHeldLookup,
  type TargetHoldsAnswer,
} from './stages/TargetHolds.js';
import {
  isHeldOnceRead,
  objectsTheTargetLacks,
  rowsOfNobodyThere,
  whyNotInvited,
  type HeldOnceRead,
} from './stages/usersInLookups.js';
import {
  OwnersInTarget,
  OwnersRead,
  countOwners,
  emptyOwnersTally,
  ownersNamed,
  ownersReportOf,
  type OwnersTally,
} from './ownersInTarget.js';
import { NOTHING_WRITTEN, ownerMapRefusalOf } from './ownerMapRefusal.js';
import { nodeTheRunAdds } from './nodeTheRunAdds.js';
import { objectsRead, objectsWritten } from './objectsMet.js';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_OBJECT,
  STANDARD_PRICEBOOK_SOQL,
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  isPricebookEntry,
  isRequiredLookup,
  isSettableField,
  splitStandardPricebookEntries,
  keptPricebookEntries,
  type KeptPricebookEntries,
  type PricebookEntryKey,
} from '@sandforge/shared';
import {
  CycleFkPass,
  RecordsOwingAcrossParts,
  patchCycleFkUpdates,
  type CycleFkPatchInput,
} from './stages/CycleFkPatcher.js';
import type { CallsSentAgainFor } from '../../core/common/callsSentAgain.js';
import {
  limitSplitting,
  type CallOp,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';
import {
  bytesOf,
  copiedByTheRunRetried,
  copyFiles,
  dryRunLine,
  fileRequestsOf,
  filesRunError,
  ForgeFilesRefusedError,
  lookupFailure,
  plannedFilesReport,
  remainingStorageBytes,
  selectFiles,
  storageShortfall,
  takeUpFilesCopiedBefore,
  type FileCopyDeps,
  type FileCopyInput,
  type FileHost,
  type FileToCopy,
} from './stages/FileCopier.js';
import {
  anonymizerOf,
  fieldsAnonymizedOn,
  type ForgeAnonymizeRequest,
  type ForgeRunAnonymization,
} from './ForgeAnonymizer.js';
import {
  KeysAsRead,
  anonymizedRepeat,
  collisionGapOf,
  upsertKeyValue,
  writtenByTheRun,
} from './uniquePersonalFields.js';
import { mayBeLeftOutOf } from './duplicateRuleMatch.js';
import type { InsertsAlone } from './ruledRows.js';
import { keepPartialSummary } from './interruptedRun.js';
import {
  PrivateContacts,
  everyRecordHeldBack,
  everyRecordOfThePagesHeldBack,
  heldByTheirWhy,
} from './privateContacts.js';
import {
  AnonymizedAsWritten,
  type AnonymizedSaid,
  type AnonymizedWrite,
} from './anonymizedAsWritten.js';
import {
  NO_FIELDS,
  anonymizedAs,
  namesAheadRequests,
  namesOf,
  namesStatement,
  requestsForTheNamesOfCopies,
  type NamesOfTheRun,
  type NamesRead,
} from './namesOfTheRun.js';
import { noneWrittenWords, ofThemNeverSent, withNeverSent, type NeverSent } from './neverSent.js';
import { copiesInTheTarget } from './namesAlreadyWritten.js';
import { peopleOfTheRecords, type PeopleOfARun } from './peopleOfTheRecords.js';
import {
  changedSinceTheSample,
  goneSinceTheSample,
  leftAsideUnder,
  NOT_IN_THE_SOURCE,
  notInTheSource,
  OUTSIDE_THE_FILTER,
  outsideTheFilter,
  type ParentNotWritten,
} from './rowsLeftAsideWhy.js';
import { TargetWatch } from './targetWatch.js';
import { ForgeAbortedError, ForgeJournalRefusedError } from './forgeAborted.js';
import { requestsOfTheRun, smallerCallsReports } from './callsOfTheRun.js';
import { UnreachedCalls, UPDATES_ALONE } from './unreachedCalls.js';
import { windowSaid } from './updatesSent.js';
import { LAST_CHANGE_COLUMNS, LastModifiedCount, lastModifiedLine } from './changedWhileWriting.js';
import { changedAsItWroteLine } from './journalChanges.js';
import { targetClock } from './journalClock.js';
import { ownRecordsOfTheRun, updateOfTasks } from './ownRecordsOfTheRun.js';
import { emailTaskSourceReads } from './emailTasksAtTheGate.js';
import { readsBesideFiles, requestsLeftToFinish, sentOfTheWholeOrg } from './leftToFinish.js';
import type { LeftToFinish, WholeOrgSent } from './leftToFinish.js';
import { readsOfTheWrite } from './readsOfTheWrite.js';
import { CloneDates } from './cloneDates.js';
import type { WrittenOverSaid } from './cloneWrittenOver.js';
import type { MovedDates } from './movedDates.js';
import { ResumeStamps } from './resumeStamps.js';
import { isDoneBefore, wasWrittenBefore } from './writtenBefore.js';
import {
  updatedNote,
  wouldBeWritten,
  wouldBeWrittenAtTheRead,
  wouldBeWrittenRows,
} from './upsertWords.js';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
  type MaskedFieldsOf,
} from '../sync/encryptedFields.js';
import {
  checkpointKey,
  type ForgeRunStore,
  type RowsLost,
  type StoredOwedLookup,
} from './ForgeRunStore.js';
import type { RunRetried } from './runRetried.js';
import { EmailTasks, type TasksInTheTarget } from './stages/EmailTasks.js';
import { planInTheGraph } from './sample/planSetup.js';
import {
  SamplePlan,
  SamplePlanError,
  keepSamplePlan,
  type SamplePlanCounts,
} from './sample/samplePlanStore.js';
import {
  SampleRefusedError,
  drawSampleOfTheOrg,
  sampleReportOf,
  sampleRootsResultOf,
  type SampleBudgetTerms,
  type SampleDrawOptions,
} from './sample/sampleDrawing.js';
import { SampleCancelled, SampleTooLarge } from './sample/sampleClosure.js';
import type { SampleField, SampleObjectInput } from './sample/sampleLinks.js';
import { compareIds, idKey } from './sample/sampleRank.js';
import { runReadOf, type RunRead } from './sample/sampleReader.js';
import { runSampleTermsOf } from './sample/sampleBudget.js';
import {
  insertCallsIn,
  unattributedCountOf,
  unattributedOf,
  type UnattributedSaid,
} from './insertCallJournal.js';
import { JOURNAL_LAST_WRITE_SLACK_MS } from './journalDates.js';
import { uniqueValueKey, type FieldBounds } from './describeBounds.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { ChangedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import {
  FORGE_BULK_JOB_ROWS,
  type BulkWriteAnswer,
  type ForgeBulkWriteOptions,
} from './forgeBulkWrite.js';
import type { WholeOrgMeasures } from './ForgeRunGate.js';
import { ForgeRunGateError, isForgeRunGateError } from './ForgeRunGate.js';
import {
  noRootsStop,
  rootPlanRefusal,
  rootsExceededStop,
  rootsPlanGoneStop,
  rootsPlanMismatchStop,
  rootsQueryIssue,
  rootsQueryRefusedStop,
  rootsReadBoundStop,
  rootsReadingBound,
  rootsReadingStop,
  rootsSha256,
  rootsStatement,
  isRootId,
  sortedRootIds,
  type ForgeRootsOptions,
} from './stages/QueryRoots.js';
import { ROOT_PLAN_MAX_AGE_MS, keepRootPlan, rootPlanAgeMs } from './roots/rootPlanStore.js';
import { rootsResultOf, type ChosenRoots } from './roots/rootsResult.js';
import {
  findUnavailableRecordTypes,
  parseRecordTypeCounts,
  partsOfRecordType,
  recordTypeBlockedMessage,
  recordTypeBlockedReason,
  recordTypesTheTargetLacks,
  unavailableRecordTypeUses,
  withRecordTypeNames,
  type RecordTypeAvailability,
  type UnavailableRecordTypeUse,
} from '../../core/metadata/recordTypeAvailability.js';
import {
  RECORD_TYPE_NAMES_SOQL,
  parseNamespacedRecordTypes,
  type NamespacedRecordType,
  type RecordTypeNameParts,
} from '../../core/metadata/recordTypeNames.js';

/** Result of one record insert, with a duplicate rule's match as `toSaveOutcome` reads it. */
export interface InsertResult extends Pick<SaveOutcome, 'duplicateMatch'> {
  /** New Salesforce record ID. */
  id: string;
  /** Whether the insert succeeded. */
  success: boolean;
  /**
   * Error messages if the insert failed, `STATUS_CODE: message` when Salesforce
   * gave a code, followed by the fields it named.
   */
  errors: string[];
  /**
   * The same errors, each with its code and the fields it named, index-aligned
   * with `errors`: what says a validation rule, or a restricted picklist,
   * refused the row on a field it named, which the row is written again
   * without. Only the structured error carries them; see `toSaveOutcome`.
   */
  errorDetails?: SaveErrorDetail[];
  /**
   * What an upsert did with the row: `false` when it matched a record the
   * target already held by its external id and wrote over it. Absent on an
   * insert, which only ever creates.
   */
  created?: boolean;
  /**
   * Records of the same object a duplicate rule matched when it refused the
   * row. Only the structured error carries them, so a writer that has it
   * passes them on; see `toSaveOutcome`.
   */
  duplicateMatchIds?: string[];
}

/**
 * Each org's record types with their namespace, by org id, read once a run:
 * see `ForgeExecutor.namedRecordTypes`.
 */
type RecordTypeRowsOfARun = Map<string, Promise<NamespacedRecordType[]>>;

/** What the target org's describe of an object says about writing to it. */
export interface TargetObjectInfo {
  /** Key prefix of the object's ids; `null` when the describe gives none. */
  keyPrefix: string | null;
  /** The object's record types, as the user the run writes as sees them. */
  recordTypes: RecordTypeAvailability[];
}

/** Result of a single record update operation. */
export interface UpdateResult {
  /** Salesforce record ID that was updated. */
  id: string;
  /** Whether the update succeeded. */
  success: boolean;
  /** Error messages if the update failed. */
  errors: string[];
  /**
   * The same errors, each with its code and the fields it named,
   * index-aligned with `errors`: what says a lookup filter refused the
   * record a lookup of the update named. See `InsertResult.errorDetails`.
   */
  errorDetails?: SaveErrorDetail[];
  /** Refused by a call sent again after an answer was lost: that one may have taken it. */
  afterALostAnswer?: true;
}

/**
 * Field metadata returned by describeFields. With what the describe says of
 * the values the field takes (`FieldBounds`): what a simulation checks each
 * row against before anything is written.
 */
export interface FieldInfo extends FieldBounds {
  /** Field API name. */
  name: string;
  /** Whether the field can be queried. */
  queryable: boolean;
  /** Whether the field can be set on create. */
  createable: boolean;
  /** Whether the field is a reference (lookup/master-detail). */
  isReference: boolean;
  /**
   * The field's Salesforce type (`email`, `phone`, `string`…). Anonymization
   * reads it to put a field in its category; without it a field is placed by
   * its name alone.
   */
  type?: string;
  /**
   * The most characters the field takes, as the describe gives it: what an
   * email address or a phone number is neutralized within
   * (`stages/ContactPointNeutralizer.ts`). Absent, an email field takes 80, a
   * phone field 40, and a text field is not bound.
   */
  length?: number;
  /**
   * Objects this reference field can point to (one entry for monomorphic,
   * many for polymorphic fields like Task.WhatId). Only meaningful when
   * `isReference === true`. Required for scope-aware execution; optional
   * for legacy (full-table) execution.
   */
  referenceTo?: string[];
  /**
   * Whether the field accepts `null` on create. When `false` AND the
   * field is a required reference, an orphan FK (no remap entry) makes
   * the whole record unsavable — the executor will skip that record
   * rather than send a payload Salesforce will reject.
   */
  nillable?: boolean;
  /**
   * For picklist / multipicklist fields, the list of *active* values the
   * field accepts. When this dep is populated for the *target* org, the
   * executor strips from a restricted picklist the values that don't appear
   * in the list before insert, avoiding `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`
   * rejections caused by source-org picklist entries that don't exist on the
   * target. Empty / missing list = no validation.
   */
  picklistValues?: string[];
  /**
   * Whether the picklist is restricted: the org refuses at insert a value it
   * does not hold — or, read of the target, one the record's record type does
   * not keep. `false` says it takes any value, which the target keeps as an
   * inactive value of the field; unknown is checked as restricted. See
   * `stages/RecordTypePicklists.ts`.
   */
  restrictedPicklist?: boolean;
  /** For a dependent picklist, the field whose value decides which values it allows. */
  controllerName?: string;
  /**
   * Whether the org fills the field in at insert when a record leaves it out:
   * a field it may not leave empty is required only when it does not.
   */
  defaultedOnCreate?: boolean;
  /**
   * Whether this field is an `externalId` on the SObject — i.e. uniquely
   * identifies a record across orgs. Used by the upsert path so devs can
   * re-run the recipe against the same source record without hitting
   * `DUPLICATE_VALUE` on a previously cloned target row.
   */
  externalId?: boolean;
  /**
   * Whether an update can set the field, as the org describes it. Read of the
   * target for a flag given back to a relation the run linked to; unknown
   * reads as updateable, and the target says whether it takes the update.
   */
  updateable?: boolean;
  /**
   * Whether the org groups rows by the field, orders them by it, and
   * aggregates it (`groupable`, `sortable`, `aggregatable` of the describe):
   * what the reads of a sample of the whole org ask before they count a
   * relation by parent — a scratch org refused `COUNT(Id)` of feed items —
   * or order an object by its creation date. Unknown, the statement is sent,
   * and a refusal read as no.
   */
  groupable?: boolean;
  sortable?: boolean;
  aggregatable?: boolean;
}

/** Optional execution mode parameters. */
export interface ExecuteOptions {
  /**
   * The root record ID supplied by the user (`ForgeConfig.recordId`). When
   * provided alongside `rootObjectApiName`, the executor enters
   * **record-scoped mode**: queries are restricted to the transitive closure
   * of this record instead of cloning every row of every table.
   */
  rootRecordId?: string;
  /** API name of the root object (resolved from the record ID prefix). */
  rootObjectApiName?: string;
  /**
   * Clone the records a query chooses, or records named one by one, each
   * with what the clone of that record would copy, a shared one read and
   * written once: record-scoped mode from many roots. They are read before
   * anything else — or taken from a dry run's plan, or from the journal of
   * the run this one resumes — and the run is refused, nothing written, for
   * a query that chooses none or more than it takes, or a plan that is not
   * its own (`ROOTS_*`), and for what they reach past the records it may
   * hold or the requests it may send the source (`READ_BOUND_EXCEEDED`,
   * `API_BUDGET_EXCEEDED`). See `stages/QueryRoots.ts`. `rootRecordId` is
   * not read beside them.
   */
  roots?: ForgeRootsOptions;
  /**
   * A simulation: the run reads what a real run reads and takes every row
   * through the write stage a real run takes it through — the holds, the
   * cleaning, the record types and picklists of the target, the contact
   * points, the user's decisions — with a writer that writes nothing. It
   * counts what a real run would insert (`wouldInsertCount`), link, hold back
   * and fail before any write, and says, row by row, what the target would
   * refuse or change (`ExecutionSummary.gaps`). Nothing of it reaches the
   * target: no insert, update or file, and no id of its own in the summary.
   */
  dryRun?: boolean;
  /** Of a simulation, whether its run takes a mute: a bypass it may lend its user is not known. */
  mutes?: boolean;
  /**
   * How the run writes its rows: `'rest'`, the default, by REST calls of 200,
   * as every run always did; `'auto'` sends each write of
   * `FORGE_BULK_MIN_ROWS` rows or more of an object that may go so as a Bulk
   * API 2.0 job (`deps.bulkWriteRecords`), its second pass too, and the rest
   * by REST: see `WriteNodeInput.bulk`. A simulation sends no job.
   */
  writeApi?: 'rest' | 'auto';
  /**
   * The user's decisions about what the target would refuse or change in the
   * rows, from the run's config: applied to every row before it is written,
   * in a simulation as in a real run, and reported in the summary
   * (`decisionsApplied`). See `stages/RunDecisions.ts`. The objects the user
   * chose to leave out go in `excludedObjects`.
   */
  decisions?: ForgeRunDecisions;
  /**
   * How to handle reference fields whose value points to a record that was
   * never cloned (User, Owner, an excluded parent, etc.) — i.e. the
   * `IdRemapper` has no entry for it.
   *
   * - `'nullify'`: replace the orphaned reference with `null`. Salesforce
   *   then either leaves the field empty or assigns the running user
   *   (for OwnerId). Default in scoped mode.
   * - `'keep'`: preserve the original source-org ID. Almost always rejected
   *   by Salesforce for FKs; left as escape hatch and for legacy
   *   compatibility (default outside scoped mode).
   *
   * Either way, a reference to an object that failed in the run is emptied
   * and reported by the second pass, and a lookup at the one object it can
   * name, which the run writes, is emptied at insert and filled in by the
   * second pass: see `cleanNodeRecords`. `'keep'` holds for the ids of
   * records the run does not write that the target holds: before the write,
   * in a simulation too, the target is asked which of the ids a lookup at the
   * one object it names, outside the run, carries it holds a record of. A row
   * goes without such a lookup naming one it holds none of, said, and is held
   * back when it may not leave the lookup empty (`rowsWhoseParentTheTargetLacks`):
   * between two orgs that do not come from one production, the target refused
   * every row the source's id went with.
   *
   * `RecordTypeId` is preserved unless a `recordTypeMappings` entry exists
   * for the source value, in which case it is translated to the target ID.
   */
  referenceFallback?: 'nullify' | 'keep';
  /**
   * Cross-org RecordType ID translations (matched by `developerName`).
   * Built up-front by the caller — typically by querying `RecordType` on
   * both orgs and passing the result through {@link RecordTypeMapper}.
   *
   * When supplied, every cloned record's `RecordTypeId` is rewritten to the
   * target-org ID. Records whose `RecordTypeId` has no mapping keep the
   * source value (which Salesforce will reject if the target org does not
   * happen to share that ID).
   */
  recordTypeMappings?: RecordTypeMapping[];
  /**
   * Optional per-object hard cap on the number of records to clone. When
   * set (and > 0), the executor appends `LIMIT N` to every scoped query.
   * Useful for keeping dev-sized clones bounded even when a node's scope
   * naturally pulls thousands of rows (e.g. `InsurancePolicyCoverage`).
   *
   * Records are picked by Salesforce's natural row order — caller can
   * influence this via SOQL hints in a future iteration.
   */
  maxRecordsPerObject?: number;
  /**
   * Object API names whose rows should be *mapped* to existing target
   * records (matched on `Name` / `DeveloperName`) instead of inserted.
   * Defaults to a small set of canonical reference-data tables that are
   * expected to be metadata-deployed: `BusinessHours`, `OperatingHours`.
   * Override or extend per environment as needed.
   */
  referenceDataObjects?: string[];
  /**
   * Single-hop orphan parent expansion. When a record has a
   * required reference field whose target was *never* in the discovery
   * graph (e.g. `Asset.AccountId` pointing at an Account outside the
   * scoped clone), the executor on-demand:
   *
   *   1. Fetches the missing parent by Id from the source org.
   *   2. Inserts a minimal copy into the target org.
   *   3. Records the source→target mapping in the IdRemapper.
   *
   * Single-hop only — the fetched parent's *own* required FKs are
   * orphan-nullified normally (no recursion). Capped at
   * `maxOrphanParentExpansions` to bound API usage.
   *
   * A record-scoped run reads such a parent by id itself before it writes
   * anything, set or not, when the lookup names one object — with what the
   * parent cannot be written without, and nothing under it — and writes it in
   * a turn of its own (`readParentsOutsideTheGraph`): the expansion then finds
   * it in the target. What it still copies is what that read leaves: a parent
   * a lookup naming several objects names, one past its levels or the cap,
   * and every parent of a run of whole tables.
   *
   * Default: `false` (back-compat — in a run of whole tables, required
   * orphans surface as REQUIRED_FIELD_MISSING errors).
   */
  expandOrphanParents?: boolean;
  /**
   * Maximum number of orphan parents the executor will fetch+insert per
   * `execute()` call when `expandOrphanParents` is true. Default 20.
   */
  maxOrphanParentExpansions?: number;
  /**
   * Insert vs upsert behaviour:
   *   - `'auto'` — for objects whose describe surfaces an `externalId`
   *     field, use `sobject.upsert(records, externalIdField)` so re-runs
   *     against an already-cloned source record patch the existing
   *     target row instead of failing with DUPLICATE_VALUE. Falls back
   *     to insert when no external Id is found.
   *   - `undefined` (default) — always insert.
   */
  upsertMode?: 'auto';
  /**
   * Per-object field exclusions. Field names listed here are stripped
   * from every record before insert/upsert, even if the source describe
   * marks them as createable. Common BA use case: clone Accounts but
   * skip `Description` (long-text PII) or `NumberOfEmployees`
   * (org-specific calc).
   *
   * Lookup is keyed by SObject API name; the inner array is a list of
   * field API names, matched to the source's whatever their case before
   * anything is read (`matchFieldExclusions`); one that names no field is
   * said in the summary (`fieldExclusionsUnmatched`).
   */
  fieldExclusions?: Record<string, string[]>;
  /**
   * Objects the run leaves out, by API name, whether discovery reached them
   * or not: a node of the graph named here is not read, and the run adds none
   * of them where discovery stopped short — the catalog a line prices from,
   * the items of an order past Draft, the options of a selling model.
   *
   * Leaving the graph's node out was the only way to say it, and a run adds
   * what discovery never reached: excluded at a cap that stopped before the
   * prices, the prices came all the same. What leaving one out costs is said
   * instead, and not written: the rows that cannot be written without one of
   * its records, and the orders that cannot be activated without their items.
   */
  excludedObjects?: readonly string[];
  /**
   * What to anonymize before insert: per object, the fields selected on its
   * node, and the method for each PII category. Absent, every record is
   * written as the source holds it.
   */
  anonymization?: ForgeRunAnonymization;
  /**
   * Write email addresses and phone numbers as the source holds them. Absent
   * or false, every row the run writes has them neutralized first, whatever
   * `anonymization` says: see `stages/ContactPointNeutralizer.ts`.
   */
  keepContactPoints?: boolean;
  /**
   * Per-object owner remap. When the source-org `OwnerId` of a record
   * matches a key, the cleaned record gets the mapped target Id instead.
   * Useful when cloning records authored by users that don't exist on
   * the target sandbox (e.g. ex-employees) — without this, Salesforce
   * rejects the insert with INVALID_OWNER. Pass-through when no mapping
   * exists for the source Id (the executor's reference fallback then
   * applies — typically nullify in scoped mode).
   */
  ownerMappings?: Record<string, string>;
  /**
   * Whose the records go in as past `ownerMappings` (`ForgeConfig.owners`).
   * `same`: each owner the target holds as the same active user — by Id,
   * else by username once a sandbox's name is taken off — or as a queue of
   * the same Id, else of the same developer name, taking the object goes with
   * the record, a team member goes for the same user, and any other lookup at
   * a user goes for the same user or empty (`OwnersInTarget`). A run that
   * carries ids as read (`referenceFallback: 'keep'`) carries as read the
   * owners and users the target holds a record of under their Id, as it
   * always did, and looks for the others alone: between two sandboxes of one
   * production, which share them, it reads nothing more.
   * `me`: every record goes to the user the run writes as. Absent, `me` for a
   * run that does not carry ids as read, `same` for one that does: what each
   * always did. Either way the run counts what became of the owners
   * (`ExecutionSummary.owners`).
   */
  owners?: ForgeOwnersChoice;
  /**
   * Per-object SOQL WHERE-clause fragment, appended via `AND (...)` to the
   * scope-derived clause in scoped mode (record root) and used as the whole
   * `WHERE (...)` otherwise. Lets BAs narrow a clone to a subset
   * (e.g. `Status = 'Open' AND CreatedDate > LAST_N_DAYS:30`) without
   * changing graph topology.
   * Validated upstream — see `forgeConfigSchema.objectSoqlFilters`.
   */
  objectSoqlFilters?: Record<string, string>;
  /**
   * Per-object source→target field rename. When the target sandbox has
   * the same logical field under a different API name (schema drift,
   * managed-package re-key, namespace change), this map rewrites the
   * keys in every cleaned record before insert.
   *
   * Example: `{ Account: { 'Region__c': 'Region__pc' } }` — sources every
   * `Region__c` value into `Region__pc` on the target Account. The
   * original key is dropped from the cleaned record so the target
   * describe doesn't reject the unknown field.
   */
  fieldMappings?: Record<string, Record<string, string>>;
  /**
   * Copy the files attached to the records the run clones — the latest
   * version of each Salesforce File linked to one of them, and the legacy
   * attachments under them — after those records are written. Absent, no
   * file is read. See `stages/FileCopier.ts`.
   */
  files?: {
    /** Largest file copied, in bytes: a larger one is left out and listed, never cut. */
    maxFileBytes: number;
    /**
     * Accepted, while the run anonymizes, that files are copied as they are.
     * Without it such a run is refused before anything is read.
     */
    acceptedAsIs?: boolean;
  };
  /**
   * Source id to target id of every record the run this one retries left in
   * the target: its `idRemapTable`. A retry reads the clone as that run did,
   * and a row it finds here is linked to its record and never written again,
   * with the lookups that run had to leave empty on it filled in once this
   * run writes what they name. Absent for a run that retries none.
   */
  writtenBefore?: Readonly<Record<string, string>>;
  /**
   * What the run this one retries left beside those ids: the records it only
   * linked to, which no retry writes to either, and whether it filled in
   * every lookup between the others. Given again when a retry is resumed.
   */
  retried?: RunRetried;
  /**
   * Handed every row the run is about to write, once all are read and before
   * the first is written — on a dry run too, which then writes none. What it
   * throws stops the run there, with nothing written. A run given it reads
   * every node before writing any, as one that copies files does: see
   * `readsBeforeWriting`. What it answers is what it did that the write must
   * know: the mute's lease it took ({@link ForgeWriteGateAnswer}).
   */
  beforeWrite?: (boundary: ForgeWriteBoundary) => Promise<ForgeWriteGateAnswer | void>;
  /**
   * Read and write a run of whole tables page by page: each object read with
   * the org's cursor in the order of its ids, each page written before the
   * next is read, so the run holds a page of rows whatever a table holds. See
   * {@link ForgeStreamOptions}. One that upserts matches each object's
   * pages by one external id, judged unique on every row it reads of the
   * object before its first page (`keysOfTheTable`). A run read from a
   * record, one that copies files, and one whose graph holds emails are read
   * whole as before: their reads are bounded by what a record reaches, or
   * their writes take an object whole — but for a clone of the whole org
   * (`ForgeStreamOptions.everything`), read page by page whatever it holds.
   */
  stream?: ForgeStreamOptions;
}

/** How a run of whole tables is read and written page by page: see {@link ExecuteOptions.stream}. */
export interface ForgeStreamOptions {
  /**
   * Rows a page holds; each page of the org's cursor as it comes when absent.
   * A test seam, never a setting: an org answers in pages of up to 2 000 rows,
   * and a run's paging is proved with pages of a few.
   */
  pageSize?: number;
  /**
   * The most rows of one object the run reads (`sandforge.forge.maxRecordsPerObject`):
   * an object whose table holds more is read to it and said truncated, as one
   * a bound stopped is. Absent, the cap on each object is the only bound.
   */
  ceiling?: number;
  /**
   * Per object, where a run before this one stopped: its read resumes after
   * the last id that run wrote, and counts the rows it had read against the
   * cap. Meant with `writtenBefore`, which links what hangs from those rows
   * to the records that run created.
   */
  resumeAfter?: Readonly<Record<string, ForgeStreamCheckpoint>>;
  /**
   * Told once each page of an object read page by page is written, before
   * the next is read: where the object stands, and the records the page
   * created. What it keeps is what a run stopped part way leaves to remove
   * and to resume from; what it throws stops the run there, as a failure.
   */
  onPage?: (page: ForgeStreamPage) => void | Promise<void>;
  /**
   * The store of the run's journal (`ForgeRunStore`): what the run wrote,
   * read and owes goes there as it goes, instead of into memory, and the
   * run starts a part of its own in it. Opened on the journal of a run that
   * stopped, it resumes that run: each object read after the checkpoint that
   * run left, a row it wrote linked to and never written again, the lookups
   * and statuses it still owed given with this run's own. The second pass
   * of a run read in one pass goes through what the journal owes, a page at
   * a time. Absent, every one of them is held in memory, as before.
   */
  store?: ForgeRunStore;
  /**
   * Source ids mapped, past which the summary carries their counts and none
   * of the ids — `remapTable`, `createdByObject` and the ids beside them are
   * left empty and `remapInJournal` set — the journal holding them: a summary
   * of a million records went into the history whole. Only with a `store`.
   */
  summaryBound?: number;
  /**
   * Lookups the second pass takes from the journal at a time (2 000 when
   * absent): a test seam, as `pageSize` is — and a clone of the whole org's
   * own size, a Bulk API job's worth ({@link WHOLE_ORG_WINDOW}).
   */
  secondPassPageSize?: number;
  /**
   * Rows of an object read page by page the run writes at a time: the org's
   * pages of up to 2 000 rows gathered into windows of this many, each
   * written — and told to `onPage` — before the next is read. A run that
   * writes through the Bulk API sends a window as one job, where a page of
   * 2 000 would be cut into ten REST calls. Absent, each page as the org
   * gives it (or `pageSize`).
   */
  writeWindow?: number;
  /**
   * The run copies the whole org (the ALL depth): every node it can is read
   * page by page, whatever else the run holds — the emails and the tasks
   * too, which a run of whole tables otherwise reads whole, and a run that
   * copies files — so that what it holds is a window of rows whatever the
   * org holds. Each object's rows are let go once written (`releaseRows`);
   * the emails on a case go in a second pass once the tasks they name are
   * written (`streamEmailsAfterTheirTask`); archived tasks and events are
   * read too (`readsArchived`); an object of a managed package the graph
   * holds is written as any other node (`neverCopiedIn`); the opportunity's
   * synced quote is left empty (`withoutSyncedQuotes`); the files are found
   * from the files once every record is written (`copyFilesOfTheOrg`), and
   * its gate is told what a count cannot say (`ForgeWriteBoundary.wholeOrg`).
   * For a run of `inputMode: 'org'`, never set by a person.
   */
  everything?: true;
  /**
   * The most rows a clone of the whole org (`everything`) reads of a node it
   * reads whole — the price catalog — which it holds to the end of its turn:
   * the `sandforge.forge.maxRecordsPerObject` setting, the bound of the deps'
   * reads too. Past it, the gate is told (`WholeOrgBoundary.readWholeOver`)
   * and refuses the run before anything is written; a read that still meets
   * it fails the run rather than write part of the catalog. Absent, the
   * deps' bound alone.
   */
  wholeReadBound?: number;
  /**
   * Of a clone of the whole org, copy a sample of it that fits the target
   * rather than every record (`ForgeConfig.sample`): see
   * {@link ForgeSampleStream}. Absent, every record is copied, as before.
   */
  sample?: ForgeSampleStream;
}

/**
 * How a clone of the whole org copies a sample of it (`ForgeStreamOptions.sample`).
 *
 * Before its gate, the run draws a plan — the ids it keeps of each object,
 * drawn from ids and lookups alone (`sample/`) — or takes one up: a dry
 * run's, or the plan its journal names when it resumes. It keeps the plan on
 * disk, names it in its journal before its first write, and from then on
 * reads each object of the plan by those ids alone: its gate counts them, its
 * write sends them, and a lookup at a record outside them is written empty.
 * The objects the sample copies whole are read and written as every record of
 * a clone of the whole org is.
 */
export interface ForgeSampleStream {
  /** The options as asked; one left out takes its default (`FORGE_SAMPLE_DEFAULTS`). */
  options: ForgeSampleOptions;
  /**
   * What the sample may take, read of the target once before anything is
   * drawn: the target's storage and the bounds asked, and the room the target's
   * automation takes. Not asked of a run that takes a plan up.
   */
  budget: () => Promise<SampleBudgetTerms>;
  /**
   * The folder a plan the run draws is kept in, one of its own: of a dry run,
   * the folder its setup's plans go in (`dryRunPlanDirOf`); of a run, the one
   * beside its journal (`runPlanDirOf`), with which it lives and goes.
   */
  keepAt: string;
  /** The fingerprint of the setup the plan is drawn for (`forgeRunFingerprint`), kept in its manifest. */
  fingerprint: string;
  /** The source's own id, when the run names it by an alias, kept there too. */
  sourceOrganizationId?: string;
  /**
   * A plan a dry run drew that the run writes rather than draw its own — the
   * command line's `--fit-plan`, the panel's last Simulate — opened, held to
   * the source and the setup, and moved beside the journal by the caller.
   * Never read by a run that resumes another, which writes the plan its
   * journal names, or refuses to go on (`SAMPLE_PLAN_GONE`).
   */
  plan?: SamplePlan;
  /**
   * The requests the source has left today: reading the ids of the roots
   * past a tenth of them is refused before one is read
   * (`API_BUDGET_EXCEEDED`, of the source). Absent when the source would not
   * say.
   */
  sourceRequestsLeft?: number;
  /** Told where the drawing of the plan stands, before the gate. */
  onProgress?: (progress: ForgeSamplingProgress) => void;
  /** The most records the drawing holds at once (`SAMPLE_MAX_ROWS` when absent): a test seam. */
  maxRows?: number;
}

/**
 * Rows of an object a clone of the whole org writes at a time, and lookups
 * its second pass takes at a time: a Bulk API job's worth
 * (`FORGE_BULK_JOB_ROWS`), as the run that sets `stream.everything` sets
 * `writeWindow` and `secondPassPageSize`.
 */
export const WHOLE_ORG_WINDOW = FORGE_BULK_JOB_ROWS;

/** Where a run read page by page stands with one object: see {@link ForgeStreamOptions.resumeAfter}. */
export interface ForgeStreamCheckpoint {
  /** The id of the last row of the last page the run wrote. */
  lastId: string;
  /** The rows of the object the run had read, against the cap on each object. */
  read: number;
  /** Of those, the ones it counted as failed: none is sent again. Absent for none. */
  lost?: RowsLost;
}

/** One page of an object written, as {@link ForgeStreamOptions.onPage} is told it. */
export interface ForgeStreamPage {
  objectApiName: string;
  /** Where the object stands once the page is written; absent for a page that held no row. */
  checkpoint?: ForgeStreamCheckpoint;
  /** The records the page created in the target, by source id: none on a dry run. */
  created: Array<{ sourceId: string; targetId: string }>;
}

/** What a run is about to write, as {@link ExecuteOptions.beforeWrite} is handed it. */
export interface ForgeWriteBoundary {
  /**
   * Per object, the rows read to write. A row a retried run already wrote is
   * left out: the run links to it and writes nothing of it.
   *
   * A run read page by page holds no rows before it writes the first: each
   * object comes with no rows and what its count says instead (`counted`) —
   * the rows its table holds under the run's filter, no more than the run
   * reads of it, and how many of them are person accounts or their contacts,
   * whose storage differs.
   *
   * What the run will not write of them is left out either way and said
   * (`leftOut`): the rows the run it retries or resumes wrote, which it links
   * to, and an object held back whole for a record type closed to the user
   * it writes as. Counted in, a retry of a run that stopped near its end was
   * asked about every row the first run had written.
   */
  objects: ReadonlyArray<{
    objectApiName: string;
    rows: readonly Record<string, unknown>[];
    counted?: ForgeCountedObject;
    leftOut?: ForgeRowsLeftOut;
    /**
     * Of the prices, those the write may read besides the rows, at most: a
     * price in the currency of the record its lines belong to, the source's
     * own beside the one read, which the write reads once that record is
     * written. Counted in, and said; the write reads none besides.
     */
    mayAdd?: number;
    /**
     * Of the rows, those the platform may write itself, at most, which the
     * write links to and does not send: counted in, where the gate could not
     * tell them, and said. See {@link ForgeMayBeByThePlatform}.
     */
    mayBeByThePlatform?: ForgeMayBeByThePlatform;
    /**
     * Of a clone of the whole org, the lookups of the rows written empty,
     * the record each names held back or left aside by the run, and their
     * rows: counted in, the rows being written, and said. Absent when none.
     */
    leftEmpty?: readonly ForgeLookupLeftEmpty[];
    /** Of a run that takes another up, through how many lookups its writes read the dates of the records of that run, at every level. */
    datesRead?: number;
    /** Set on the first whose write makes the run read both orgs' currencies: see `withCurrenciesRead`. */
    currencies?: true;
    /** The objects its write may still copy a missing parent of, past the gate: see `withParentsFetched`. */
    mayFetch?: readonly string[];
    /** How many such parents, at most, each written in a call of its own. */
    parents?: number;
    /** Of rows in hand, those of them the run copies, by object, which its plan counts: see `withParentsFetched`. */
    missingParents?: readonly ForgeOrphanParentsCopied[];
  }>;
  /**
   * The objects whose rows stop at the cap on each object with more left in
   * the source — read so, or counted so before a run read page by page — and
   * the cap. Absent when none.
   */
  capped?: { perObject: number; objects: string[] };
  /**
   * The requests the run sends once its writes are through to read back the
   * record type the target gave the records it created without one — the
   * `readBack` part of its API requests: one an object of the target with a
   * type besides Master whose rows may go without one, and the read of the
   * record types' names when the run has not read them. At most: an object
   * none of whose rows went without one is read back by none. Said of a dry
   * run too, which reads none back, as its run's. Absent when there is none
   * to read.
   */
  readBack?: number;
  /** The describes read again once its mute's lease assigns a set, which its gate counts with the lease. Absent as `writeReads`. */
  typesReadAgain?: number;
  /**
   * The requests the write sends the target besides its rows, at most: its
   * clock, the dates it gave the records, its record types' picklists, the
   * users the rows name, what the platform wrote, and the missing parents it
   * copies, each in a call of its own (`readsOfTheWrite`); the dates of the
   * records of other runs it writes under (`CloneDates`); and what a run
   * before left it to finish (`requestsLeftToFinish`).
   * Absent when there is none, and of a clone of the whole org, whose gate
   * prices them by the object.
   */
  writeReads?: number;
  /** What copying the files of the rows read sends the target, at most (`fileRequestsOf`, `readsBesideFiles`). Absent when there is none. */
  fileRequests?: number;
  /**
   * Of a clone of the whole org (`stream.everything`), what it measured of
   * both orgs besides the counts, for its gate to weigh the run on: see
   * {@link WholeOrgBoundary}. Absent for any other run.
   */
  wholeOrg?: WholeOrgBoundary;
  /**
   * Of a clone from records, its roots as the run chose them, for its
   * question to name: see {@link ForgeBoundaryRoots}. Absent from any other run.
   */
  roots?: ForgeBoundaryRoots;
  /** Whether the run is a dry run, which writes none of them. */
  dryRun: boolean;
}

/**
 * The roots of a clone from records as its gate is told them: their object,
 * how many, where they came from — its query read now (`query`), ids named
 * one by one (`records`), a dry run's plan taken up (`simulation`), the
 * journal of the run it resumes (`resumed`), or the run it retries
 * (`retried`) — and when they were read. Its question says them: "37
 * Account records and what they reach … (roots of the simulation of 14:02)".
 */
export interface ForgeBoundaryRoots {
  objectApiName: string;
  count: number;
  from: 'query' | 'records' | 'simulation' | 'resumed' | 'retried';
  readAt: string;
}

/** The roots of a run as its gate is told them: see {@link ForgeBoundaryRoots}. */
function boundaryRootsOf(roots: ChosenRoots): ForgeBoundaryRoots {
  const from: ForgeBoundaryRoots['from'] =
    roots.from !== 'plan'
      ? roots.from
      : roots.fromTheJournal
        ? 'resumed'
        : roots.ofTheRunRetried
          ? 'retried'
          : 'simulation';
  return { objectApiName: roots.objectApiName, count: roots.ids.size, from, readAt: roots.readAt };
}

/**
 * What a clone of the whole org measured before its gate, besides the counts
 * of {@link ForgeWriteBoundary.objects} — read of both orgs before anything
 * is written, on a dry run as on a run (`measureTheWholeOrg`): what the gate
 * holds the run to ({@link WholeOrgMeasures}), and what its confirmation says.
 */
export interface WholeOrgBoundary extends WholeOrgMeasures {
  /**
   * Per object the run writes, as its count says it (`counted.rows`), how the
   * writes go: the rows sent as Bulk API jobs and the jobs they take, and the
   * rows sent by REST calls of 200. A window of `stream.writeWindow` rows —
   * an object read whole: its rows, in jobs of `FORGE_BULK_JOB_ROWS` — goes
   * as one job from `FORGE_BULK_MIN_ROWS` rows, by REST under it; an object a
   * job cannot write (`FORGE_REST_ONLY_OBJECTS`), one an active duplicate
   * rule of the target watches (`restOnly`), and every object of a run that
   * does not write through the Bulk API (`writeApi`) by REST alone. The
   * second pass, whose lookups no count can tell before the run, is not among
   * them.
   */
  writes: Array<{
    objectApiName: string;
    rows: number;
    jobs: number;
    jobRows: number;
    restRows: number;
  }>;
  /**
   * The text the emails the run writes hold, in bytes (UTF-8), summed page by
   * page (`emailBytesOf`): what they take of the target's data storage, which
   * no count says. Absent when the run writes no email, or the text could
   * not be read: the gate then sizes them by their count.
   */
  emailTextBytes?: number;
  /**
   * Of a run that copies files, the files it may copy as the source sums
   * them: the latest version of every Salesforce File kept in Salesforce and
   * every attachment within the largest file copied (`count`, `attachments`, `bytes`) —
   * those on the records the run creates are copied, so these are the most it
   * copies — and how many are past that size, which no clone copies
   * (`overCeiling`); `unmeasured` when the source would neither sum nor list
   * them. Absent when the run copies none.
   */
  files?:
    | { count: number; attachments: number; bytes: number; overCeiling: number }
    | { unmeasured: true };
  /**
   * The requests the run's reads of the source take still, past those made
   * before the gate (the counts, the describes, the text of the emails, the
   * rows it holds back one by one: `heldReads`): a page per 2 000 rows of
   * each object it reads, a read by id per page of an object and lookup its
   * rows may not leave empty of whether the source holds the record named
   * (`rowsHeldInTheWholeOrg`), the emails on a case read again once their
   * tasks are written, and, of a run that copies files, a page per 2 000
   * files of each kind, a read of the links of each 200 Salesforce Files,
   * and a read of each file's content. At least: an object too wide for one
   * statement is read a statement per group of columns, a page naming
   * more than 200 records the run did not write a read more per 200, and,
   * of an object read through a filter, a page naming records of it outside
   * the filter that the gate did not tell a read more.
   */
  sourceReads: number;
  /**
   * Of a run that writes through the Bulk API, every object it writes by REST
   * whatever their number: those no job writes (`FORGE_REST_ONLY_OBJECTS`)
   * and those an active duplicate rule of the target watches, as the target
   * said, or the standard rules' objects when it would not. Absent for a run
   * that sends no job.
   */
  restOnly?: ReadonlySet<string>;
  /**
   * The nodes the run reads whole — the price catalog — whose count is past
   * the bound of such a read (`stream.wholeReadBound`): read so, the run
   * would write part of them, and stops on it (`WholeReadPastBoundError`).
   * Absent when none is.
   */
  readWholeOver?: Array<{ objectApiName: string; rows: number; bound: number }>;
  /**
   * Of a run that neutralizes the contact points it writes, the phone
   * numbers past the `FICTIONAL_NUMBERS` the fiction holds, at most: they go
   * in empty (`ContactPointNeutralizer`). Each value of a phone field, or of
   * a text named for a phone, counted where the source holds one, though the
   * same number takes one fictional number however often it is met; a text
   * holding two numbers is the one case counted short. Absent when none is,
   * or the run keeps the contact points.
   */
  contactPointsBlanked?: number;
  /**
   * Of a sample of the whole org (`stream.sample`), what its plan drew, and
   * where it is kept: the counts of `objects` are then the plan's, after the
   * last id of a run it resumes, and their reads by its ids priced in
   * `sourceReads`. Beside it, of each object the platform writes records of
   * with the plan's, those it writes: of the plan's records, which the run
   * links to rather than sends (`inPlan`, counted out of `objects` and said
   * in `leftOut.byThePlatform`), and the others (`beyond`), which the plan
   * never read and the target holds all the same — weighed in the sample's
   * storage. The rows the draw left out are in `report.dropped`, never failed:
   * the run reads none of them. Absent for a clone of every record.
   */
  sample?: {
    report: WholeOrgSample;
    byThePlatform: ReadonlyArray<{ objectApiName: string; inPlan: number; beyond: number }>;
  };
}

/**
 * What the gate a run is handed to before its first write did that the write
 * must know: see {@link ExecuteOptions.beforeWrite}.
 */
export interface ForgeWriteGateAnswer {
  /**
   * The lease of the target's automation mute the gate took once it let the
   * rows through: how many permission sets it assigned the user the run
   * writes as, and how to give it back.
   *
   * A lease that assigned any has the describes of the objects the run
   * writes read again before the first write: a set assigned may open a
   * record type to that user, and what a record created without one gets
   * changes with it. A fresh describe says so at once. The run gives the
   * lease back once its last write is through, before it reads back what
   * the target gave: the bypass held no longer than the writes. Whoever took
   * it gives it back as ever, however the run ends; given back twice, a
   * lease answers the same.
   */
  lease?: { assigned: number; giveBack: () => Promise<unknown> };
  /**
   * The smaller calls the run may send when the target's automation refuses
   * a call for a Salesforce limit, from the daily requests the gate read of
   * the target (`splitAllowanceOf`): half of what they leave past the run's,
   * 2 000 at most. Absent — no gate, or one that could not read them — the
   * run allows itself 2 000.
   */
  splitAllowance?: number;
  /**
   * The requests the gate counted for the rows a duplicate rule refuses, sent
   * again each on its own: theirs, apart from the smaller calls
   * (`allowanceAnswerOf`). Absent, it counted none.
   */
  ruledRows?: number;
}

/** What a count says of an object a run read page by page will write: see {@link ForgeWriteBoundary.objects}. */
export interface ForgeCountedObject {
  rows: number;
  /** Of them, person accounts (`Account`) or the contacts of person accounts (`Contact`). */
  personAccounts?: number;
  /** Counted from where the run this one takes up stopped reading the object: what that run left. */
  takenUp?: true;
}

/**
 * The contact roles a gate counts that the platform may write itself as it
 * takes an opportunity of the run, for the contact it goes in with, at most,
 * where the gate could not tell them (`leftOut.byThePlatform` holds those it
 * told): of a run read page by page whose roles it could not read (`before`
 * unset); of an opportunity the run it retries or takes up wrote, whose role
 * the platform wrote then, as the target says once the role's turn comes
 * (`before`). The write links each it finds and sends it not.
 */
export interface ForgeMayBeByThePlatform {
  rows: number;
  before?: true;
}

/** What a run will not write of an object it read or counted: see {@link ForgeWriteBoundary.objects}. */
export interface ForgeRowsLeftOut extends CalendarRowsNotSent {
  /** Rows the run it retries or resumes wrote: linked to, never written again. */
  writtenBefore?: number;
  /**
   * Rows held back for a record type closed to the user the run writes as:
   * with the object, whole — or, in a clone of the whole org that writes its
   * other rows, those of the closed types alone.
   */
  heldBack?: number;
  /**
   * Rows held back for a record type the target has none of: no record type
   * of the object in the target carries the id the write would send, which
   * the target refuses. Counted as failed, as `heldBack`.
   */
  recordTypeNotInTarget?: number;
  /**
   * Of a clone of the whole org, rows held back one by one with a record
   * they may not be written without, held back itself: counted as failed.
   */
  withoutParent?: number;
  /**
   * Of a clone of the whole org, rows left aside, which no copy writes: a
   * lookup they may not leave empty names a record the source does not
   * hold, or one so left aside.
   */
  noParentInSource?: number;
  /**
   * Of a clone of the whole org, or a sample of it, rows left aside, which no
   * copy of it writes: a lookup they may not leave empty names a record
   * outside the filter its object is read through, or one so left aside.
   */
  outsideFilter?: number;
  /**
   * Relations of contacts to accounts the write holds back, their contact
   * going in without its account: counted as failed. See `relationsAtTheGate`.
   */
  withoutAccount?: number;
  /**
   * Rows the platform writes itself with a record the run creates — the
   * owner's member and split of an opportunity, a person account's contact
   * — which the write links to and never sends. Not an email's task, which
   * the run sends itself when the email, or its record, is refused.
   */
  byThePlatform?: number;
  /**
   * Rows holding, in a unique field, a value the target holds already, and
   * the fields: sent, their insert is refused naming the target's record,
   * which the write links each to. Created by none, yet each sent in the
   * write's calls.
   */
  linkedByValue?: { rows: number; fields: readonly string[] };
  /**
   * Rows the run links to the target's own record of the same standing and
   * never sends: the source's standard price book, matched to the target's.
   */
  linkedToTarget?: number;
  /**
   * Of a clone of the whole org, prices in a currency the target does not
   * hold active that the write leaves out for the source's own price of the
   * same product and book in the currency they go in, which it writes
   * (`pricesReplacedAtTheGate`). Neither created nor failed.
   */
  currencyReplaced?: number;
}

/** A lookup a run writes empty, and the rows it writes so: see `ForgeWriteBoundary` objects' `leftEmpty`. */
export interface ForgeLookupLeftEmpty {
  readonly field: string;
  readonly rows: number;
}

/** Dependencies for ForgeExecutor, injected at construction time. */
export interface ForgeExecutorDeps extends InsertsAlone, JudgesTheSecondPass {
  /** Handed the source rows of an object a run that anonymizes is about to write, or would. */
  sourcesSeen?: (
    objectApiName: string,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) => void;
  /**
   * Query records from a Salesforce org.
   *
   * @param onTruncated - Called before the rows return when a bound stopped
   *   the paged read short of the end of the cursor. The reader is what knows
   *   about the bounds; the executor is what has to put the shortfall in the
   *   summary instead of reporting a full success.
   */
  queryRecords: (
    orgId: string,
    soql: string,
    onTruncated?: () => void,
  ) => Promise<Record<string, unknown>[]>;
  /**
   * Each page of a statement as the org answers it, the next asked only once
   * the caller has taken the one before, with no bound on the rows but the
   * statement's own `LIMIT`: what a run of whole tables reads page by page
   * with (`ExecuteOptions.stream`). Optional: without it such a run reads
   * each statement whole through `queryRecords` and pages its writes alone.
   * Given `all`, through the org's `queryAll`, which answers the archived
   * tasks and events `query` leaves out (and the deleted rows, which the
   * statement leaves out itself): see {@link ReadOptions}.
   */
  queryPages?: (
    orgId: string,
    soql: string,
    options?: ReadOptions,
  ) => AsyncIterable<Record<string, unknown>[]>;
  /**
   * How many rows a `SELECT COUNT() …` statement selects: what a run read
   * page by page shows its gate in place of the rows it does not hold yet.
   * Given `all`, counted through `queryAll`, as `queryPages` reads. Optional:
   * without it the gate is shown discovery's counts.
   */
  countRecords?: (orgId: string, soql: string, options?: ReadOptions) => Promise<number>;
  /**
   * The objects whose rows name a record of an object, and by which lookup:
   * what goes with the records cloned and the graph stopped before is counted
   * from them. Optional: without it, none of it is said.
   */
  childrenOf?: (orgId: string, objectName: string) => Promise<ChildRelationship[]>;
  /**
   * A query of an org's Tooling API: its currency settings, which say whether
   * advanced currency management is on whatever the user may do with
   * currencies (`readRunCurrencies`). Optional: without it only the user's
   * access to dated rates is asked, and a line says when that left the rates
   * unconfirmed.
   */
  queryTooling?: (orgId: string, soql: string) => Promise<Record<string, unknown>[]>;
  /** Insert records into a Salesforce org. */
  insertRecords: (
    orgId: string,
    objectName: string,
    records: Record<string, unknown>[],
  ) => Promise<InsertResult[]>;
  /**
   * Update existing records on a Salesforce org. Used by two-pass cycle
   * handling: when a record was inserted with a nullified cycle FK, the
   * second pass patches the FK to the now-cloned parent's target ID via
   * this method. Optional — when omitted, the executor skips the
   * second-pass UPDATE and surfaces the missing FKs in the error report.
   * Given a `condition`, a record modified since is refused alone.
   */
  updateRecords?: (
    orgId: string,
    objectName: string,
    records: Record<string, unknown>[],
    condition?: WriteCondition,
  ) => Promise<UpdateResult[]>;
  /**
   * Delete records the platform wrote a moment ago with one of the run's, that
   * stand beside the run's own: nothing else of the target is ever deleted.
   * Optional — when omitted, they are left there and said.
   */
  deleteRecords?: (orgId: string, objectName: string, ids: string[]) => Promise<UpdateResult[]>;
  /** Publish a Knowledge article written as a draft: left out by a rehearsal, which publishes none. */
  publishArticle?: PublishArticle;
  /**
   * Upsert records on a Salesforce org via an external Id field. Used by
   * the upsert path (`ExecuteOptions.upsertMode = 'auto'`) so re-runs
   * patch existing target rows instead of failing on DUPLICATE_VALUE.
   * Optional — when omitted, the executor falls back to insert.
   */
  upsertRecords?: (
    orgId: string,
    objectName: string,
    externalIdField: string,
    records: Record<string, unknown>[],
  ) => Promise<InsertResult[]>;
  /** Get field metadata for an object (queryable, createable, reference flags). */
  describeFields: (orgId: string, objectName: string) => Promise<FieldInfo[]>;
  /**
   * Whether the SObject as a whole accepts inserts on this org. False for
   * read-only system entities like CaseHistory, ContentDocumentLink,
   * AuditTrail variants, etc. When provided, the executor consults this
   * before scheduling inserts so unsupported nodes are skipped cleanly
   * rather than failing record-by-record at runtime — with an error when
   * the clone holds records of them, which it then cannot write. A dry run
   * consults it as well; reference data, matched by name and never
   * inserted, is not asked about.
   */
  isObjectCreatable?: (orgId: string, objectName: string) => Promise<boolean>;
  /**
   * The key prefix and record types of an object, from the describe the run
   * already holds for it — a writer that would have to describe again for
   * this should leave it out.
   *
   * The key prefix is what makes sure an id a duplicate refusal names belongs
   * to the object written before children are linked to it; the record types
   * say which ones the running user may not use, so the object is held back
   * before a single record of it is refused. Optional: without it an id is
   * checked for form alone and record types are left to the platform.
   */
  describeObject?: (orgId: string, objectName: string) => Promise<TargetObjectInfo>;
  /**
   * The same, read again from the org rather than from what the run holds:
   * asked of the objects a run writes once the mute's lease assigned a
   * permission set, which may have opened record types to the user the run
   * writes as. Absent, such a run says what the describe it holds gives a
   * record created without a record type, and what it reads back once
   * written.
   */
  describeObjectAgain?: (orgId: string, objectName: string) => Promise<TargetObjectInfo>;
  /**
   * What one record type of an object allows of every picklist field, from
   * the org's UI API in one request: the values it keeps, its default, and for
   * a dependent picklist the values each controlling value allows. A
   * restricted picklist refuses at insert a value the row's record type does
   * not keep, though the describe lists it among the field's active values.
   * Optional: without it a value is checked against its field's values alone.
   */
  recordTypePicklists?: (
    orgId: string,
    objectName: string,
    recordTypeId: string,
  ) => Promise<RecordTypePicklists>;
  /** Optional batch strategy for splitting inserts into batches. */
  batchStrategy?: ForgeBatchStrategyService;
  /**
   * Anonymize one object's rows before insert, as `ExecuteOptions.anonymization`
   * asks. Optional: without it each run anonymizes with a `ForgeAnonymizer`
   * of its own, so a caller that asks for anonymization cannot get the rows
   * back untouched for want of wiring.
   */
  anonymize?: (request: ForgeAnonymizeRequest) => Record<string, unknown>[];
  /**
   * The content of one file, base64-encoded. With the two below, what a run
   * asked to copy files needs; a caller that wires none of them cannot, and
   * such a run is refused before anything is read.
   */
  readFileBody?: FileCopyDeps['readFileBody'];
  /** Create one record carrying a file's content, in a call of its own. */
  insertFile?: FileCopyDeps['insertFile'];
  /** The file storage an org has left, in MB. */
  remainingFileStorageMB?: FileCopyDeps['remainingFileStorageMB'];
  /**
   * How many requests to Salesforce these deps have sent so far: each query
   * and each further page of one, each describe not already held, each read
   * of a record type's picklist values, each call of up to 200 records
   * written, each file read or written, the file storage asked for. A run's
   * calls are what this says at its end less what it said at its start.
   * Optional: without it a run counts no call, and says so by leaving
   * `apiCalls` out.
   */
  requestsSent?: () => number;
  /**
   * The id of the user the run writes to an org as: the owner the platform
   * gives an opportunity sent without one, whose member and splits it writes
   * with the opportunity. Asked by a simulation, which writes no opportunity
   * and asks the target for no owner: a team row a decision gives that user
   * is then linked to the platform's, as the run links it. Optional: without
   * it a simulation stands an id of its own for that user, and says such a
   * row inserted.
   */
  runningUser?: (orgId: string) => Promise<string | undefined>;
  /** The dates a run moves on the records of other runs into an org, kept for their removals (`CloneDates`). */
  datesOf?: (orgId: string) => MovedDates;
  /**
   * The time an org says it is, as SOAP `getServerTimestamp` answers it: what
   * a real run keeps the target's clock by (`journalClock`). Optional: without
   * it, a removal reads the journal's times by the gap as it runs.
   */
  orgTime?: (orgId: string) => Promise<string>;
  /**
   * The currency of an org of one currency, as the API's `getUserInfo` says
   * it (`orgDefaultCurrencyIsoCode`, said only where the org does not hold
   * several); undefined when it holds several or will not say. What a price
   * of a source with several goes as in it (`pricesKeyOf`). Optional:
   * without it, the first live price of each product and book is kept.
   */
  orgCurrency?: (orgId: string) => Promise<string | undefined>;
  /**
   * Send records of one object to an org as one Bulk API 2.0 job and answer
   * each (`forgeBulkWrite`), through the run's own job limiter
   * (`bulkManager`), one job at a time. Throws `BulkJobLostError` once the
   * job was closed and could not be read back, its rows perhaps written; an
   * org it cannot reach throws before any job is opened. Its calls are
   * counted in `requestsSent` as they go. Optional: without it every write
   * goes by REST.
   */
  bulkWriteRecords?: (
    orgId: string,
    objectName: string,
    operation: 'insert' | 'upsert' | 'update',
    records: Record<string, unknown>[],
    options: BulkWriteRecordsOptions,
  ) => Promise<BulkWriteAnswer>;
  /**
   * The objects an active duplicate rule of an org watches, or undefined when
   * the org will not say. A Bulk API job carries no header that waives a
   * rule, so a run that sends jobs writes these by REST.
   */
  duplicateRuleObjects?: (orgId: string) => Promise<ReadonlySet<string> | undefined>;
}

/**
 * How a statement is read: `all`, through the org's `queryAll` rather than
 * `query`. A clone of the whole org reads tasks and events so: an org
 * archives an activity a year after it is done, and `query` answers none of
 * those — the clone would have left out every activity older than a year
 * without a word. `queryAll` answers the rows in the recycle bin as well,
 * which the statement leaves out (`IsDeleted = false`).
 */
export interface ReadOptions {
  all?: true;
}

/** How one write is sent as a Bulk API job: see {@link ForgeExecutorDeps.bulkWriteRecords}. */
export type BulkWriteRecordsOptions = Pick<
  ForgeBulkWriteOptions,
  'externalIdField' | 'signal' | 'onOpened'
> & {
  /** The run's job limiter: one job at a time, the run's own. */
  bulkManager: BulkApiManager;
};

/** Progress event emitted during execution. */
export interface ForgeProgressEvent {
  /** Object being processed. */
  objectName: string;
  /** Current status of the object. */
  status: ForgeNodeStatus;
  /** Progress percentage (0-100). */
  progress: number;
  /** Human-readable status message. */
  message: string;
  /**
   * What the node turned out to hold, once the run has read it.
   *
   * A graph built from a template is assembled locally, with every count at
   * zero, on the promise that "the real record counts arrive later via the
   * executor's per-node query". They never did: this event carried four fields
   * and none of them was a count, so the cards read "0 records, 0 fields" about
   * objects that were being cloned at that moment. Absent on events that do not
   * know — a status change is not a measurement.
   */
  recordCount?: number;
  fieldCount?: number;
  createableFieldCount?: number;
  /** While the files are copied, the one under way. Absent from every other event. */
  file?: ForgeFileUnderWay;
}

/** Sample of a record that failed insertion, with the platform errors. */
export interface ExecutionErrorSample {
  /** Compact key=value summary of up to 4 fields (for UI display). */
  recordSummary: string;
  /** Error messages returned by Salesforce, one per error on the record. */
  messages: string[];
}

/** Aggregated error report for a single object that failed during execution. */
export interface ExecutionObjectError extends Pick<ForgeExecutionError, 'notSent' | 'code'> {
  /** API name of the object. */
  objectApiName: string;
  /** Stage where the failure happened — 'query' (read source), 'insert', 'scope'. */
  stage: 'query' | 'insert' | 'scope';
  /** Number of records that failed at this stage. */
  failedCount: number;
  /** Total records attempted at this stage (0 for 'scope' stage). */
  attemptedCount: number;
  /** Up to 3 sample failures (truncated to keep payloads UI-friendly). */
  samples: ExecutionErrorSample[];
  /**
   * Set on the report of reference data rows the target holds no match for:
   * see `ForgeExecutionError.referenceData`. Absent from every other report.
   */
  referenceData?: boolean;
  /**
   * Set on the report of an object skipped whole — a parent its rows cannot
   * be written without failed, or the target takes no insert of it while the
   * clone holds records of it: see `ForgeExecutionError.skipped`. Absent from
   * every other report.
   */
  skipped?: boolean;
  /**
   * Set on the report of records written as drafts the run could not give
   * their status back: see `ForgeExecutionError.leftDraft`. Absent from every
   * other report.
   */
  leftDraft?: boolean;
  /** Of those, how many may have their status: see `ForgeExecutionError.perhapsDraft`. */
  perhapsDraft?: number;
  /** Those left drafts because the run excludes what their status needs: see `ForgeExecutionError.leftDraftAsAsked`. */
  leftDraftAsAsked?: boolean;
  /** The lookups the second pass still owes, and those someone set since: see `ForgeExecutionError`. */
  lookupsOwed?: ForgeLookupsOwed[];
  lookupsSetSince?: ForgeLookupsOwed[];
  /** The other fields someone set since: see `ForgeExecutionError.valuesSetSince`. */
  valuesSetSince?: ForgeLookupsOwed[];
  /** The rows the earlier parts of the run lost: see `ForgeExecutionError.refusedEarlier`. */
  refusedEarlier?: RowsLost;
  /** The parents it could not bring along, by object: see `ForgeExecutionError.parentsNotCopied`. */
  parentsNotCopied?: ForgeParentsNotCopied[];
}

/**
 * The rows of one object the target refused because it already held them.
 * Reported apart from created and failed rows: a linked row is neither.
 */
export interface ExistingRecordReport {
  /** API name of the object. */
  objectApiName: string;
  /** Rows mapped onto the record the refusal named; their children link to it. */
  linked: number;
  /**
   * Of `linked`, the rows whose record is one the run created itself: the
   * target refused them as copies of a record the run had just written.
   * Absent when there were none.
   */
  linkedToCreated?: number;
  /**
   * Rows refused as duplicates without one record to trust. Counted as
   * failed, and their children lose the lookup.
   */
  unidentified: number;
}

/**
 * The rows of one object the run had to write and never sent, as the line
 * that ends the object says them: see `ExecutionSummary.notSentByObject`.
 */
export interface NotSentReport {
  /** API name of the object. */
  objectApiName: string;
  /** Rows never sent. */
  notSent: number;
}

/** Summary returned after execution completes. */
export interface ExecutionSummary extends UnattributedSaid, AnonymizedSaid, WrittenOverSaid {
  /** Number of records the run created. */
  successCount: number;
  /**
   * Records an upsert matched by their external id and wrote over: the target
   * held them before the run. Counted in neither `successCount` nor
   * `linkedCount`, and never among what the run created.
   */
  updatedCount: number;
  /**
   * Records the target already held, linked to and never written: the rows
   * it refused as duplicates and named, and reference data matched by name.
   * Counted in neither `successCount` nor `failedCount`.
   */
  linkedCount: number;
  /**
   * Records a simulation would have inserted, as its write stage, which sends
   * nothing, counted them. It writes nothing, so they are counted here and
   * never as created. Zero on a real run.
   */
  wouldInsertCount: number;
  /** Of them, those an `--upsert` would match by an external id: inserted, or written over. Set when there are any. */
  wouldUpsertCount?: number;
  /** Number of records that failed to insert. */
  failedCount: number;
  /** Number of skipped objects. */
  skippedCount: number;
  /** Total remapped IDs. */
  remapCount: number;
  /** Per-object error reports — populated whenever any record or object fails. */
  errors: ExecutionObjectError[];
  /**
   * Objects whose source read stopped on a bound rather than at the end of
   * the cursor: everything past the bound was never cloned. Empty on a run
   * that read every object whole.
   */
  truncatedObjects: string[];
  /**
   * Objects whose read stopped at the cap on each object
   * (`maxRecordsPerObject`) with rows left: the cap and the objects. Absent
   * when no read reached it.
   */
  cappedObjects?: { perObject: number; objects: string[] };
  /**
   * The fields the user left out that name no object or no field of the
   * source (`matchFieldExclusions`): those fields are not left out of
   * anything. Absent when every exclusion names a field.
   */
  fieldExclusionsUnmatched?: ForgeFieldExclusionUnmatched[];
  /** The parents from outside the run past the most it copies (`maxOrphanParentExpansions`). Absent when none. */
  orphanParentsCapped?: ForgeOrphanParentsCapped;
  /** The parents it did copy from outside the run, by object, counted in `successCount` or `wouldInsertCount`. Absent when none. */
  orphanParentsCopied?: ForgeOrphanParentsCopied[];
  /** The parents brought along, copied or read by id, left alone in the target. Absent when none. */
  parentsLeftAlone?: ForgeParentsLeftAlone[];
  /**
   * Full source→target ID mapping table produced during execution. Lets
   * the caller audit which source-org record became which target-org
   * record (BA need: post-clone reconciliation, CSV export, or a "where
   * did this Account go on the new sandbox?" lookup). Always populated
   * — empty Record when no inserts succeeded. Persisted as part of the
   * checkpoint state for resume.
   */
  remapTable: Record<string, string>;
  /**
   * Per object, the rows the target refused because it already held them —
   * linked, or not identified. Empty when the target held none.
   */
  existingRecords: ExistingRecordReport[];
  /**
   * Source ids whose `remapTable` entry is a record the target already held:
   * linked to, matched by name, or the standard price book.
   */
  existingSourceIds: string[];
  /**
   * Source ids whose `remapTable` entry is a record an upsert matched by its
   * external id and wrote over. The table's other entries, neither these nor
   * `existingSourceIds`, are the records this run created.
   */
  updatedSourceIds: string[];
  /**
   * The records of `remapTable` the platform wrote with one this run created:
   * linked to, the run never having written them. It deletes those of
   * `existingSourceIds` with that record, so a removal neither keeps them nor
   * deletes them on their own.
   *
   * - The contact of a person account the run created: "You can modify a
   *   person contact but you can't create or delete a person contact …
   *   Instead, delete or modify the account" (SOAP API Developer Guide,
   *   "Person Account Record Types").
   * - The direct relation of a contact the run created to its account: "To
   *   remove a direct relationship between a contact and an account, change
   *   the contact's primary account or delete the contact" (Salesforce Help,
   *   "Considerations for Relating a Contact to Multiple Accounts").
   * - The task the platform wrote with an email the run created, one a
   *   contact. "Deleting an EmailMessage record automatically deletes the
   *   associated Task" (Salesforce Help, knowledge article 000384885) says it
   *   of the one the email names alone: they are in `createdByObject` too,
   *   for a removal to delete each.
   * - The relation the platform wrote to the who of such a task, or of a task
   *   or an event the run created: it goes with its activity.
   *
   * Absent when there were none.
   */
  withTheirRecordSourceIds?: string[];
  /**
   * Of `linkedCount`, per object, the rows linked to what the platform wrote
   * itself with a record the run created, or would on a dry run: the owner's
   * member and split of an opportunity, the contact of a person account, the
   * task of an email, the direct relation of a contact to its account, the
   * relation of a task's or an event's who. None of them was in the target
   * before the run, which the rest of `linkedCount` was. Absent when there
   * were none.
   */
  writtenByThePlatform?: Array<{ objectApiName: string; rows: number }>;
  /**
   * Per object, the rows of `remapTable` this run created and the ones it
   * linked to a record the target already held — the table counted by object.
   */
  remapByObject: ForgeRemapObjectCounts[];
  /**
   * Per object, the rows the run had to write and never sent, as the line
   * that ends the object says them: those a cancel kept from the target as
   * the object was written, and the emails that waited for their task when
   * the run stopped before their write. Neither created nor failed, they were
   * said on that line and counted nowhere else. Absent when there were none —
   * always, on a run that went to its end.
   */
  notSentByObject?: NotSentReport[];
  /**
   * Per object, the source ids of the rows this run created, in the order it
   * wrote them: what removing the run's records reads backwards.
   */
  createdByObject: ForgeCreatedRecords[];
  /**
   * Per object, the rows the run read from the source to clone — to write, to
   * find in the target by name, or, on a dry run, that it would have inserted
   * — in the order it read them. The graph's counts are discovery's, of whole
   * tables; these are the clone's. An object it did not read is not listed.
   */
  readByObject: ForgeReadRecords[];
  /**
   * Objects whose read from the source failed, in the order they failed:
   * nothing of them was cloned. A run of whole tables counts the rows it
   * meant to read of each in `failedCount` too; a record-scoped one never
   * learned how many rows its scope held of them, so it counts none, and an
   * object here is a failure of the run all the same.
   */
  failedReads: string[];
  /**
   * What the run did with the files of the records it cloned — or, on a dry
   * run, would do. Absent when it was not asked to copy them.
   */
  files?: ForgeFilesReport;
  /**
   * Per object with records to write, the fields left out because they hold a
   * file's content: read, each gave its file's address, which written back
   * would have stood where the content belongs. Absent when there were none.
   */
  fileContentFieldsLeftOut?: ForgeFieldsLeftOut[];
  /**
   * Per object with records to write, the classic encrypted fields the user
   * the source is read as reads masked, lacking View Encrypted Data: left out
   * of every record rather than copied as their masks. Absent when there were
   * none.
   */
  encryptedFieldsLeftOut?: ForgeFieldsLeftOut[];
  /**
   * Per object and field, the fields the source lets the run write and the
   * target does not, that rows sent carried a value of, and why the target
   * took none (`FieldsNotWritten`). Absent when there were none.
   */
  fieldsNotWritten?: ForgeFieldNotWritten[];
  /**
   * Per object and field, the picklist values the run did not write as it read
   * them, the target being bound to refuse them: replaced by the record type's
   * default — or, for a field the target requires that the record type sets no
   * default for, by the first value it allows — or left out, and why. Absent
   * when there were none.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /**
   * Per object, the rows written in another currency than they were read in —
   * the target does not hold theirs active, or the user mapped it — and what
   * became of their amounts (`core/common/recordCurrencies.ts`). Absent when
   * there were none.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /** The order products written without the list price read: `ForgeExecutionResult.listPricesLeftOut`. */
  listPricesLeftOut?: number;
  /** The prices written at the target's standard price: `ForgeExecutionResult.pricesAtStandard`. */
  pricesAtStandard?: number;
  /**
   * Per object of the target with a record type besides Master, the records
   * the run created — on a dry run, would create — without a record type,
   * why each went without one, the type the target's describe says it gives
   * them, and, once a real run's writes are through, what the first of them
   * were read back holding. Absent when there were none.
   */
  recordTypesGiven?: RecordTypeGiven[];
  /**
   * Per object, the rows the target refused on fields it named — a validation
   * rule, or a restricted picklist refusing their value — that went in once
   * written again without them, and those sent without a value it had refused
   * under their record type: each field, what refused it, the refusal that
   * named it, and how many rows went without it. Counted among the rows
   * created or updated too. Absent when there were none.
   */
  writtenWithoutFields?: ForgeWrittenWithoutFields[];
  /** What the run sent again for a record lock: see `ForgeExecutionResult.sentAgainForALock`. */
  sentAgainForALock?: ForgeSentAgainForALock[];
  /** The relations it linked to the platform's: see `ForgeExecutionResult.directRelations`. */
  directRelations?: ForgeDirectRelations;
  /** The Knowledge articles it published: see `ForgeExecutionResult.articles`. */
  articles?: ForgeArticles[];
  /**
   * The lookups a lookup filter of the target refused, which the run left
   * empty — the row written again without them, or the second pass refused —
   * per object and field, by record in the target. Absent when there were
   * none, and from a simulation.
   */
  lookupsLeftEmptyByFilter?: ForgeLookupsLeftEmpty[];
  /**
   * Whether the run neutralized the email addresses and phone numbers of the
   * rows it sent — or, on a dry run, would send — and how many per object and
   * field. Set by every run; absent from summaries built elsewhere.
   */
  contactPoints?: ForgeContactPointsReport;
  /** The names of its other records the mode `everything` read its texts for. */
  namesInTexts?: NamesInTexts;
  /**
   * Per object, the personal External IDs the run wrote as read, each the key
   * an upsert matched rows by (`KeysAsRead`). Absent when it wrote none so.
   */
  keysAsRead?: ForgeFieldsAnonymized[];
  /**
   * Whose the records the run sent went in as (`ExecuteOptions.owners`),
   * counted by record: kept, or given to the user the run writes as, with why.
   * Absent when the run sent no record whose object has an owner it writes.
   */
  owners?: ForgeOwnersReport;
  /**
   * When the target dated the run's writes, read from the records it created
   * once it had written them. Absent when it created nothing, or on a dry run.
   */
  writtenBetween?: ForgeWrittenBetween;
  /** Of a run the target did not date, what `writtenBetween` would say under that name. */
  changedAsItWrote?: string[];
  /**
   * The requests to Salesforce the run sent, as its deps count them
   * (`requestsSent`): its reads, the describes and the record types'
   * picklist values it needed, its writes, the second pass and the files
   * alike, up to where it ended or stopped. Absent when the deps count none.
   */
  apiCalls?: number;
  /** Of those, the calls sent again, by why, the most first: see `CallsSentAgain`. Absent when none was. */
  callsSentAgain?: readonly CallsSentAgainFor[];
  /** Set on a simulation, which wrote nothing: see `ExecuteOptions.dryRun`. */
  dryRun?: true;
  /**
   * Of a clone from records (`ExecuteOptions.roots`), what it did of its
   * roots: see `ForgeRunRoots`. Absent from every other run.
   */
  roots?: ForgeRunRoots;
  /**
   * Of the same clone, the requests it had sent once every row was read,
   * before its first write, each page and describe counted: what its bound
   * on requests to the source weighed. The deps count the describes and the
   * few reads of the target with them (`requestsSent`), so it is the source's
   * at most. Absent from any other run, and when the deps count none.
   */
  reads?: { source: number };
  /**
   * What a simulation found the target would refuse or change, row by row.
   * Absent from a real run.
   */
  gaps?: ForgeGap[];
  /**
   * The user's decisions the run applied, each with the rows it changed.
   * Absent when none changed a row.
   */
  decisionsApplied?: ForgeDecisionApplied[];
  /**
   * Per object, the rows of a call whose answer never came back, by source id
   * (`BatchWriteResult.mayHaveBeenWritten`): the target may hold any of them,
   * and the removal of the run's records cannot reach them. Absent when every
   * call was answered.
   */
  mayHaveBeenWritten?: Array<{ objectApiName: string; sourceIds: string[] }>;
  /**
   * The objects a call of which threw, a read of them that no org answered
   * among them: rows of them were never sent, or never answered. Absent when none.
   */
  cutShort?: string[];
  /**
   * Set when the run mapped more source ids than `stream.summaryBound`: the
   * ids are in its journal, and `remapTable`, `createdByObject`,
   * `existingSourceIds`, `updatedSourceIds` and `withTheirRecordSourceIds`
   * are left empty, but for those its disk refused — the counts beside them
   * stand.
   */
  remapInJournal?: true;
  /**
   * Of a run whose ids are in its journal (`remapInJournal`), the records of
   * `linkedCount` the platform wrote with one the run created, and deletes
   * with it: what `withTheirRecordSourceIds` would have listed, counted, the
   * ids being marks of the journal (`ForgeRunStore.withTheirRecord`). Absent
   * when there were none.
   */
  withTheirRecordCount?: number;
  /**
   * The records of `linkedCount` linked to a record the run created itself —
   * the target refused the row as a copy of a record the run had just
   * written — which a removal of the run takes with that record: counted as
   * each node's line says them, the record created in this part or an
   * earlier one. Of a run whose ids are in its journal (`remapInJournal`),
   * read from it on the same rule (`ForgeRunStore.linkedToCreatedCount`).
   * Absent when there were none.
   */
  linkedToCreatedCount?: number;
  /**
   * Of a run of a sample of the whole org, how it was drawn and what it wrote
   * of each object of its plan: written or linked to, gone from the source
   * since the plan, held back for a record that changed since. Absent from
   * every other run, and from a dry run's, whose plan its gate says.
   */
  sample?: WholeOrgSampleResult;
}

/**
 * Rows a record is not whole without, which a run cloned from a record reads
 * under it whatever the cap on discovery, and the lookup that names it: an
 * opportunity product's revenue and quantity schedules.
 *
 * Run for real at the clone's default cap of fifty objects, an opportunity
 * with revenue schedules was cloned with its product line and without the
 * schedules: discovery filled the cap with the opportunity's other children
 * before it reached them, and only TRUNCATED said anything. The line's price
 * came whatever the cap (`withTheCatalogItNeeds`); its schedules now do too.
 *
 * So do the relations of an email: they say to whom it went, and a clone one
 * level deep from its case wrote it tied to nobody, without a word. The other
 * rows that go with a record are counted and said (`PastTheGraph.ts`).
 */
const ROWS_A_RECORD_COMES_WITH: Readonly<
  Record<string, { readonly object: string; readonly lookup: string }>
> = {
  OpportunityLineItem: { object: 'OpportunityLineItemSchedule', lookup: 'OpportunityLineItemId' },
  [EMAIL_MESSAGE]: { object: EMAIL_RELATION, lookup: 'EmailMessageId' },
};

/** A node the run adds for the status of its parent's records, and how its rows name them. */
interface ChildOfAStatus {
  /** The object whose records past Draft take their status back only with its rows under them. */
  readonly parent: string;
  /** The lookup of its rows that names the parent. */
  readonly lookup: string;
}

/**
 * Why the target takes no record of an object outside the graph that rows read
 * cannot be written without: it refuses inserts of it, or it does not have it
 * — its describe answers `NOT_FOUND`, as for one the user the run writes as
 * cannot see. See `readParentsOutsideTheGraph`.
 */
type TargetRefusal = 'not-creatable' | 'not-in-target';

/**
 * What a row held back for an object the user excluded by name needed of it —
 * or for an object outside the graph the target takes no record of.
 */
interface HeldForExclusion {
  /**
   * The lookup that names the record it cannot be written without; for a
   * price sold under a selling model, the lookup that names the model.
   */
  readonly field: string;
  /** The object excluded, or the one the target takes no record of. */
  readonly excluded: string;
  /**
   * The object of the row that lookup names, when that row is itself held
   * back for `excluded`: a line whose price is.
   */
  readonly through?: string;
  /**
   * For a row of the catalog that only rows held back for `excluded` name —
   * a product only lines held back sell — the object of one of those rows;
   * `field` is then its lookup that names the row.
   */
  readonly namedBy?: string;
  /**
   * Set when the user did not exclude `excluded`: an object outside the graph
   * whose records the target cannot take, and why.
   */
  readonly target?: TargetRefusal;
}

/**
 * Per-`execute()` shared state threaded through the node pipeline. The
 * stages receive the slices they need; the executor stays the single owner
 * of counters, error reports and ID mappings.
 */
/**
 * What reading a node produced, held between the read pass and the write one.
 *
 * A record-scoped run reads outwards from the root and writes parents first,
 * and those two orders disagree: an object reached only through one of its own
 * children — a product behind a price book entry behind an opportunity's line
 * items — is read late and has to be written early. Holding the rows between
 * the passes is what lets each order be the one it needs to be.
 */
interface PrereadNode {
  /** Source-org field metadata for the node. */
  fieldInfos: FieldInfo[];
  /** Field names createable on the source org. */
  createableSet: Set<string>;
  /** The rows read from the source org. */
  records: Record<string, unknown>[];
  /**
   * A target describe started alongside the source query, or null when the
   * write does not follow straight away.
   */
  targetSetsPending: Promise<SettledTargetFieldSets> | null;
}

/**
 * Where the read of an object of a run read page by page stands, and what its
 * pages written so far came to: see `streamNode`.
 */
interface NodeCursor {
  /** The pages of its statement, opened by its first read. */
  pages?: AsyncGenerator<Record<string, unknown>[]>;
  /** Whether the statement has no page left, or the ceiling cut it. */
  ended: boolean;
  /** Pages the statement has given so far. */
  taken: number;
  /** Rows of the object read, a run this one resumes included. */
  read: number;
  /** Rows the nearer of the ceiling and the cap leaves to read; undefined without either. */
  room?: number;
  /** Which bound `room` is of: past the cap, the object is capped; past the ceiling, truncated. */
  cutBy?: 'cap' | 'ceiling';
  /** The id the read resumes after, from a run before this one. */
  readonly resumeAfter?: string;
  /** The id of the last row read. */
  lastId?: string;
  /** The rows it lost so far, a run this one resumes included: see `lostSince`. */
  readonly lost: ReturnType<typeof lostSince>;
  /** Whether a read of one of its pages failed. */
  failed?: boolean;
  /** Whether a call of one of its pages threw, rows of it never sent: its checkpoint stays before them. */
  cutShort?: true;
  /** The source fields its first read described, kept for the pages after. */
  described?: FieldInfo[];
  /** The target describe its first read started, kept for the pages after. */
  targetSets?: PrereadNode['targetSetsPending'];
  /** What its pages written so far came to. */
  readonly carry: PageCarry;
  /** The pass that reads the object again after its turn, when this read is one. */
  readonly pass?: StreamPass;
}

/**
 * A second read of an object read page by page, after its turn: the emails
 * on a case of a clone of the whole org, read again once the tasks they name
 * are written (`streamEmailsAfterTheirTask`). Its pages are read under the
 * object's filter and `where`, in the order of their ids, after its own
 * checkpoint (`name`), and only the rows `keep` keeps are written.
 */
interface StreamPass {
  /** Its name, as its checkpoint is kept under: see `checkpointKey`. */
  readonly name: string;
  /** What its statement adds to the object's filter. */
  readonly where: string;
  /** The rows it writes, of those it reads. */
  readonly keep: (row: Record<string, unknown>) => boolean;
  /** Which of those it leaves out all the same, asked of a page at once. */
  readonly without?: (rows: Record<string, unknown>[]) => Promise<ReadonlySet<string>>;
  /** The rows it expects to write: what a cancel between two pages keeps from the target. */
  readonly expected: number;
  /** How the line a cancel stops it with begins. */
  readonly stopped: string;
  /** How the line that ends it is said. */
  readonly end: StreamedNodeEnd;
}

/**
 * How the line that ends an object read page by page is said, when not as
 * any object's: the emails, whose two passes end on one line
 * (`streamEmailsAfterTheirTask`).
 */
interface StreamedNodeEnd {
  /** Where the line goes: the run's progress by default. */
  readonly say?: (event: ForgeProgressEvent) => void;
  /** How it begins, in place of `Completed <object>`. */
  readonly label?: string;
  /** Said after the counts. */
  readonly note?: string;
  /**
   * The object's second read (a {@link StreamPass}): its turn said the rows
   * held back for an exclusion, which this line does not say again.
   */
  readonly again?: true;
}

/** A Salesforce id, 15 or 18 characters: what a checkpoint's id must be to go into a statement. */
const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The most contact roles a run read page by page reads at its gate to tell
 * those the platform writes with the run's opportunities: one page of a read.
 * Past it the gate says how many there may be, counted in, and reads no more.
 */
const ROLES_TOLD_AT_THE_GATE = 2000;

/**
 * What the record types of a table read page by page say before its first
 * page is read: see `recordTypesOfTable`.
 */
interface TableRecordTypes {
  /**
   * The record types closed to the user the run writes as, and those the
   * target has none of (`unmapped`, `recordTypesTheTargetLacks`), each with
   * its rows.
   */
  readonly closed: UnavailableRecordTypeUse[];
  /** The rows the count found, of every record type: what holding the table back holds. */
  readonly rows: number;
  /** The source's record types the rows of `closed` carry as read: what a read of those rows asks by. */
  readonly closedInSource: readonly string[];
  /** Of them, those of the record types the target has none of. */
  readonly lackingInSource: readonly string[];
  /** The target's describe of the object: the record types a gap may map to. */
  readonly target: TargetObjectInfo | null;
}

/**
 * What the pages of an object read page by page came to, written so far: the
 * line that ends the object says it, and its failure is judged on it, as a
 * node read whole is judged on its rows.
 */
interface PageCarry {
  /** Pages handed to the write. */
  pages: number;
  /** Rows the reads kept, once what they hold back as they read is out. */
  rows: number;
  /** Rows sent to the target, after what the write holds back. */
  sent: number;
  succeeded: number;
  updated: number;
  linked: number;
  /** Of `linked`, the rows linked to a record the run created itself. */
  linkedToCreated: number;
  /**
   * Of `linked`, the rows linked to what the platform wrote with a record the
   * run created: see `BatchWriteResult.writtenByThePlatformCount`.
   */
  linkedByThePlatform: number;
  failed: number;
  /** Of `failed`, the rows no call carried to the target. */
  neverSent?: NeverSent;
  alreadyExists: number;
  unidentified: number;
  /** Rows the run retried wrote, linked to and not written again. */
  writtenBefore: number;
  /** Person accounts' contacts linked to the one the platform wrote. */
  withTheirAccount: number;
  /** Tasks linked to the one the platform wrote with an email of the run. */
  withTheirEmail: number;
  /** Of those, the tasks an update gave the source's fields: see `EmailTasks`. */
  emailTasksGiven: number;
  /**
   * Rows of an opportunity's team linked to the target opportunity owner's
   * member or split, which the platform writes with the opportunity, and to
   * the other records of a team the target held: never sent.
   */
  teamOwners: number;
  teamOthers: number;
  /**
   * Of those rows, how many went without the source's value of each field,
   * or whose value of it a simulation could not read: summed over the pages,
   * said once (`teamValuesNote`). Said page by page, the line that ends the
   * object repeated one note per page.
   */
  readonly teamValues: TeamValuesLeft;
  /**
   * Contact roles linked to the one the platform wrote with their
   * opportunity, for the contact it went in with, and how many of them an
   * update gave the source's fields: see `linkTheRolesThePlatformWrote`.
   */
  rolesOfTheirOpportunity: number;
  rolesGiven: number;
  /** Person accounts' contacts never sent, the target holding none of them. */
  personContactsUnlinked: number;
  /** Person accounts' contacts sent on their own, and why. */
  sentOnTheirOwn: number;
  onTheirOwnWhy: string;
  /** Rows held back for want of their parent. */
  withoutParent: number;
  /** The same rows, per lookup and parent object, for the report that ends the object. */
  readonly withoutParentGroups: Map<string, HeldGroup>;
  /** Whether those rows were reported, once the object ended or stopped. */
  withoutParentSaid?: boolean;
  /**
   * The rows of the object still to read, as its count says: what a cancel
   * between two pages keeps from the target.
   */
  rowsLeft: () => number;
  /** Rows held back before the write, per reason. */
  readonly held: Map<string, number>;
  /** Of a simulation that upserts, per key, the rows of the pages it would match: see `wouldBeWrittenRows`. */
  readonly upserted: Map<string, number>;
  /** Why a page held the object back whole, for a record type; the rows of every page are held then. */
  heldWhole?: string;
  heldWholeRows: number;
  /** The picklist values not written as read. */
  readonly picklists: PicklistChangeTally;
  /** The rows written in another currency than they were read in. */
  readonly currencies: CurrencyReplacementTally;
  /** Per lookup, the rows sent without it, the target holding no record of the id it names. */
  readonly lookupsNotCarried: Map<string, number>;
  /**
   * Per lookup at an object outside the run, the rows sent without it, the
   * target holding no record of the id it names.
   */
  readonly lookupsOutsideTheRun: Map<string, number>;
  /**
   * Per lookup, the rows sent without it, the record it names held back or
   * left aside by the run: see `lookupsHeldBackNote`.
   */
  readonly lookupsHeldBack: Map<string, number>;
  /**
   * The rows sent with the user the run writes as for owner, the target
   * holding the one they named inactive: see `ownersInactiveNote`.
   */
  ownersInactive: number;
  writtenWithoutFields?: WrittenWithoutFields;
  /**
   * The flags of relations linked to that could not be given back, counted
   * over the pages: the line that ends the object says each once.
   */
  flagsNotKept?: FlagsNotKept;
  /**
   * Of a run that upserts, the external ids its pages may match by, judged on
   * every row the run reads of the object: see `keysOfTheTable`.
   */
  tableKeys?: TableUpsertKeys;
}

/** No page written yet. */
function emptyPageCarry(): PageCarry {
  return {
    pages: 0,
    rows: 0,
    sent: 0,
    succeeded: 0,
    updated: 0,
    linked: 0,
    linkedToCreated: 0,
    linkedByThePlatform: 0,
    failed: 0,
    alreadyExists: 0,
    unidentified: 0,
    writtenBefore: 0,
    withTheirAccount: 0,
    withTheirEmail: 0,
    emailTasksGiven: 0,
    teamOwners: 0,
    teamOthers: 0,
    teamValues: { notKept: new Map(), unread: new Map() },
    rolesOfTheirOpportunity: 0,
    rolesGiven: 0,
    personContactsUnlinked: 0,
    sentOnTheirOwn: 0,
    onTheirOwnWhy: '',
    withoutParent: 0,
    withoutParentGroups: new Map(),
    rowsLeft: () => 0,
    held: new Map(),
    upserted: new Map(),
    heldWholeRows: 0,
    picklists: new PicklistChangeTally(),
    currencies: new CurrencyReplacementTally(),
    lookupsNotCarried: new Map(),
    lookupsOutsideTheRun: new Map(),
    lookupsHeldBack: new Map(),
    ownersInactive: 0,
  };
}

/**
 * The rows of an object read page by page that are in the target, written or
 * not: none of them failed, and what hangs from them has a parent.
 */
function settledOfCarry(carry: PageCarry): number {
  return (
    carry.succeeded +
    carry.updated +
    carry.linked +
    carry.writtenBefore +
    carry.withTheirAccount +
    carry.withTheirEmail +
    carry.teamOwners +
    carry.teamOthers +
    carry.rolesOfTheirOpportunity
  );
}

/**
 * What the line that ends an object read page by page says of the values its
 * linked rows went without: the flags of its relations, then the values of
 * its team's rows, each summed over the pages.
 */
function flagsNotKeptOfCarry(carry: PageCarry): string {
  return [flagsNotKeptNote(carry.flagsNotKept), teamValuesNote(carry.teamValues)]
    .flatMap((note) => (note ? [`, ${note}`] : []))
    .join('');
}

/** Count `reasons` into the rows a carry says were held back before the write. */
function carryHeld(carry: PageCarry, reasons: readonly HeldBackReason[]): void {
  for (const { count, why } of reasons) carry.held.set(why, (carry.held.get(why) ?? 0) + count);
}

/** The rows a carry says were held back before the write, per reason, in the order first met. */
function heldOfCarry(carry: PageCarry): HeldBackReason[] {
  return [...carry.held].map(([why, count]) => ({ count, why }));
}

/** A node read once and to be read again, with the source fields its read described. */
interface NodeReadOnce {
  readonly node: ForgeGraphNode;
  readonly fieldInfos: readonly FieldInfo[];
  /** Whether it was read while the object it is read again under waited for its turn. */
  readonly whileWaiting: boolean;
}

/**
 * The records a run kept per object and field whose lookup a lookup filter
 * of the target refused: past it, only how many. A filter that refuses every
 * row of a large run would otherwise hold its every id in the summary.
 */
const LEFT_EMPTY_BY_FILTER_KEPT = 5_000;

/** Per object and field, the lookups a lookup filter refused, which the run left empty. */
type FilterEmptiedLookups = Map<string, Map<string, { records: number; ids: string[] }>>;

/** Per object, the lookups written empty for a record outside the clone, by field and object pointed at. */
type LeftEmptyLookups = Map<
  string,
  Map<string, { field: string; parent: string | undefined; count: number }>
>;

/** Lookups the second pass of a run with a journal takes from it at a time. */
const SECOND_PASS_PAGE = 2_000;

/**
 * The pass of a clone of the whole org that reads the emails on a case once
 * the tasks they name are written, as its checkpoints name it: see
 * `streamEmailsAfterTheirTask`.
 */
const EMAILS_AFTER_THEIR_TASK = 'afterTask';

/** Rows the org answers a page of a query with, at most: what a read is counted in requests by. */
const ROWS_PER_PAGE = 2_000;

/** The source ids a run read: held in memory, or kept in its journal. See `ExecutionState.idsRead`. */
interface ReadIds {
  add(sourceId: string): unknown;
  has(sourceId: string): boolean;
}

/**
 * When an object whose rows a node read before it is to be read again under
 * was read: at its turn in the first pass — waiting for it, maybe — or after
 * that pass, before the catalog or after it. See `readUnderWhatWaited`.
 */
type ReadLate = 'at its turn' | 'before the catalog' | 'after the catalog';

interface ExecutionState {
  /** Normalized stage configuration resolved from `ExecuteOptions`. */
  readonly config: ForgeStageConfig;
  readonly sourceOrgId: string;
  readonly targetOrgId: string;
  readonly graph: ForgeGraph;
  readonly onProgress: (event: ForgeProgressEvent) => void;
  readonly remapper: IdRemapper;
  /** Scope cache — `null` outside record-scoped mode. */
  readonly scopeCache: RecordScopeCache | null;
  /** Scoped SOQL builder — `null` outside record-scoped mode. */
  readonly scopedBuilder: ScopedSoqlBuilder | null;
  /** RecordType translator — `null` when no mappings were supplied. */
  readonly recordTypeMapper: RecordTypeMapper | null;
  readonly referenceDataMapper: ReferenceDataMapper;
  readonly orphanExpander: OrphanExpander;
  readonly batchWriter: BatchWriter;
  /**
   * The sizes each object's calls go at once the target's automation refused
   * one for a Salesforce limit, and the smaller calls the run allows itself:
   * shared by its writer and its second pass, said on each object's line
   * (`sentSmallerNote`) and among the run's notes (`smallerCallsReports`).
   */
  readonly splitting: LimitSplitting;
  /** What each object's lines said of its rows sent smaller so far, by key. */
  readonly smallerCallsSaid: Map<string, number>;
  /**
   * How the run sends its writes as Bulk API jobs: set for a run that writes
   * through the Bulk API (`ExecuteOptions.writeApi: 'auto'`) and is not a
   * simulation, when the deps send jobs. Absent, every write goes by REST.
   */
  readonly bulk?: BulkTransport;
  /**
   * Of a clone of the whole org that sends jobs and has no `bulk` — a
   * simulation —, the objects it writes by REST whatever their number, read
   * of the target once (`restOnlyOfTheWholeOrg`): by the cut of its sample,
   * then by its gate.
   */
  restOnlyRead?: Promise<ReadonlySet<string>>;
  /** Objects whose downstream children must be skipped. */
  readonly failedObjects: Set<string>;
  /**
   * Of `failedObjects`, those failed by their rate that the target holds
   * rows of all the same: what hangs from them is judged row by row, by the
   * parent each row names (`skipForFailedParent`).
   */
  readonly failedInPart: Set<string>;
  /** The records read that did not go in, and why: a row that needs one is held back. */
  readonly notWritten: RecordsNotWritten;
  /**
   * Of a clone of the whole org, the source rows it holds back one by one,
   * by id: `held` for a row of a record type closed to the user the run
   * writes as, or one under a record the run did not write — counted as
   * failed; or, left aside and not counted as failed, why a row cannot go
   * in at all: a lookup it may not leave empty names a record the source
   * does not hold, or one outside the filter its object is read through, or
   * it hangs from one so left aside. What hangs from a row held back is held
   * back with it (`rowsHeldInTheWholeOrg`). Seeded by the gate, which counts
   * them (`heldAtTheGate`), and added to as the run writes; with them, the
   * ids of such records the run read as it wrote (`NOT_IN_THE_SOURCE`,
   * `OUTSIDE_THE_FILTER`).
   */
  readonly heldInTheOrg: Map<string, 'held' | ParentNotWritten>;
  /**
   * Of a clone of the whole org, the rows left aside — see `heldInTheOrg` —
   * per object, by lookup and parent: said on the object's line and in the
   * run's reports, not counted as failed.
   */
  readonly leftAside: Map<string, Map<string, ParentNotWritten & { count: number }>>;
  /** The objects whose turn has ended: a lookup at one names a record the run wrote, or did not. */
  readonly turnsEnded: Set<string>;
  /**
   * Objects the target refuses inserts on: read for whether the clone holds
   * any record of them, never written — on a dry run as on a real one.
   */
  readonly notCreatable: Set<string>;
  /**
   * Objects the target does not have — its describe answered `NOT_FOUND` —
   * or does not show the user the run writes as: neither read nor written,
   * each said once as an object skipped whole. See `reportNotInTarget`.
   */
  readonly notInTarget: Set<string>;
  readonly errors: ExecutionObjectError[];
  /** Objects whose source read hit a bound, in the order they were read. */
  readonly truncatedObjects: Set<string>;
  /** Objects whose read stopped at the cap on each object with rows left, in the order they were read. */
  readonly cappedObjects: Set<string>;
  /** The fields the user left out that name nothing in the source: see `matchFieldExclusions`. */
  readonly fieldExclusionsUnmatched: readonly ForgeFieldExclusionUnmatched[];
  /** Nullified cycle FKs queued for the pass-2 UPDATE. */
  readonly pendingFkUpdates: PendingFkUpdate[];
  /**
   * The lookups of the rows the run retried wrote that it could not fill in,
   * at records this run may write: patched once it has, dropped unsaid when it
   * has not — the run retried reported them. Empty outside a retry.
   */
  owedToRowsWrittenBefore: PendingFkUpdate[];
  /**
   * Nodes that were out of scope when their turn came, to be asked again
   * once the rest of the graph has filled the scope cache.
   */
  readonly deferredNodes: ForgeGraphNode[];
  /**
   * The included objects whose turn in a record-scoped run's first read pass
   * has not come yet. Empty outside that pass.
   */
  readonly turnsAhead: Set<string>;
  /**
   * Per object, the nodes whose read waits for its turn: a lookup their rows
   * cannot leave empty points at it. See `requiredParentAhead`.
   */
  readonly waitingFor: Map<string, ForgeGraphNode[]>;
  /**
   * Per object not read yet — its turn to come, waiting for another's, or
   * put off — the nodes read meanwhile under it: read again under its rows
   * when it is read late. See `parentsStillToReadOf` and
   * `readUnderWhatWaited`.
   */
  readonly readAgainUnder: Map<string, NodeReadOnce[]>;
  /**
   * Per object, the ids of its records asked for by id because rows read
   * after its read cannot be written without them: each asked once a run.
   * See `readWhatTheyCannotBeWrittenWithout`.
   */
  readonly askedForRowsThatNeedThem: Map<string, Set<string>>;
  /**
   * Of the ids a lookup at an object no clone creates names — a user, a queue
   * — or at an object outside the run, those the target was asked for, each
   * with whether it holds a record of it: asked once a run. See
   * `idsTheTargetLacks`.
   */
  readonly targetHolds: Map<string, boolean>;
  /** The objects the target refused a read of, asked so: not asked again. */
  readonly targetReadsRefused: Set<string>;
  /**
   * Of the users asked about in `targetHolds`, those the target holds
   * inactive, as rows carry them and as the target answered them: every ask
   * of the run asks a user's `IsActive` with it. See `inactiveOwnersToLeaveOut`.
   */
  readonly inactiveUsers: Set<string>;
  /**
   * Whether the user the run writes as may give a record an inactive owner
   * (Update Records with Inactive Owners), read of the target once, the first
   * time a row names an owner it holds inactive: see `writesInactiveOwnersOnce`.
   */
  readonly writesInactiveOwners: () => Promise<boolean>;
  /**
   * Of a run under `owners: 'same'`, the users and queues of the source found
   * again in the target, learnt as each object's rows come (`OwnersInTarget`):
   * of a run that carries ids as read, those the target holds no record of
   * under their Id, and a team's users. Absent from a run under `me`.
   */
  readonly sameOwners?: OwnersInTarget;
  /** Whose the rows the run sent went in as, counted as they are cleaned: see `ExecutionSummary.owners`. */
  readonly ownersSent: OwnersTally;
  /** The owners of the rows the run read: what its owner mappings are held against. */
  readonly ownersRead: OwnersRead;
  /**
   * Per object, the rows written with the user the run writes as for owner,
   * the target holding the one they named inactive, and those owners: said
   * once, at the end. See `inactiveOwnersReports`.
   */
  readonly ownersInactive: Map<string, OwnersInactive>;
  /**
   * Per object, per lookup at an object outside the run, the rows written
   * without it, the target holding no record of the id it names: said once,
   * at the end. See `lookupsOutsideTheRunReports`.
   */
  readonly lookupsOutsideTheRun: Map<string, Map<string, LookupOutsideTheRun>>;
  /**
   * Of a clone of the whole org, per object, per lookup, the rows written
   * without it, the record it names held back or left aside by the run: said
   * once, at the end. See `lookupsHeldBackReports`.
   */
  readonly lookupsHeldBack: Map<string, Map<string, LookupOutsideTheRun>>;
  /**
   * Objects no node of the graph holds whose records rows read cannot be
   * written without, read by id once every node has been read: the node each
   * is written as, in a turn of its own ahead of the rows that need it. See
   * `readParentsOutsideTheGraph`.
   */
  readonly parentsOutside: Map<string, ForgeGraphNode>;
  /**
   * Per object, the rows read by id because rows read cannot be written
   * without them, and the objects of those rows: said on the object's line.
   * See `readParentsOutsideTheGraph`.
   */
  readonly readAsParents: Map<string, { count: number; neededBy: Set<string> }>;
  /**
   * The source id of every row a read of the run took, to clone it or to find
   * it in the target: what tells a lookup at a record outside the clone from
   * one at a record the run read and could not write. See
   * `sayLookupsOutsideTheClone`.
   */
  readonly idsRead: ReadIds;
  /**
   * Catalog nodes read once the rest of the graph has been read, so their
   * scope is what the records read point at: those put off, and those read
   * at their turn for what they reached. See `sortNodesAskedAgain`.
   */
  readonly catalogNodes: CatalogNodeAskedAgain[];
  /**
   * Rows read from the source, keyed by object, awaiting their write — a
   * simulation's too, whose write sends nothing.
   */
  readonly preread: Map<string, PrereadNode>;
  /**
   * Per object, the rows read to clone it, as its last read left them: a node
   * of the catalog is read at its turn and again once the rest has been read,
   * and only the second read is what it clones.
   */
  readonly readByObject: Map<string, number>;
  /**
   * Per object, the rows the run had to write and never sent, as the line
   * that ends it says them. See `ExecutionSummary.notSentByObject`.
   */
  readonly notSent: Map<string, number>;
  /** Objects whose read from the source failed, in the order they failed. */
  readonly failedReads: Set<string>;
  /** Per object, the key prefix of its ids in the source org, once the run has told it. */
  readonly sourceKeyPrefixes: Map<string, string>;
  /** Per object read page by page, while it is: where its read stands. See `streamNode`. */
  readonly cursors: Map<string, NodeCursor>;
  /** Per object, the rows its count said the run would write, once shown to the gate. */
  readonly counted: Map<string, number>;
  /**
   * Per object read page by page, the record types its table holds that the
   * user the run writes as cannot use, counted before its first page: see
   * `recordTypesOfTable`. Undefined in the promise when they could not be
   * counted, and the pages are judged one by one.
   */
  readonly tableRecordTypes: Map<string, Promise<TableRecordTypes | undefined>>;
  /**
   * The objects whose key prefix a read has asked for, told or not: an object
   * whose describe fails is not asked again for each read after. See
   * `keyPrefixesNamedBy`.
   */
  readonly keyPrefixesAsked: Set<string>;
  /**
   * Objects this run reads or maps, the only ones a required lookup may hold
   * a scoped read to: the included nodes, and the standard price book's
   * object once that book is matched.
   */
  readonly readObjects: Set<string>;
  /**
   * Objects the run writes, or links to what the target holds: the included
   * nodes, less those the target refuses inserts on. A lookup at one of them
   * names a record the run means to write. See `cleanNodeRecords`.
   */
  readonly writtenObjects: Set<string>;
  /**
   * Whether the run carries selling models, so a price keeps its own: a book
   * then holds one price per product and selling model, and a custom price
   * needs the standard one of its selling model.
   */
  readonly sellingModels: boolean;
  /**
   * The source org's standard price book, once looked up. `null` when the run
   * carries no price book entries, or when the lookup found nothing.
   */
  standardPricebookId: string | null;
  /** Rows the target already held, per object, in the order they were written. */
  readonly existingRecords: ExistingRecordReport[];
  /** Per lifecycle object, the target's statuses and their categories, read once. */
  readonly lifecycles: Map<string, Promise<StatusCategories | undefined>>;
  /**
   * Records written as drafts, and the status each is still owed: given back
   * at the end of the run, or reported when the run stops before it.
   */
  readonly deferredStatuses: StatusOwed[];
  /**
   * The store of the run's journal, when the run keeps one: what it wrote,
   * read and owes is there instead of in the collections above. See
   * `ExecuteOptions.stream.store`.
   */
  readonly store?: ForgeRunStore;
  /**
   * Whether the lookups owed to the second pass go to the journal, and the
   * pass goes through them a page at a time: a run with a journal read in
   * one pass. A run that reads every node before it writes settles them
   * after each node, from memory.
   */
  secondPassInStore: boolean;
  /** Whether the statuses owed have been taken off for the run to give back: see `restoreStatuses`. */
  statusesGiven: boolean;
  /** Publishes the articles the source holds published, once everything is written. */
  readonly articles: ArticlePublisher;
  /**
   * The target ids of records left drafts because the user excluded what
   * their status needs: no status is given back to them. See
   * `reportDraftsExclusionsLeave`.
   */
  readonly leftDrafts: Set<string>;
  /** The records whose status the run looked at, so that it owes none twice. */
  readonly statusesLookedAt: StatusesLookedAt;
  /**
   * The nodes the run adds for the status of their parent's records, by
   * object: of their rows, only those under a record past Draft are cloned.
   * See `withWhatStatusesNeed`.
   */
  readonly statusChildren: ReadonlyMap<string, ChildOfAStatus>;
  /**
   * Per object whose status needs the rows of a node the run adds — or of an
   * object the run's exclusions can keep from being written — the source ids
   * of its records read past Draft, with the status each had: those written
   * as drafts and given their status back once the rest is written.
   */
  readonly pastDraft: Map<string, Map<string, string>>;
  /** The rows of those nodes read under records that need none, left out and said. */
  readonly noStatusNeeds: RowsNoStatusNeeds;
  /**
   * Per object, the rows read and not written because they cannot be without
   * a record of an object the user excluded by name, by source id, with what
   * they needed. See `holdBackWhatExclusionsCost`.
   */
  readonly heldForExclusions: Map<string, Map<string, HeldForExclusion>>;
  /**
   * The ids the rows held back once read name, each with the first of them
   * that named it: a row of the catalog only these name is not written. See
   * `leaveOutWhatOnlyRowsHeldBackName`.
   */
  readonly namedByRowsHeldBack: Map<string, HeldForExclusion>;
  /**
   * Per node of the catalog read at its turn, the rows that read took, until
   * it is read again with the rest of the catalog: rows of the clone all the
   * same (`idsTheClonesRowsName`).
   */
  readonly readAtItsTurn: Map<
    string,
    { records: Record<string, unknown>[]; fieldInfos: FieldInfo[] }
  >;
  /**
   * Per object of `STATUS_NEEDS_CHILDREN`, the source ids of its records the
   * rows read of the object under them name, in a run that excludes objects
   * by name: `kept`, by a row the run writes; `held`, by a row an exclusion
   * holds back, with what that row needed. See `reportDraftsExclusionsLeave`.
   */
  readonly statusChildrenRead: Map<
    string,
    { readonly kept: Set<string>; readonly held: Map<string, HeldForExclusion> }
  >;
  /** Counts the rows an order lacks when the run gives it its status: see `ShortOfRows`. */
  readonly shortOfRows: ShortOfRows;
  /** Anonymizes a node's rows before insert; `null` when the run anonymizes nothing. */
  readonly anonymize: ((request: ForgeAnonymizeRequest) => Record<string, unknown>[]) | null;
  /**
   * Makes the email addresses and phone numbers of every row unreachable
   * before it is written, and counts them; `null` when the run keeps them as
   * the source holds them.
   */
  readonly contactPoints: ContactPointNeutralizer | null;
  /** Per object, the fields the run anonymizes, once named from its describe. */
  readonly detectedPersonalFields: Map<string, string[]>;
  /** Per object, the fields anonymized and the short texts read in the rows the run sent. */
  readonly anonymizedAsWritten: AnonymizedAsWritten;
  /** The names its texts are read for, in the mode `everything`. */
  readonly names?: NamesOfTheRun;
  /** The contacts the run sent without their account: see `PrivateContacts`. */
  readonly privateContacts: PrivateContacts;
  /** The key each page of a run that upserts goes by, and the personal ones written as read. */
  readonly keysAsRead: KeysAsRead;
  /**
   * Per object, the source ids of the rows read to be cloned: the records
   * whose files the run copies, when it is asked to. Empty otherwise.
   */
  readonly fileScope: Map<string, string[]>;
  /** What copying the files chosen sends the target: see `ForgeWriteBoundary.fileRequests`. */
  fileRequests: number;
  /** In how many calls they go. */
  fileCalls: number;
  /** What the run did with the files, kept up to date as it goes; `null` when it copies none. */
  files: ForgeFilesReport | null;
  /** Per object, the fields left out of its records because they hold a file's content. */
  readonly fileContentFieldsLeftOut: Map<string, Set<string>>;
  /**
   * The classic encrypted fields of an object the source's user reads masked
   * (`maskedEncryptedFields`), each object described once, View Encrypted
   * Data asked once a run, of a source holding such a field.
   */
  readonly maskedSourceFields: MaskedFieldsOf;
  /** Per object, the encrypted fields left out of its records, read masked. */
  readonly encryptedFieldsLeftOut: Map<string, Set<string>>;
  /** The fields the rows carried a value of that the target took none of, and why. */
  readonly fieldsNotWritten: FieldsNotWritten;
  /** What the record types of the target allow of the objects' picklists, read once a run each. */
  readonly recordTypePicklists: RecordTypePicklistReads;
  /** The picklist values the run did not write as it read them, by object and field. */
  readonly picklistChanges: PicklistChangeTally;
  /** The rows the run wrote in another currency than it read them in, by object. */
  readonly currencyChanges: CurrencyReplacementTally;
  /**
   * The currency change each row the run wrote in another currency went
   * through, by its source id: what the rows whose currency is their
   * parent's take with them — an opportunity's products, its own.
   */
  readonly currencyChangesById: Map<string, CurrencyChange>;
  /**
   * The records the run created without a record type, by object of the
   * target with a type besides Master: see `ExecutionSummary.recordTypesGiven`.
   */
  readonly recordTypesGiven: Map<string, RecordTypeTally>;
  /**
   * The target's record types of the objects the run writes, as a describe
   * read again once the mute's lease assigned a permission set gives them
   * (`readAgainUnderTheLease`): what a record created without one gets now.
   * Empty when the lease assigned none, or there was no lease.
   */
  readonly recordTypesUnderTheLease: Map<string, RecordTypeAvailability[]>;
  /** The lease the gate took, given back once the last write is through: see `ForgeWriteGateAnswer`. */
  lease?: NonNullable<ForgeWriteGateAnswer['lease']>;
  /**
   * What became of each price whose currency changed — replaced by the
   * source's own price in the currency written, converted, or left in another
   * than its lines want — as the object's line says it (`pricesSwappedNote`).
   */
  readonly pricesSwappedSaid: PriceCurrencySaid[];
  /** The prices the run wrote, and its order lines sent without their list price: `orderLinePrices.ts`. */
  readonly pricesWritten: PricesOfTheRun;
  /** The prices a simulation would link to the target's: see `SimulatedPrices`. */
  readonly simulatedPrices: SimulatedPrices;
  /** The amounts the target holds its standard prices at, for the prices that use them. */
  readonly standardAmounts: StandardAmounts;
  /**
   * Of a target of one currency, the prices kept for each product and book
   * (`keptPrices`), by id: the currency each was read in, and the target's
   * when the run could read it. A price read in another goes in at its
   * amount as read: see `pricesKeptAsReadWords`.
   */
  readonly pricesKeptAsRead: Map<string, { from: string; to?: string | undefined }>;
  /**
   * The prices the run settled the currency of (`pricesInTheCurrencyWritten`):
   * a price left out, by its source id, and the one written in its place; a
   * price written in the currency its lines' records go in, converted; the
   * price written for a product in a book and a currency (`priceInCurrency`);
   * and the key of each price considered (`priceKeyOf`). What a line is
   * pointed at the price of its record's currency with.
   */
  readonly prices: {
    readonly standsFor: Map<string, string>;
    readonly convertedInto: Map<string, string>;
    readonly written: Map<string, string>;
    readonly keys: Map<string, string>;
  };
  /**
   * Whether the run reads every row before it writes one: the prices then
   * settle their currency as they are written, once the records their lines
   * belong to have gone in.
   */
  readsEverythingFirst: boolean;
  peopleCounts?: PeopleOfARun['peopleCounts'];
  /**
   * Of a clone from records, the objects the target does not have whose
   * turn came: whether the run holds records of them is the scope's to say
   * once every row is read (`reportNotInTargetOfTheScope`).
   */
  notInTargetPutOff?: ForgeGraphNode[];
  /**
   * Whether the target holds one currency, and which when it could be read
   * (`pricesKeyOf`): asked once, the first time the run keeps its prices.
   */
  oneCurrency?: Promise<PricebookEntryKey['oneCurrency']>;
  /**
   * The prices the gate counted that the write may read as it writes the
   * prices (`pricesTheGateCounts`), by `priceInCurrency` key: the write
   * reads none besides. Absent when the gate counted none, or there was no
   * gate.
   */
  pricesTheGateCounted?: ReadonlySet<string>;
  /**
   * Per object, the rows written without the fields the target refused them
   * on. See `ExecutionSummary.writtenWithoutFields`.
   */
  readonly writtenWithoutFields: Map<string, WrittenWithoutFields>;
  /** See `ExecutionSummary.lookupsLeftEmptyByFilter`. */
  readonly leftEmptyByFilter: FilterEmptiedLookups;
  /**
   * Whether the target has person accounts, read once a run from its describe
   * of the account: see `personAccountsInTarget`. Unset until asked.
   */
  personAccountsInTarget?: Promise<boolean | undefined>;
  /**
   * The user the run writes to the target as, asked once a run of
   * `ForgeExecutorDeps.runningUser`: see `writesAs`. Unset until asked.
   */
  writesAs?: Promise<string | undefined>;
  /** See `ForgeExecutor.ownRecords`. */
  own?: OwnRecords;
  /**
   * The target's person account record types, read once a run: see
   * `personRecordTypesInTarget`. Unset until asked.
   */
  personRecordTypes?: Promise<ReadonlySet<string> | undefined>;
  /**
   * The source contacts of person accounts the target holds with no contact
   * the platform wrote — no person account there — which go in as contacts
   * of their own. See `personContactsOnTheirOwn`.
   */
  readonly contactsOnTheirOwn: Set<string>;
  /**
   * The source ids linked to a record the platform wrote with one this run
   * created, and deletes with it. See `ExecutionSummary.withTheirRecordSourceIds`.
   * Of a run that keeps a journal, none: they are marks of the journal, as
   * its other ids are (`keepWithTheirRecord`).
   */
  readonly withTheirRecord: Set<string>;
  /** When the run began, by this machine's clock: what a clone of the whole org dates its records from (`readWrittenBetweenByObject`). */
  readonly startedAt: Date;
  /** See `ExecutionSummary.writtenByThePlatform`: per object, the rows. */
  readonly writtenByThePlatform: Map<string, number>;
  /**
   * Of the contacts `writtenByThePlatform` counts, those the platform wrote
   * with a person account of a sample whose plan did not draw the contact
   * (`contactWithItsAccount`), no line of Contact having said them yet: the
   * line that ends Contact says them (`outsideTheSampleSaid`).
   */
  personContactsOutsideTheSample: number;
  /**
   * The contact each opportunity this run wrote, or would, was sent with, in
   * the target's ids, by the opportunity's source id: the platform writes a
   * contact role of it with the opportunity. See `linkTheRolesThePlatformWrote`.
   */
  readonly contactSentWith: Map<string, string>;
  /**
   * The rows read and left out because the platform writes them itself, or
   * they cannot go in without one it does, by source id.
   */
  readonly leftToThePlatform: RowsLeftToThePlatform;
  /**
   * The emails on a case held back, as read, until the task node's turn is
   * over: each names its task, which has no id in the target before. See
   * `waitsForItsTask`.
   */
  readonly emailsAfterTheirTask: Record<string, unknown>[];
  /** Links the tasks of the run's emails to those Salesforce writes for them. */
  readonly emailTasks: EmailTasks;
  /**
   * How the email node's first write ended while some of its emails waited
   * for their task: said as a step, and again in the line the write of those
   * ends the node with. See `endOfTheEmails`.
   */
  emailsWrittenFirst?: ForgeProgressEvent;
  /**
   * How the email node's turn ended when every one of its emails waited for
   * its task: nothing written, said as a step. The write of those ends the
   * node; a run that stops first ends it on this line, as on a first
   * write's. See `endBeforeTheEmailsThatWaited`.
   */
  emailsAllWaiting?: ForgeProgressEvent;
  /** Whether the task node's turn to be written is over, whatever it wrote. */
  taskTurnOver: boolean;
  /**
   * Whether the emails go in two passes, a page at a time: a clone of the
   * whole org (`stream.everything`) read page by page. The emails on a case
   * are left out of the email node's turn, never held — a million of them
   * would be — and read again once the tasks they name are written. See
   * `streamEmailsAfterTheirTask`.
   */
  emailsInTwoPasses: boolean;
  /** Of those, the emails on a case the email node's turn left for the task's, in this part. */
  emailsLeftForTheirTask: number;
  /** Whether the email node had its turn, read page by page: the second pass follows it. */
  emailsFirstPassRan: boolean;
  /** The synced quotes a clone of the whole org left empty: see `withoutSyncedQuotes`. */
  syncedQuotesLeft: number;
  /** When the target dated the run's writes, once read back at its end. */
  writtenBetween?: ForgeWrittenBetween;
  /** The records someone changed while a call of the run waited to go again. */
  readonly theirs: ChangedAsItWrote;
  /** What the deps' `requestsSent` said as the run began; absent when they count none. */
  readonly requestsBefore: number | undefined;
  /**
   * Of a clone from records (`ExecuteOptions.roots`), its roots once chosen —
   * read before anything else, taken from a plan or from the journal it
   * resumes — with the bounds its read is held to. Absent from any other run.
   */
  readonly roots?: ChosenRoots;
  /**
   * Of the same clone, per object, the objects whose rows in scope its rows
   * were read under (`NodeQuery.readUnder`): the hub a parent read by id
   * makes of itself, said (`ForgeReadRecords.readUnder`).
   */
  readonly readUnder: Map<string, Set<string>>;
  /** Of the same clone, the requests its read sent once every row was read: `ExecutionSummary.reads`. */
  readRequests?: number;
  /**
   * The ids a simulation gave the rows it would have written, in place of the
   * target's: what lets their children be cleaned as a real run cleans them.
   * None of them leaves the run. `null` on a real run.
   */
  readonly simulated: SimulatedIds | null;
  /** What a simulation finds the target would refuse or change; `null` on a real run. */
  readonly gaps: SimulationGaps | null;
  /** The updates of the second pass as a simulation judges them; `null` on a real run. */
  readonly secondPass: SimulatedSecondPass | null;
  /** The rows each of the user's decisions changed. */
  readonly decisionsApplied: DecisionTally;
  /** Per object, the rows of calls whose answer never came back, by source id. */
  readonly mayHaveBeenWritten: Map<string, string[]>;
  /** See {@link ExecutionSummary.cutShort}. */
  readonly cutShort: Set<string>;
  /**
   * The record types of objects in the source, read once a run each from the
   * describe the run holds, for the name of one the target has no counterpart
   * of. See `recordTypeGaps`.
   */
  readonly sourceRecordTypes: Map<string, Promise<RecordTypeAvailability[]>>;
  /**
   * Each org's record types with their namespace, read once a run when a
   * describe's are first named: see `namedRecordTypes`.
   */
  readonly recordTypeRows: RecordTypeRowsOfARun;
  /**
   * Both orgs' currencies, read once a run when a row carries one the target
   * writes; unset until then, and nothing when either org holds one.
   */
  currencies?: Promise<RunCurrencies | undefined>;
  /** Of a sample of the whole org, its plan and what the run makes of it: see {@link RunSample}. */
  sample?: RunSample;
  successCount: number;
  updatedCount: number;
  linkedCount: number;
  /** Of `linkedCount`, the rows linked to a record the run created itself. */
  linkedToCreatedCount: number;
  wouldInsertCount: number;
  wouldUpsertCount?: number;
  failedCount: number;
  skippedCount: number;
  /** The parents copied from outside the run, by object: see `countOrphanParentCopied`. */
  readonly orphanParentsCopied: Map<string, number>;
}

/**
 * What a run of a sample of the whole org holds of its plan (`planTheSample`):
 * the plan and its report, the objects read by its ids — the others are
 * copied whole — and the ids of each, by their key, which say whether a
 * record is the plan's; and, as the run goes, what it did not write of it.
 */
interface RunSample {
  readonly plan: SamplePlan;
  readonly report: WholeOrgSample;
  /** The objects the plan holds the ids of: read by them alone. */
  readonly drawn: ReadonlySet<string>;
  /** Per drawn object, the keys of the ids the plan holds of it. */
  readonly ids: ReadonlyMap<string, ReadonlySet<string>>;
  /** The key prefix of each drawn object, as its ids in the plan begin, or its describe says. */
  readonly prefixes: ReadonlyMap<string, string>;
  /** What the gate counts of the plan beside its ids: see `SamplePlanCounts`. */
  readonly counts: SamplePlanCounts;
  /** Per object, the ids of the plan the source no longer answered for, by their key. */
  readonly gone: Map<string, Set<string>>;
  /** Per object read to its end, its rows, by the run and the ones it resumes: see `goneOfAnObjectCopiedWhole`. */
  readonly readToTheEnd: Map<string, number>;
  /** Per object, the rows held back for a record they cannot be written without that changed since the plan. */
  readonly changed: Map<string, number>;
  /** Per object and lookup, the rows written without it, at a record outside the plan. */
  readonly leftEmpty: Map<string, Map<string, number>>;
  /** Per object, how the run reads it, decided once: see `readOfThePlan`. */
  readonly reads: Map<string, RunRead>;
  /** The prices of the plan whose standard price is the plan's no more, by their key: held back. */
  readonly withoutStandard: Set<string>;
}

/**
 * The objects the rows of `objectApiName` cannot be written without, each
 * named alone by a lookup they may not leave empty.
 *
 * A lookup that can name several objects names none of them: its rows are
 * held back one by one (`rowsWithoutTheirParent`). Nor is the catalog one,
 * read after the rest of the graph by what the rows name.
 */
function requiredSingleParents(objectApiName: string, fieldInfos: readonly FieldInfo[]): string[] {
  const parents: string[] = [];
  for (const field of fieldInfos) {
    const targets = field.referenceTo ?? [];
    if (!field.isReference || targets.length !== 1) continue;
    if (!isRequiredLookup(objectApiName, field.name, field.nillable)) continue;
    const [parent] = targets;
    if (parent !== objectApiName && !CATALOG_OBJECTS.has(parent)) parents.push(parent);
  }
  return parents;
}

/**
 * The object among `turnsAhead` that the rows of `objectApiName` cannot be
 * written without, if any: see `requiredSingleParents`.
 */
function requiredParentAhead(
  objectApiName: string,
  fieldInfos: readonly FieldInfo[],
  turnsAhead: ReadonlySet<string>,
): string | undefined {
  return requiredSingleParents(objectApiName, fieldInfos).find((parent) => turnsAhead.has(parent));
}

/**
 * The objects not read yet that the rows of `objectApiName`, read now, are
 * read under: the graph has an edge from one, and a lookup of theirs names
 * it. Read before such a parent, the rows under its rows are not among them —
 * nor those held to the ids of it met so far, when the lookup may not be left
 * empty — so the node may be read again under its rows once it is read late
 * (`readUnderWhatWaited`).
 *
 * Not read yet is its turn still to come, waiting for another's
 * (`requiredParentAhead`), or put off, nothing having named it at its turn.
 * Holding the node until the parent is read is no way out: its rows are often
 * what names the parent. Made to wait so, the attribute of a product's
 * classification named no attribute definition before the definition's second
 * ask, which found nothing, and neither came with the clone.
 *
 * Not a parent of the catalog, whose rows bring what is under them only when
 * the run reached them from above, nor one mapped by name: their rows are
 * shared by every record that points at them.
 */
function parentsStillToReadOf(
  objectApiName: string,
  fieldInfos: readonly FieldInfo[],
  state: ExecutionState,
): string[] {
  const cache = state.scopeCache;
  if (!cache) return [];
  const readUnder = new Set(
    followedEdges(state.graph)
      .filter((e) => e.targetObject === objectApiName)
      .map((e) => e.sourceObject),
  );
  const parents = new Set<string>();
  for (const field of fieldInfos) {
    if (!field.isReference) continue;
    for (const parent of field.referenceTo ?? []) {
      if (
        parent !== objectApiName &&
        readUnder.has(parent) &&
        state.readObjects.has(parent) &&
        !CATALOG_OBJECTS.has(parent) &&
        !state.config.referenceDataObjects.has(parent) &&
        !cache.isRead(parent)
      ) {
        parents.add(parent);
      }
    }
  }
  return [...parents];
}

/**
 * How far below an object read late the rows its read brings are followed:
 * the nodes read before under it are read again under its rows, then the
 * nodes read under those under the rows that added, and so on, for as many
 * levels as this, and only while a level adds rows. A product's clone read
 * its quotes late, an opportunity synced to one of them came with it once
 * read again under them, and that opportunity's line a level further. Past
 * it, the rows are left as the order of the reads leaves them.
 */
const READ_AGAIN_DEPTH = 3;

/**
 * The most reads by id the catalog's second read gives one object: the ids
 * named of it since its read, then, as long as the rows read name more of
 * their own object, those — a category's parent, then that parent's parent.
 * Read once, a category tree deeper than one level lost its grandparents: the
 * parent went to the target without its own, and the second pass reported
 * the lookup. Bounded, so a tree deeper than this is read this far up, and
 * the lookup of the last category read is reported as before.
 */
const CATALOG_TREE_LEVELS = 10;

/**
 * How many levels up the records rows cannot be written without are read by
 * id when no node of the graph holds them (`readParentsOutsideTheGraph`): the
 * parents the rows of the graph need, then the parents those need, and so on.
 * A chain of master-detail lookups is three levels deep at most, and a lookup
 * marked required above it seldom adds more. Each record is asked once a run
 * whatever its level, and the cap on each object holds; a record past the last
 * level goes to the target without its parent, which refuses it, as before.
 */
const PARENT_LEVELS_OUTSIDE_THE_GRAPH = 5;

/** Rows of one object whose required parents are looked for: see `readParentsOutsideTheGraph`. */
interface RowsOfAnObject {
  readonly objectApiName: string;
  readonly fieldInfos: readonly FieldInfo[];
  readonly records: readonly Record<string, unknown>[];
}

/** What rows want of one object no read took: see `parentsWanted`. */
interface ParentsWanted {
  /** The ids of its records wanted. */
  readonly ids: Set<string>;
  /** The objects of the rows that want them. */
  readonly neededBy: Set<string>;
  /** Each row that wants one, with its object and the lookup that names it. */
  readonly rows: Array<{
    readonly objectApiName: string;
    readonly row: Record<string, unknown>;
    readonly field: string;
  }>;
}

/**
 * Of what rows want of an object, what the rows not held back since want: a
 * row held back for a record the target cannot take wants nothing more read.
 */
function stillWanted(state: ExecutionState, wanted: ParentsWanted): ParentsWanted {
  const rows = wanted.rows.filter(({ objectApiName, row }) => {
    const id = row['Id'];
    return typeof id !== 'string' || !state.heldForExclusions.get(objectApiName)?.has(id);
  });
  if (rows.length === wanted.rows.length) return wanted;
  const ids = new Set<string>();
  const neededBy = new Set<string>();
  for (const { objectApiName, row, field } of rows) {
    ids.add(String(row[field]));
    neededBy.add(objectApiName);
  }
  return { ids, neededBy, rows };
}

/**
 * What an object's line says of the rows read by id for the rows that cannot
 * be written without them — `, 2 read by id for the InvoiceLink__c records
 * that cannot be written without them` — or nothing.
 */
function readAsParentsNote(state: ExecutionState, objectApiName: string): string {
  const read = state.readAsParents.get(objectApiName);
  if (!read || read.count === 0) return '';
  return (
    `, ${read.count} read by id for the ${[...read.neededBy].sort().join(', ')} records ` +
    `that cannot be written without ${read.count === 1 ? 'it' : 'them'}`
  );
}

/**
 * The ids of `objectApiName` that rows read since its read have named and
 * that read did not take — every id named of it, when it was not read.
 */
function namedSinceItsRead(cache: RecordScopeCache, objectApiName: string): Set<string> {
  const named = cache.get(objectApiName) ?? new Set<string>();
  if (!cache.isRead(objectApiName)) return new Set(named);
  const taken = cache.scopeOf(objectApiName);
  return new Set([...named].filter((id) => !taken?.has(id)));
}

/** Keep the source id and the owner of each row a read took: see `ExecutionState.idsRead`. */
function noteIdsRead(state: ExecutionState, rows: readonly Record<string, unknown>[]): void {
  state.ownersRead.add(rows);
  for (const row of rows) {
    const id = row['Id'];
    if (typeof id === 'string' && id !== '') state.idsRead.add(id);
  }
}

/**
 * The rows a run of whole tables reads of a node: the table discovery
 * counted, and no more than the cap on each object, which its statement
 * carries as a `LIMIT` (see `buildNodeQuery`).
 */
function tableRowsToRead(node: ForgeGraphNode, maxRecordsPerObject: number | undefined): number {
  const cap =
    maxRecordsPerObject !== undefined && maxRecordsPerObject > 0
      ? Math.floor(maxRecordsPerObject)
      : 0;
  return cap > 0 ? Math.min(node.recordCount, cap) : node.recordCount;
}

/** The cap on each object, a whole number above zero, or undefined for none. */
function capOnEachObject(
  config: Pick<ForgeStageConfig, 'maxRecordsPerObject'>,
): number | undefined {
  const cap = config.maxRecordsPerObject;
  return cap !== undefined && cap > 0 && Math.floor(cap) > 0 ? Math.floor(cap) : undefined;
}

/**
 * What held a sample that cannot fit, as its refusal says it: what the
 * objects copied whole and the roots kept are past, and the way out the bound
 * itself gives, if any. Past the data storage the target has left, no setting
 * lets the sample take more: the refusal proposed to take more of the target
 * (--fit-within) whatever held it, and named the bound by its code.
 */
const SAMPLE_HELD_BY: Readonly<Record<WholeOrgSampleLimit, { past: string; more: string }>> = {
  storage: {
    past: 'past the data storage the target has left',
    more: ', or free data storage in the target',
  },
  within: {
    past: 'past the MB it may take (--fit-within)',
    more: ', or let it take more (--fit-within)',
  },
  maxTotal: {
    past: 'past the records it may write (--max-total)',
    more: ', or raise --max-total',
  },
  targetRequests: {
    past: 'past the API requests the target has left today',
    more: ', or run it once the target has more to spare',
  },
  bulkBatches: {
    past: 'past the Bulk API batches the target has left today',
    more: ', or run it once the target has more to spare',
  },
  sourceRequests: {
    past: 'past the API requests the source has left today',
    more: ', or run it once the source has more to spare',
  },
  // None of them holds a sample that cannot fit: said all the same, with nothing more.
  heavyRoots: { past: 'past what the sample may take', more: '' },
  whole: { past: 'past what the sample may take', more: '' },
  draw: { past: 'past what the sample may take', more: '' },
};

/**
 * Bytes as MB to a hundredth, up or down: what a sample needs is said up and
 * what it may take down, so a size past a bound never reads as within it, and
 * the few KB a Developer Edition's sample takes never as 0.
 */
function roundedMB(bytes: number, way: 'up' | 'down'): number {
  const hundredths = (bytes / BYTES_PER_MB) * 100;
  return (way === 'up' ? Math.ceil(hundredths) : Math.floor(hundredths)) / 100;
}

/**
 * A sample that cannot fit, refused with what the gate's stop says of it
 * (`ForgeRunGateStop.sample`): what held it, and in MB what it needs and may
 * take when MB held it. Read by name by the gate (`sampleGateErrorOf`), as
 * any refusal of a sample is.
 */
class SampleCannotFitError extends SampleRefusedError {
  constructor(
    message: string,
    heaviest: ConstructorParameters<typeof SampleRefusedError>[2],
    readonly sample: {
      limitedBy: WholeOrgSampleLimit;
      needMB?: number;
      budgetMB?: number;
      heaviest: string[];
    },
  ) {
    super('SAMPLE_CANNOT_FIT', message, heaviest);
  }
}

/**
 * A sample whose drawing read more records than it holds at once, refused
 * with what the gate's stop says of it (`ForgeRunGateStop.sample`): the
 * records read and the most it holds, which the page says. Read by name by
 * the gate (`sampleGateErrorOf`), as any refusal of a sample is.
 */
class SampleTooLargeError extends SampleRefusedError {
  constructor(
    message: string,
    readonly sample: { rows: number; most: number },
  ) {
    super('SAMPLE_TOO_LARGE', message);
  }
}

/** The summary's `cappedObjects`: the cap, and the objects a read stopped at it with rows left. */
function cappedObjectsOf(
  state: Pick<ExecutionState, 'config' | 'cappedObjects'>,
): Pick<ExecutionSummary, 'cappedObjects'> {
  const perObject = capOnEachObject(state.config);
  return perObject !== undefined && state.cappedObjects.size > 0
    ? { cappedObjects: { perObject, objects: [...state.cappedObjects] } }
    : {};
}

/**
 * What the skip of a node left out of the run says: excluded, and the error
 * discovery left it out for — its describe or its count failed — on one line.
 * Run between two sandboxes, fourteen objects were left out because the org
 * would not count them ("does not support query", NOACCESS), and each said
 * "(excluded)" only, as an object left out by choice or for an empty table
 * does.
 */
function excludedReason(node: ForgeGraphNode): string {
  if (node.errors.length === 0) return 'excluded';
  return `excluded: ${node.errors.join('; ').replace(/\s+/g, ' ').trim()}`;
}

/**
 * The objects a record of `objectApiName` cannot be written without: those
 * behind a required or master-detail edge of the graph, and those behind a
 * lookup its fields say it may not leave empty. Discovery marks the edges of
 * every lookup it walked, but not every object had its lookups walked: one at
 * the edge of the graph was described and no further, a starter template's
 * graph has no edges at all, and the run adds the selling model options itself.
 *
 * A lookup that can point at several objects names none of them: the object a
 * row needs is the one its own parent belongs to, and the rows are held back
 * one by one (`rowsWithoutTheirParent`). Its edges go too, once the fields say
 * nothing else joins the two objects. Discovery draws one per object such a
 * lookup can name, required when the lookup is, and master-detail when the
 * parent's side of it deletes its children with it: a feed item's parent can
 * be any of 216 objects, and is both.
 *
 * Nor does a lookup no write can set name one, whatever its edge's kind or its
 * `nillable`: the record never carries it, and the platform fills it. A person
 * account's lookup at its contact is one: the platform writes the contact with
 * the account, and a failure of the contact node takes nothing from it.
 */
function requiredParentsOf(
  objectApiName: string,
  graph: ForgeGraph,
  fieldInfos: readonly FieldInfo[],
): string[] {
  const lookups = fieldInfos.filter((f) => f.isReference);
  const naming = (parent: string): FieldInfo[] =>
    lookups.filter((f) => (f.referenceTo ?? []).includes(parent));
  const onlyAmongOthers = (parent: string): boolean => {
    const fields = naming(parent);
    return fields.length > 0 && fields.every((f) => (f.referenceTo ?? []).length > 1);
  };
  // A master-detail edge the fields contradict: every lookup of the child at
  // the parent may be left empty. The walk from a root typed a pair by the
  // parent's cascade alone, and graphs kept since carry it: an account's
  // contacts were skipped when the accounts failed.
  const emptiable = (parent: string): boolean => {
    const fields = naming(parent);
    return fields.length > 0 && fields.every((f) => f.nillable === true);
  };
  const parents = new Set(
    withWhatTheFieldsSayOfEdges(graph, new Map([[objectApiName, fieldInfos]]))
      .edges.filter(
        (e) =>
          e.targetObject === objectApiName &&
          (e.required === true || (e.type === 'master-detail' && !emptiable(e.sourceObject))) &&
          ordersTheWrite(e) &&
          !onlyAmongOthers(e.sourceObject),
      )
      .map((e) => e.sourceObject),
  );
  for (const field of lookups) {
    const targets = field.referenceTo ?? [];
    if (
      targets.length !== 1 ||
      !isSettableField(field) ||
      !isRequiredLookup(objectApiName, field.name, field.nillable)
    )
      continue;
    parents.add(targets[0]);
  }
  parents.delete(objectApiName);
  return [...parents];
}

/** Rows of `object` were never sent: a run that takes this one up reads it from before them. */
function noteCutShort(state: ExecutionState, object: string): void {
  state.cutShort.add(object);
  const cursor = state.cursors.get(object);
  if (cursor) cursor.cutShort = true;
}

/** Rows held back for one reason, and the lines that name the records they need. */
type HeldGroup = ParentNotWritten & { count: number; parents?: readonly string[] };

/**
 * Why the rows held back for want of their parent were not written: one
 * sample per lookup and parent object, the largest first.
 */
function parentNotWrittenSamples(
  held: ReadonlyMap<number, ParentNotWritten>,
  failedObjects: ReadonlySet<string>,
): ExecutionErrorSample[] {
  return samplesOfParentsNotWritten(groupsOfParentsNotWritten(held.values()), failedObjects);
}

/** Per lookup and parent object, how many of `held` were held back for want of their parent. */
function groupsOfParentsNotWritten(
  held: Iterable<ParentNotWritten>,
  into: Map<string, HeldGroup> = new Map(),
): Map<string, HeldGroup> {
  for (const { field, parentObject, notInTarget, reason, recordType, parentRefused } of held) {
    const key = `${field}|${parentObject}|${notInTarget === true ? 'outside' : ''}|${reason ?? ''}`;
    const group = into.get(key) ?? {
      field,
      parentObject,
      ...(notInTarget ? { notInTarget } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(recordType ? { recordType } : {}),
      count: 0,
    };
    group.count++;
    group.parents = withParentRefused(group.parents, parentRefused);
    into.set(key, group);
  }
  return into;
}

/** The samples of rows held back for want of their parent, grouped: the largest groups, three at most. */
function samplesOfParentsNotWritten(
  groups: ReadonlyMap<string, HeldGroup>,
  failedObjects: ReadonlySet<string>,
): ExecutionErrorSample[] {
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(({ field, parentObject, notInTarget, reason, recordType, count, parents = [] }) => ({
      recordSummary: recordType
        ? `RecordType=${recordType.developerName} (${count} record${count === 1 ? '' : 's'})`
        : `${field} → ${parentObject} (${count} record${count === 1 ? '' : 's'})`,
      messages: recordType
        ? [recordTypeBlockedMessage({ ...recordType, recordCount: count })]
        : [
            reason !== undefined
              ? `Not written: ${reason}`
              : notInTarget
                ? `Not written: ${field} may not be left empty, and the target holds no ` +
                  `${parentObject} record of the id it names, outside the run.`
                : `Not written: ${field} may not be left empty, and the ${parentObject} it points at ` +
                  (failedObjects.has(parentObject)
                    ? 'failed in this run.'
                    : 'was not written by this run.'),
            ...parents,
          ],
    }));
}

/**
 * The most rows the gate of a clone of the whole org reads by id to count out
 * what its write holds back one by one (`heldAtTheGate`).
 */
const HELD_AT_THE_GATE_MOST = 50_000;

/** What the gate of a clone of the whole org read of the rows its write holds back one by one. */
interface HeldAtTheGateReads {
  /** The requests those reads sent, a page per 2 000 ids of each. */
  requests: number;
  /** Per object, the lookups its rows may not leave empty, at an object written before it. */
  lookups: Map<string, number>;
}

/**
 * The reads by id a clone of the whole org makes as it writes, of whether the
 * source holds the record a lookup its rows may not leave empty names, when
 * the run did not write it (`rowsHeldInTheWholeOrg`): one per page of each
 * object and such lookup, a page naming more than 200 such records a read
 * more per 200, which no count can tell before the run.
 */
function idReadsAsItWrites(
  written: ReadonlyArray<{ node: ForgeGraphNode; read: number }>,
  lookups: ReadonlyMap<string, number> | undefined,
): number {
  if (!lookups || lookups.size === 0) return 0;
  return written.reduce(
    (sum, { node, read }) =>
      sum +
      (read > 0 ? (lookups.get(node.objectApiName) ?? 0) * Math.ceil(read / ROWS_PER_PAGE) : 0),
    0,
  );
}

/**
 * The lookups of `objectApiName` its rows may not leave empty, each at one
 * object a clone of the whole org writes and has had its turn — a record it
 * names is one the run wrote, or did not — and sent by the insert.
 */
function requiredLookupsInTheRun(
  state: ExecutionState,
  objectApiName: string,
  fieldInfos: readonly FieldInfo[],
  carried: (field: string) => boolean = () => true,
): Array<{ field: string; parent: string }> {
  return fieldInfos.flatMap((f) => {
    const targets = f.referenceTo ?? [];
    const [parent] = targets;
    return f.isReference &&
      targets.length === 1 &&
      parent !== objectApiName &&
      carried(f.name) &&
      state.writtenObjects.has(parent) &&
      !state.config.referenceDataObjects.has(parent) &&
      state.turnsEnded.has(parent) &&
      isRequiredLookup(objectApiName, f.name, f.nillable)
      ? [{ field: f.name, parent }]
      : [];
  });
}

/** Why a line says the rows of a record type closed to the user the run writes as were held back. */
const FOR_THEIR_RECORD_TYPE = 'held back for a record type closed to the user the run writes as';

/** Why a line says the rows of a record type the target has none of were held back. */
const FOR_A_TYPE_THE_TARGET_LACKS = 'held back for a record type the target has none of';

/**
 * The rows `rowsWithoutTheirParent` and its like hold back, as a line says
 * them: those of a record type closed to the user, and those of one the
 * target has none of, apart from those held back for want of their parent.
 */
function heldWithoutParentWhy(held: Iterable<ParentNotWritten>): HeldBackReason[] {
  let types = 0;
  let lacking = 0;
  let parents = 0;
  for (const entry of held) {
    if (entry.recordType?.unmapped) lacking++;
    else if (entry.recordType) types++;
    else parents++;
  }
  return [
    ...(types > 0 ? [{ count: types, why: FOR_THEIR_RECORD_TYPE }] : []),
    ...(lacking > 0 ? [{ count: lacking, why: FOR_A_TYPE_THE_TARGET_LACKS }] : []),
    ...(parents > 0 ? [{ count: parents, why: WITHOUT_THEIR_PARENT }] : []),
  ];
}

/**
 * What a gate counts out of an object held back whole for its record types:
 * under `heldBack` when one of them is closed to the user the run writes as,
 * under `recordTypeNotInTarget` when the target has none of each.
 */
function heldForTheirTypes(
  uses: readonly UnavailableRecordTypeUse[],
  rows: number,
): Pick<ForgeRowsLeftOut, 'heldBack' | 'recordTypeNotInTarget'> {
  if (rows <= 0) return {};
  return uses.every((use) => use.unmapped) ? { recordTypeNotInTarget: rows } : { heldBack: rows };
}

/** The gap a simulation says of a record type that holds rows back: unmapped, or unavailable. */
function recordTypeGapOfUse(
  use: UnavailableRecordTypeUse,
  target: TargetObjectInfo | null,
): ReturnType<typeof recordTypeGapOf> {
  return recordTypeGapOf(
    use.unmapped ? 'record_type_unmapped' : 'record_type_unavailable',
    use.objectApiName,
    use.developerName,
    use.recordCount,
    recordTypesToMapTo(target),
  );
}

/** Note the rows of `objectApiName` a clone of the whole org leaves aside, for its line and reports. */
function noteLeftAside(
  state: ExecutionState,
  objectApiName: string,
  aside: Iterable<ParentNotWritten>,
): void {
  const groups = state.leftAside.get(objectApiName) ?? new Map();
  groupsOfParentsNotWritten(aside, groups);
  state.leftAside.set(objectApiName, groups);
}

/**
 * What an object's line says of its rows a clone of the whole org left
 * aside: `, 34 left aside: Product2Id may not be left empty and names a
 * Product2 record the source does not hold`, per lookup — or nothing.
 */
function leftAsideNote(state: ExecutionState, objectApiName: string): string {
  return [...(state.leftAside.get(objectApiName)?.values() ?? [])]
    .map(({ count, reason }) => `, ${count} left aside: ${reason ?? ''}`)
    .join('');
}

/**
 * The rows a clone of the whole org left aside, one report per object, one
 * sample per lookup: not written, and not counted as failed, since no copy
 * writes a row whose parent the source does not hold.
 */
function leftAsideReports(state: ExecutionState): ExecutionObjectError[] {
  return [...state.leftAside].map(([objectApiName, groups]): ExecutionObjectError => ({
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [...groups.values()]
      .sort((a, b) => b.count - a.count)
      .map(({ field, parentObject, reason, count }) => ({
        recordSummary: `${field} → ${parentObject} (${count} record${count === 1 ? '' : 's'})`,
        messages: [`Left aside, not written: ${reason ?? ''}`],
      })),
  }));
}

/**
 * What an object's last word says of its rows left out because the platform
 * writes them itself — `, 1 tracked change left out: …` — or because they
 * cannot go in without one it does, or nothing.
 */
function leftToThePlatformNote(state: ExecutionState, objectApiName: string): string {
  return (
    state.leftToThePlatform
      .counts(objectApiName)
      .map(({ why, count }) => `, ${leftOutNote(count, why)}`)
      .join('') + leftAsideNote(state, objectApiName)
  );
}

/**
 * The rows left out because the platform writes them itself, or they cannot
 * go in without one it does, one report per object and one sample per kind.
 * Not written, and not counted as failed: no copy can write them, and the
 * target writes its own.
 */
function leftToThePlatformReports(state: ExecutionState): ExecutionObjectError[] {
  return [...platformReports(state), ...leftAsideReports(state)];
}

/** See {@link leftToThePlatformReports}: the rows the platform writes itself, and what hangs from them. */
function platformReports(state: ExecutionState): ExecutionObjectError[] {
  const samples = new Map<string, ExecutionErrorSample[]>();
  for (const { objectApiName, why, count } of state.leftToThePlatform.counts()) {
    samples.set(objectApiName, [
      ...(samples.get(objectApiName) ?? []),
      {
        recordSummary: leftToThePlatformSummary(count, why),
        messages: [leftToThePlatformReason(why)],
      },
    ]);
  }
  return [...samples].map(([objectApiName, kinds]): ExecutionObjectError => ({
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: kinds,
  }));
}

/**
 * What follows the name of an object rows are held back for: the user excluded
 * it, or it is an object outside the graph the target takes no record of.
 */
function heldForWhat(target: TargetRefusal | undefined): string {
  if (target === 'not-creatable') return ', which the target org takes no insert of';
  if (target === 'not-in-target') return ', which the target org does not have';
  return ', excluded from this run';
}

/**
 * The objects rows are held back for, each group of them followed by why —
 * `PricebookEntry, excluded from this run` — and the groups one after the
 * other: the user's exclusions, then the objects the target refuses, then
 * those it does not have.
 */
function heldForObjects(held: Iterable<Pick<HeldForExclusion, 'excluded' | 'target'>>): string {
  const groups = new Map<TargetRefusal | undefined, Set<string>>([
    [undefined, new Set()],
    ['not-creatable', new Set()],
    ['not-in-target', new Set()],
  ]);
  for (const { excluded, target } of held) groups.get(target)?.add(excluded);
  return [...groups]
    .filter(([, objects]) => objects.size > 0)
    .map(([target, objects]) => `${[...objects].sort().join(', ')}${heldForWhat(target)}`)
    .join('; ');
}

/**
 * Why a row held back for an object the user excluded is not written — or for
 * an object outside the graph the target takes no record of.
 */
function heldForExclusionReason({
  field,
  excluded,
  through,
  namedBy,
  target,
}: HeldForExclusion): string {
  if (namedBy !== undefined) {
    return (
      `Not written: the only records that name it are ${namedBy} records held back for ` +
      `${excluded}${heldForWhat(target)}.`
    );
  }
  if (through !== undefined) {
    return (
      `Not written: ${field} may not be left empty, and the ${through} it names is held back ` +
      `for ${excluded}${heldForWhat(target)}.`
    );
  }
  if (target === 'not-creatable') {
    return `Not written: ${field} may not be left empty, and the target org takes no insert of ${excluded}.`;
  }
  if (target === 'not-in-target') {
    return `Not written: ${field} may not be left empty, and the target org does not have ${excluded}.`;
  }
  return excluded === SELLING_MODEL_OPTION_OBJECT
    ? `Not written: a price sold under a selling model needs its product's option for that ` +
        `model, and ${excluded} is excluded from this run.`
    : `Not written: ${field} may not be left empty, and ${excluded} is excluded from this run.`;
}

/** Rows an object holds back before its write, for one reason: how many, and why. */
interface HeldBackReason {
  readonly count: number;
  readonly why: string;
}

/** Why a line says the rows `rowsWithoutTheirParent` holds back were held back. */
const WITHOUT_THEIR_PARENT = 'held back for want of their parent';

/**
 * How the line of an object that failed by its rate, and went in in part,
 * ends: what hangs from it is judged by the parent each row names
 * (`skipForFailedParent`). It said the objects that cannot be written without
 * it would be skipped: run for real, 34 orphan prices refused out of 44 took
 * down the order lines whose two prices had gone in.
 */
const PART_FAILED =
  ' — the records that cannot be written without one of those not written are held back';

/**
 * Rows held back for an object the user excluded, one group per reason, each
 * with how many it holds and why: those that cannot be written without a
 * record of it — needing one, or naming a row held back for it — `held back
 * for want of PricebookEntry, excluded from this run`; and the rows of the
 * catalog only rows held back for it name, `held back, named only by records
 * held back for ProductSellingModelOption, excluded from this run`.
 *
 * Said all alike, a clone of an opportunity whose selling model options were
 * excluded said thirty-one of its products were not written without them,
 * where a product needs none: the only records that named those were lines
 * held back for want of their price's option, as its errors said.
 *
 * The rows held back for an object outside the graph the target takes no
 * record of are said apart, with why: `held back for want of Invoice__c,
 * which the target org takes no insert of`.
 */
function heldForExclusionsWhy(held: Iterable<HeldForExclusion>): HeldBackReason[] {
  /** By kind and cause, the objects held back for, one entry per row. */
  const groups = new Map<
    string,
    { namedOnly: boolean; target: TargetRefusal | undefined; objects: string[] }
  >();
  for (const { excluded, namedBy, target } of held) {
    const namedOnly = namedBy !== undefined;
    const key = `${namedOnly ? 'named' : 'needing'}|${target ?? ''}`;
    const group = groups.get(key) ?? { namedOnly, target, objects: [] };
    group.objects.push(excluded);
    groups.set(key, group);
  }
  // The rows needing a record first, then those only such rows name; within
  // each, the user's exclusions before what the target refuses.
  const rank = ({ namedOnly, target }: { namedOnly: boolean; target?: TargetRefusal }): number =>
    (namedOnly ? 3 : 0) + (target === undefined ? 0 : target === 'not-creatable' ? 1 : 2);
  return [...groups.values()]
    .sort((a, b) => rank(a) - rank(b))
    .map(({ namedOnly, target, objects }) => {
      const list = `${[...new Set(objects)].sort().join(', ')}${heldForWhat(target)}`;
      return {
        count: objects.length,
        why: namedOnly
          ? `held back, named only by records held back for ${list}`
          : `held back for want of ${list}`,
      };
    });
}

/** The rows of an object held back for an object the user excluded, by reason. */
function heldForExclusionsOf(state: ExecutionState, objectApiName: string): HeldBackReason[] {
  return heldForExclusionsWhy(state.heldForExclusions.get(objectApiName)?.values() ?? []);
}

/** How many rows the reasons hold back between them. */
function heldBackCount(reasons: readonly HeldBackReason[]): number {
  return reasons.reduce((sum, reason) => sum + reason.count, 0);
}

/**
 * What a line says of rows held back before the write, right after the
 * failures it counts them with — `, 2 of them held back for want of their
 * parent`, and so for each reason — or nothing.
 */
function ofThemHeldBack(reasons: readonly HeldBackReason[]): string {
  return reasons.map(({ count, why }) => `, ${count} of them ${why}`).join('');
}

/**
 * What a line that counts no failure of the rows says of those held back for
 * an object the user excluded: `, 2 failed, held back for want of
 * PricebookEntry, excluded from this run`, each reason apart with how many it
 * holds back when there are several — or nothing. The run counts them as
 * failed, and said as not written beside the counts, they read as rows that
 * had not.
 *
 * @param more - Said of the rows a read again held back: `, 2 more failed`.
 */
function failedHeldBack(reasons: readonly HeldBackReason[], more = false): string {
  const count = heldBackCount(reasons);
  if (count === 0) return '';
  const failed = `, ${count} ${more ? 'more ' : ''}failed`;
  // One reason says itself; several say how many rows each holds back.
  return reasons.length === 1 ? `${failed}, ${reasons[0].why}` : failed + ofThemHeldBack(reasons);
}

/**
 * What an object's line says of its other rows when it does not count those
 * held back for an object the user excluded with its failures: the rows left
 * to the platform (`leftToThePlatformNote`), then those held back, as failures
 * of their own (`failedHeldBack`) — or nothing. A dry run's line counts no
 * failure, and the first write's line of an email object whose other emails
 * the run never sent was said before them; the line of a write that ends the
 * object counts them with its failures instead.
 */
function notesOf(state: ExecutionState, objectApiName: string): string {
  return (
    leftToThePlatformNote(state, objectApiName) +
    failedHeldBack(heldForExclusionsOf(state, objectApiName))
  );
}

/**
 * The rows held back for an object the user excluded, one report per object
 * and one sample per lookup and object, the largest first. Counted as failed,
 * as the rows held back for want of their parent are: the run read them to
 * clone them.
 */
function heldForExclusionsReports(state: ExecutionState): ExecutionObjectError[] {
  return [...state.heldForExclusions].map(([objectApiName, held]): ExecutionObjectError => {
    const groups = new Map<string, HeldForExclusion & { count: number }>();
    for (const why of held.values()) {
      const key =
        `${why.field}|${why.through ?? ''}|${why.namedBy ?? ''}|${why.excluded}|` +
        (why.target ?? '');
      const group = groups.get(key) ?? { ...why, count: 0 };
      group.count++;
      groups.set(key, group);
    }
    return {
      objectApiName,
      stage: 'scope',
      failedCount: held.size,
      attemptedCount: 0,
      samples: [...groups.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 3)
        .map((group) => {
          const count = `${group.count} record${group.count === 1 ? '' : 's'}`;
          return {
            recordSummary:
              group.namedBy !== undefined
                ? `named by ${group.namedBy}.${group.field} (${count})`
                : `${group.field} → ${group.through ?? group.excluded} (${count})`,
            messages: [heldForExclusionReason(group)],
          };
        }),
    };
  });
}

/**
 * The row held back for an object the user excluded that a source id names,
 * with its object: what a row naming it through a lookup it may not leave
 * empty cannot be written without.
 */
function heldRowOf(
  state: ExecutionState,
  id: string,
): { objectApiName: string; why: HeldForExclusion } | undefined {
  for (const [objectApiName, held] of state.heldForExclusions) {
    const why = held.get(id);
    if (why) return { objectApiName, why };
  }
  return undefined;
}

/**
 * Why a row cannot be written when one of `required` — the lookups it may
 * not leave empty — names a row held back for an object the user excluded:
 * that row's exclusion, through it. Nothing when none does, or when the
 * target holds the row named already: the run it retries wrote it.
 */
function heldRowNamedBy(
  state: ExecutionState,
  row: Record<string, unknown>,
  required: readonly FieldInfo[],
): HeldForExclusion | undefined {
  for (const field of required) {
    const value = row[field.name];
    if (typeof value !== 'string' || value === '' || state.remapper.get(value)) continue;
    const heldRow = heldRowOf(state, value);
    if (heldRow) {
      const { excluded, target } = heldRow.why;
      return {
        field: field.name,
        excluded,
        through: heldRow.objectApiName,
        ...(target ? { target } : {}),
      };
    }
  }
  return undefined;
}

/** Whether `update` is the quote an opportunity syncs with, in a clone of the whole org: see `withoutSyncedQuotes`. */
function leavesTheSyncedQuote(
  { config }: Pick<ExecutionState, 'config'>,
  { objectApiName, fieldName }: PendingFkUpdate,
): boolean {
  return (
    config.stream?.everything === true &&
    objectApiName === OPPORTUNITY_OBJECT &&
    fieldName === SYNCED_QUOTE_FIELD
  );
}

/**
 * How the line of an object held back whole begins: nothing of it written,
 * and how many of its rows failed, as the run's totals and its audit entry
 * count them — `Held back Quote, nothing written, 26 failed`. It said why,
 * and not how many: run for real, the line of a quote object held back for
 * its record types began "4 Quote records use record type …" while 26 quotes
 * were held back, each record type counting its own.
 *
 * @param failed - The rows the line holds back.
 * @param alsoHeld - The rows held back besides as they were read, for an
 *   object the user excluded, when the line ends the object: counted with
 *   the others, and said how many each reason held back, as the line of a
 *   write says them.
 */
function heldBackWhole(
  objectApiName: string,
  failed: number,
  alsoHeld: readonly HeldBackReason[] = [],
): string {
  const count = failed + heldBackCount(alsoHeld);
  return `Held back ${objectApiName}, nothing written, ${count} failed${ofThemHeldBack(alsoHeld)}`;
}

/** What a line says of the person accounts' contacts sent as contacts of their own, or nothing. */
function ownSentNote(count: number): string {
  return count > 0
    ? `, ${count} ${count === 1 ? "person account's contact" : "person accounts' contacts"} ` +
        'sent on their own: the target wrote none with their account'
    : '';
}

/**
 * Of the line that ends `objectApiName`, the contacts the platform wrote with
 * a person account of the sample whose contact its plan did not draw, that no
 * line said yet: Contact's line says them, once.
 */
function outsideTheSampleSaid(state: ExecutionState, objectApiName: string): number {
  if (objectApiName !== CONTACT) return 0;
  const outside = state.personContactsOutsideTheSample;
  state.personContactsOutsideTheSample = 0;
  return outside;
}

/**
 * Count, among the rows linked, `rows` of `objectApiName` the platform wrote
 * itself with a record the run created: see `ExecutionSummary.writtenByThePlatform`.
 */
function countWrittenByThePlatform(
  state: Pick<ExecutionState, 'writtenByThePlatform' | 'store'>,
  objectApiName: string,
  rows: number,
): void {
  if (rows <= 0) return;
  state.writtenByThePlatform.set(
    objectApiName,
    (state.writtenByThePlatform.get(objectApiName) ?? 0) + rows,
  );
  // And in the journal, which the history entry of a part a closed window
  // stopped is read from: it counted them with the records the target held.
  state.store?.writtenByThePlatform(objectApiName, rows);
}

/**
 * What a node's line says of the rows a run linked to because a run before it
 * wrote them: the run it retries, or the part of it a stop cut short. A run
 * taken up where it stopped said they came from "the run retried", which it
 * never was.
 */
function writtenBeforeNote(config: ForgeStageConfig, count: number): string {
  return config.writtenBefore.from === 'resume'
    ? `${count} already in the target, written before the run stopped`
    : `${count} already in the target from the run retried`;
}

/**
 * What a line says of the rows linked to a record rather than written: those
 * linked to a record the target held before the run, and apart from them
 * those linked to a record the run created itself, which the target refused
 * as copies of it, and those the platform wrote itself with a record the run
 * created. Run on a whole org whose source repeats a value the target keeps
 * unique, a line said "13 linked to records already in the target" of ten
 * accounts linked to the account the run had just written for the first of
 * their pair, and three the target did hold. The direct relation of a
 * contact the run inserted, and the relation of the who of its event, were
 * said so too.
 *
 * A simulation creates nothing and the target refuses it nothing: what it
 * links to a row it counted inserted is said in the conditional.
 *
 * @param linked - The rows linked, of every kind.
 * @param toCreated - Of them, those linked to a record of the run's own.
 * @param byThePlatform - Of them, those the platform wrote with a record of
 *   the run's (`BatchWriteResult.writtenByThePlatformCount`), and their object.
 */
function linkedNote(
  config: Pick<ForgeStageConfig, 'dryRun'>,
  linked: number,
  toCreated: number,
  byThePlatform?: { objectApiName: string; rows: number },
): string {
  const own = Math.min(linked, Math.max(0, toCreated));
  const platform = Math.min(linked - own, Math.max(0, byThePlatform?.rows ?? 0));
  const held = linked - own - platform;
  const ofTheRun = config.dryRun
    ? 'the run would create (the target would refuse them as copies of those)'
    : 'the run created (the target refused them as copies of those)';
  return (
    (held > 0 ? `, ${held} linked to records already in the target` : '') +
    (own > 0 ? `, ${own} linked to records ${ofTheRun}` : '') +
    (byThePlatform && platform > 0
      ? `, ${platform} ${writtenIn(config)} by the platform with ${writtenWithWords(byThePlatform.objectApiName)}`
      : '')
  );
}

/**
 * Samples an object read page by page keeps of the rows the target refused,
 * across its pages: the three a node written whole keeps.
 */
const PAGED_SAMPLES_KEPT = 3;

/**
 * What the line that ends an object read page by page counts, as the line of
 * a write counts a node read whole: written, updated, linked, the rows the run
 * retried wrote, then the failures with the rows held back among them.
 *
 * @param objectApiName - The object, whose words say what the platform wrote
 *   its linked rows with (`writtenWithWords`).
 * @param outsideTheSample - Of Contact's line, the contacts the platform
 *   wrote with a person account of the sample whose contact the plan did not
 *   draw (`outsideTheSampleSaid`).
 */
function pagedCounts(
  config: ForgeStageConfig,
  objectApiName: string,
  carry: PageCarry,
  held: readonly HeldBackReason[],
  outsideTheSample = 0,
): string {
  const updated = updatedNote(carry.updated);
  const linked = linkedNote(config, carry.linked, carry.linkedToCreated, {
    objectApiName,
    rows: carry.linkedByThePlatform,
  });
  const written = writtenIn(config);
  const withTheirAccount = withTheirAccountNote(written, carry.withTheirAccount, outsideTheSample);
  const withTheirEmail = tasksWithTheirEmailNote(
    written,
    carry.withTheirEmail,
    carry.emailTasksGiven,
  );
  const withTheirOpportunity =
    teamLinkedNote(written, carry.teamOwners, carry.teamOthers) +
    rolesWithTheirOpportunityNote(written, carry.rolesOfTheirOpportunity, carry.rolesGiven);
  const already =
    carry.writtenBefore > 0 ? `, ${writtenBeforeNote(config, carry.writtenBefore)}` : '';
  const unidentified =
    carry.unidentified > 0
      ? ` (${carry.unidentified} already in the target without Salesforce naming the record — their children lose the link)`
      : '';
  return (
    `${config.dryRun ? wouldBeWrittenRows(carry.succeeded, carry.upserted) : `${carry.succeeded} succeeded`}${updated}${linked}${withTheirEmail}${withTheirAccount}${withTheirOpportunity}${already}, ` +
    `${carry.failed + heldBackCount(held)} failed${unidentified}${ofThemNeverSent(carry.neverSent)}${ofThemHeldBack(held)}`
  );
}

/**
 * Note, of the opportunities about to be written, the contact each goes in
 * with, as sent, by the opportunity's source id: the platform writes a role
 * of that contact as it takes the opportunity (`rolesThePlatformWrites`). One
 * sent without it — the field left out, its contact not in the target, or a
 * row the target took it from — gets none.
 */
function noteContactsSentWith(
  state: Pick<ExecutionState, 'contactSentWith'>,
  cleaned: readonly CleanedRecord[],
  payloads: readonly Record<string, unknown>[],
): void {
  cleaned.forEach(({ source }, index) => {
    const id = source['Id'];
    const contact = payloads[index]?.[CONTACT_FIELD];
    if (typeof id !== 'string') return;
    if (typeof contact === 'string' && contact !== '') state.contactSentWith.set(id, contact);
    else state.contactSentWith.delete(id);
  });
}

/**
 * Of the rows of an opportunity's team linked to the target's records, per
 * field in the order first met: how many went without the source's value of
 * it, the target's record keeping its own (`notKept`), and how many a
 * simulation could not tell of, which reads no record the platform writes
 * (`unread`). See `opportunityTeamOf`.
 */
interface TeamValuesLeft {
  readonly notKept: Map<string, number>;
  readonly unread: Map<string, number>;
}

/** Add what `from` counts to `into`, field by field. */
function addTeamValues(into: TeamValuesLeft, from: TeamValuesLeft): void {
  for (const key of ['notKept', 'unread'] as const) {
    for (const [field, count] of from[key]) {
      into[key].set(field, (into[key].get(field) ?? 0) + count);
    }
  }
}

/**
 * What the line of an object of an opportunity's team says of the values its
 * linked rows went without, once for the object, a field at a time; empty
 * when none.
 */
function teamValuesNote(values: TeamValuesLeft): string {
  return [
    ...[...values.notKept].map(
      ([field, count]) =>
        `${count} linked without the source's ${field}: the target's record keeps its own`,
    ),
    ...[...values.unread].map(
      ([field, count]) =>
        `${count} linked whose ${field} was not read: the platform writes the record with the ` +
        'opportunity, which a dry run does not write',
    ),
  ].join(', ');
}

/**
 * What an object says when every row of it the run read, or would have, is
 * held back for an object the user excluded — needing it, or named only by
 * rows that do.
 *
 * @param held - Every row of the object held back so: the line ends the
 *   object, and says all of them.
 * @param skipped - Whether the objects that cannot be written without it
 *   are skipped for it.
 */
function nothingWrittenMessage(
  objectApiName: string,
  held: ReadonlyMap<string, HeldForExclusion>,
  skipped = true,
): string {
  const needing = [...held.values()].filter((h) => h.namedBy === undefined);
  const namedOnly = [...held.values()].filter((h) => h.namedBy !== undefined);
  // The user's exclusions say why once, at the end; an object outside the
  // graph the target refuses says it beside its name.
  const excludedOnly = [...held.values()].every((h) => h.target === undefined);
  const objects = (of: readonly HeldForExclusion[]): string =>
    excludedOnly ? [...new Set(of.map((h) => h.excluded))].sort().join(', ') : heldForObjects(of);
  // Each reason for its own records. Said as the first, a row of the catalog
  // that only rows held back name was said to need what those rows needed.
  const why =
    namedOnly.length === 0
      ? `every record needs ${objects(needing)}`
      : needing.length === 0
        ? `the only records that name its records are held back for ${objects(namedOnly)}`
        : `${needing.length} of its records need ${objects(needing)}, and the only records ` +
          `that name the rest are held back for ${objects(namedOnly)}`;
  return (
    `${heldBackWhole(objectApiName, held.size)}: ${why}${excludedOnly ? ', excluded from this run' : ''}.` +
    (skipped ? ' Objects that cannot be written without it will be skipped.' : '')
  );
}

/**
 * Every id the rows the clone keeps name, and those the rows of the catalog
 * they name name in turn: the ids a row of the catalog is needed for.
 *
 * The rows of the clone are the rows read and not held back — those of a
 * catalog node read at its turn and not read again yet among them — and the
 * rows of the catalog reached from above, the root's included. Another row of
 * the catalog names what it names only once a row of the clone names it: an
 * option joins a product and a selling model, and names both whether a row of
 * the clone needs them or not.
 */
function idsTheClonesRowsName(state: ExecutionState): Set<string> {
  interface RowInHand {
    readonly row: Record<string, unknown>;
    readonly lookups: readonly FieldInfo[];
  }
  const rowsOf = new Map<string, { records: Record<string, unknown>[]; fieldInfos: FieldInfo[] }>(
    state.readAtItsTurn,
  );
  for (const [objectApiName, read] of state.preread) rowsOf.set(objectApiName, read);
  const catalogRows = new Map<string, RowInHand>();
  const toFollow: RowInHand[] = [];
  for (const [objectApiName, { records, fieldInfos }] of rowsOf) {
    const lookups = fieldInfos.filter((f) => f.isReference);
    const catalog = CATALOG_OBJECTS.has(objectApiName);
    const reached = state.scopeCache?.reachedOf(objectApiName);
    for (const row of records) {
      const id = row['Id'];
      const inHand = { row, lookups };
      if (
        catalog &&
        typeof id === 'string' &&
        id !== state.config.rootRecordId &&
        state.roots?.ids.has(id) !== true &&
        reached?.has(id) !== true
      ) {
        catalogRows.set(id, inHand);
      } else {
        toFollow.push(inHand);
      }
    }
  }
  const named = new Set<string>();
  for (let next = toFollow.pop(); next; next = toFollow.pop()) {
    for (const field of next.lookups) {
      const value = next.row[field.name];
      if (typeof value !== 'string' || value === '' || named.has(value)) continue;
      named.add(value);
      const catalogRow = catalogRows.get(value);
      if (catalogRow) toFollow.push(catalogRow);
    }
  }
  return named;
}

/**
 * Why a row of the catalog is not written because only rows held back for an
 * object the user excluded name it; nothing when a row of the clone needs it
 * (`needed`, see `idsTheClonesRowsName`), when the run reached it from above
 * or it is the root, when it is the standard price book, matched and never
 * written, or when the run it retries wrote it.
 */
function namedOnlyByRowsHeldBack(
  state: ExecutionState,
  objectApiName: string,
  id: string,
  needed: ReadonlySet<string>,
): HeldForExclusion | undefined {
  const why = state.namedByRowsHeldBack.get(id);
  if (!why || needed.has(id) || id === state.config.rootRecordId) return undefined;
  if (state.roots?.ids.has(id) === true) return undefined;
  if (id === state.standardPricebookId || state.config.writtenBefore.has(id)) return undefined;
  if (state.scopeCache?.reachedOf(objectApiName)?.has(id) === true) return undefined;
  return why;
}

/**
 * The object whose records past Draft take their status only with rows of
 * `objectApiName` under them, and the lookup of those rows that names them.
 */
function statusParentOf(objectApiName: string): ChildOfAStatus | undefined {
  for (const [parent, child] of Object.entries(STATUS_NEEDS_CHILDREN)) {
    if (child.object === objectApiName) return { parent, lookup: child.lookup };
  }
  return undefined;
}

/** The lookups of an object's rows they may not leave empty, by the fields read of it. */
function requiredLookupsOf(objectApiName: string, fieldInfos: readonly FieldInfo[]): string[] {
  return fieldInfos
    .filter((f) => f.isReference && isRequiredLookup(objectApiName, f.name, f.nillable))
    .map((f) => f.name);
}

/**
 * Whether a run reads every node before it writes one: a record-scoped run,
 * whose scope is only known outwards from the root, a run that copies files,
 * whose size is checked before anything is written, and a run whose caller
 * is to see every row before the first is written (`beforeWrite`).
 */
function readsBeforeWriting(config: ForgeStageConfig): boolean {
  return config.isScoped === true || config.files !== undefined || config.beforeWrite !== undefined;
}

/**
 * What an object's line says of the rows a write sends without a lookup the
 * target holds no record of — the owner a user of the source names — per
 * field: the platform fills it, the owner with the user the run writes as.
 * Nothing when no row went without one.
 */
function lookupsNotCarriedNote(rows: ReadonlyMap<string, number>): string {
  if (rows.size === 0) return '';
  const fields = [...rows].map(([field, count]) => `${field} on ${count}`).join(', ');
  return `, written without a lookup naming a record the target does not hold, which the platform fills (the owner with the user the run writes as): ${fields}`;
}

/** Count into `rows`, per lookup, the cleaned rows that go without it: see `lookupsNotCarriedNote`. */
function countLookupsNotCarried(
  rows: Map<string, number>,
  cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsNotCarried'>>,
): Map<string, number> {
  for (const { lookupsNotCarried = [] } of cleaned) {
    for (const field of lookupsNotCarried) rows.set(field, (rows.get(field) ?? 0) + 1);
  }
  return rows;
}

/** A lookup at an object outside the run that rows went without: the object, and how many rows. */
interface LookupOutsideTheRun {
  readonly parent: string;
  rows: number;
}

/**
 * What an object's line says of the rows a write sends without a lookup at an
 * object outside the run, the target holding no record of the id it names,
 * per field. Nothing when no row went without one.
 */
function lookupsOutsideTheRunNote(rows: ReadonlyMap<string, number>): string {
  if (rows.size === 0) return '';
  const fields = [...rows].map(([field, count]) => `${field} on ${count}`).join(', ');
  return `, written without ${fields}: the target holds no record of these ids, outside the run`;
}

/** Count into `rows`, per lookup, the cleaned rows that go without it: see `lookupsOutsideTheRunNote`. */
function countLookupsOutsideTheRun(
  rows: Map<string, number>,
  cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsOutsideTheRun'>>,
): Map<string, number> {
  for (const { lookupsOutsideTheRun = [] } of cleaned) {
    for (const field of lookupsOutsideTheRun) rows.set(field, (rows.get(field) ?? 0) + 1);
  }
  return rows;
}

/**
 * The rows written without a lookup at an object outside the run, said once
 * per object among the run's reports, as a record-scoped run says a lookup it
 * leaves empty for a record outside the clone: counted neither failed nor
 * attempted, the row being written. Said on the object's line alone, a run of
 * whole tables left it out of its result, its history and its audit entry.
 */
function lookupsOutsideTheRunReports(state: ExecutionState): ExecutionObjectError[] {
  return [...state.lookupsOutsideTheRun].map(([objectApiName, lookups]): ExecutionObjectError => ({
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [...lookups]
      .sort(([, a], [, b]) => b.rows - a.rows)
      .map(([field, { parent, rows }]) => ({
        recordSummary: `${field} → ${parent} (${rows} record${rows === 1 ? '' : 's'})`,
        messages: [
          `Written without ${field}: the target holds no record of these ids, outside the run.`,
        ],
      })),
  }));
}

/**
 * What an object's line says of the rows a clone of the whole org sends
 * without a lookup at a record it holds back or leaves aside — `, written
 * without WhatId on 162: the record it names is held back by the run` —, or
 * nothing when no row went so.
 */
function lookupsHeldBackNote(rows: ReadonlyMap<string, number>): string {
  if (rows.size === 0) return '';
  const fields = [...rows].map(([field, count]) => `${field} on ${count}`).join(', ');
  return `, written without ${fields}: the record it names is held back by the run`;
}

/** Count into `rows`, per lookup, the cleaned rows that go without it: see `lookupsHeldBackNote`. */
function countLookupsHeldBack(
  rows: Map<string, number>,
  cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsHeldBack'>>,
): Map<string, number> {
  for (const { lookupsHeldBack = [] } of cleaned) {
    for (const field of lookupsHeldBack) rows.set(field, (rows.get(field) ?? 0) + 1);
  }
  return rows;
}

/**
 * The rows a clone of the whole org wrote without a lookup at a record it
 * held back or left aside, said once per object among the run's reports:
 * counted neither failed nor attempted, the row being written, and the same
 * the gate counted (`ForgeWriteBoundary` objects' `leftEmpty`).
 */
function lookupsHeldBackReports(state: ExecutionState): ExecutionObjectError[] {
  return [...state.lookupsHeldBack].map(([objectApiName, lookups]): ExecutionObjectError => ({
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [...lookups]
      .sort(([, a], [, b]) => b.rows - a.rows)
      .map(([field, { parent, rows }]) => ({
        recordSummary: `${field} → ${parent} (${rows} record${rows === 1 ? '' : 's'})`,
        messages: [
          `Written without ${field}: the record it names is one the run holds back or leaves ` +
            'aside, never written.',
        ],
      })),
  }));
}

/**
 * The rows of an object written with the user the run writes as for owner,
 * the target holding the owner they named inactive, and those owners as the
 * rows named them: see `inactiveOwnersReports`.
 */
interface OwnersInactive {
  rows: number;
  readonly owners: Set<string>;
}

/** The most owners the note of an object names: the others are counted. */
const OWNERS_INACTIVE_NAMED = 10;

/**
 * What an object's line says of the rows a write sends without their owner,
 * the target holding that user inactive and the user the run writes as not
 * allowed to give a record an inactive owner: the platform gives them that
 * user. Nothing when no row went so. The line that says the lookups the
 * target holds no record of (`lookupsNotCarriedNote`) says nothing of these:
 * the target holds their owner.
 */
function ownersInactiveNote(rows: number): string {
  if (rows === 0) return '';
  return `, written with the user the run writes as for owner on ${rows}: the target holds their owner inactive`;
}

/** The cleaned rows that go without their owner, the target holding it inactive: see `ownersInactiveNote`. */
function countOwnersInactive(cleaned: ReadonlyArray<Pick<CleanedRecord, 'ownerInactive'>>): number {
  return cleaned.filter(({ ownerInactive }) => ownerInactive !== undefined).length;
}

/**
 * Count, for the run's reports, the cleaned rows of `objectApiName` that go
 * without their owner, the target holding it inactive, and those owners: see
 * `inactiveOwnersReports`.
 */
function noteOwnersInactive(
  state: ExecutionState,
  objectApiName: string,
  cleaned: ReadonlyArray<Pick<CleanedRecord, 'ownerInactive'>>,
): void {
  let entry = state.ownersInactive.get(objectApiName);
  for (const { ownerInactive } of cleaned) {
    if (ownerInactive === undefined) continue;
    entry ??= { rows: 0, owners: new Set<string>() };
    entry.rows += 1;
    entry.owners.add(ownerInactive);
  }
  if (entry) state.ownersInactive.set(objectApiName, entry);
}

/**
 * The rows written with the user the run writes as for owner, the target
 * holding the owner they named inactive, said once per object among the run's
 * notes, with those owners' ids — at most ten, the others counted — for the
 * user to map under Owners: counted neither failed nor attempted, the row
 * being written. Said on the object's line alone, the records would have
 * changed hands with nothing in the run's result, its history or its audit
 * entry to say so.
 *
 * The note names no error code: it is no failure, and a failure's code is
 * what has the results explain a sample as one.
 */
function inactiveOwnersReports(state: ExecutionState): ExecutionObjectError[] {
  return [...state.ownersInactive].map(
    ([objectApiName, { rows, owners }]): ExecutionObjectError => {
      const ids = [...owners];
      const named = ids.slice(0, OWNERS_INACTIVE_NAMED).join(', ');
      const more = ids.length - OWNERS_INACTIVE_NAMED;
      return {
        objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: `OwnerId → User (${rows} record${rows === 1 ? '' : 's'})`,
            messages: [
              'Written with the user the run writes as for owner: the target holds these owners ' +
                `inactive (${more > 0 ? `${named}, and ${more} more` : named}) and that user may ` +
                'not give a record an inactive owner (Update Records with Inactive Owners). Map ' +
                'them to an active user under Owners (Review → Controls, or --owner-map on the ' +
                'command line) to give the records to that user.',
            ],
          },
        ],
      };
    },
  );
}

/** What an object's progress says of `count` emails waiting for the task each names. */
function waitingForTheirTask(count: number): string {
  return `${count} on a case waiting for ${count === 1 ? 'its task' : 'their tasks'}`;
}

/**
 * Count rows of an object the run never sent, as the line that ends the object
 * says them. Said there alone, they went with the run's tallies uncounted, and
 * the audit entry of a run a cancel cut short read as if each object it had
 * begun was written whole: see `ExecutionSummary.notSentByObject`.
 */
function countNotSent(state: ExecutionState, objectApiName: string, count: number): void {
  if (count <= 0) return;
  state.notSent.set(objectApiName, (state.notSent.get(objectApiName) ?? 0) + count);
}

/**
 * How the email object ends when the run stops before the emails that waited
 * for their task are written: on its first write's line, with how many of
 * them the target never got, as a node a cancel stops says the rows it never
 * sent. Ended on the first write's `done`, a cancelled object was drawn
 * finished beside the objects written whole. A cancel ends it stopped, unless
 * its first write failed; a failure of the run leaves its status as it was.
 *
 * The object's rows left to the platform or held back for an exclusion end
 * the line: said on the line of the emails that waited, which never comes,
 * they went unsaid, and only the run's errors named them.
 *
 * @param first - How the object's first write ended, or the line that said
 *   every one of its emails waited: see `ExecutionState.emailsAllWaiting`.
 * @param notSent - The emails that waited for their task.
 * @param cancelled - Whether a cancel stopped the run.
 * @param notes - What the object's last line says of its other rows: see `notesOf`.
 */
function endedBeforeTheEmailsThatWaited(
  first: ForgeProgressEvent,
  notSent: number,
  cancelled: boolean,
  notes: string,
): ForgeProgressEvent {
  return {
    ...first,
    status: cancelled && first.status !== 'error' ? 'stopped' : first.status,
    message: `${first.message}; ${cancelled ? 'stopped: ' : ''}${notSent} not sent${notes}`,
  };
}

/**
 * Keep that the record `sourceId` is linked to is one the platform wrote with
 * a record the run created, and deletes with it (see
 * `ExecutionSummary.withTheirRecordSourceIds`): a mark of the run's journal
 * when it keeps one, as every other id of the run is. Held in memory, a clone
 * of the whole org held one id per contact of a person account, per task of
 * an email, to the end of the run: millions of them.
 */
function keepWithTheirRecord(state: ExecutionState, sourceId: string): void {
  if (state.store) state.store.withTheirRecord(sourceId);
  else state.withTheirRecord.add(sourceId);
}

/** Whether {@link keepWithTheirRecord} kept `sourceId` in this part of the run. */
function isWithTheirRecord(state: ExecutionState, sourceId: string): boolean {
  return state.store
    ? state.store.markedWithTheirRecord(sourceId)
    : state.withTheirRecord.has(sourceId);
}

/**
 * The source ids of {@link keepWithTheirRecord}: this part's marks of the
 * journal, read from it, or those held in memory.
 */
function withTheirRecordOf(state: ExecutionState): string[] {
  return state.store ? [...state.store.withTheirRecordIds()] : [...state.withTheirRecord];
}

/**
 * A node a clone of the whole org reads whole — the price catalog — met the
 * bound of such a read (`stream.wholeReadBound`): its gate should have
 * refused the run before anything was written, and the run stops rather than
 * write part of it. See `ForgeExecutor.readWhole`.
 */
class WholeReadPastBoundError extends Error {
  constructor(objectApiName: string, bound: number | undefined) {
    super(
      `Internal error: ${objectApiName} holds more rows than a clone of the whole org reads ` +
        `whole${bound === undefined ? '' : ` (${bound})`}, which its gate should have refused ` +
        'before anything was written. The run stopped rather than write part of it: raise ' +
        'sandforge.forge.maxRecordsPerObject, or leave the object out.',
    );
    this.name = 'WholeReadPastBoundError';
  }
}

/**
 * The name of the last pass of a clone of the whole org, as its checkpoints
 * name it: the files, by the object each kind is counted under
 * (`ContentDocument/files`, `Attachment/files`). See `copyFilesOfTheOrg`.
 */
const FILES_PASS = 'files';

/** Documents whose links a clone of the whole org reads at a time: an `IN` list's worth. */
const FILE_LINKS_AT_ONCE = 200;

/**
 * Files a clone of the whole org lists at a time, each page a statement of
 * its own (`LIMIT`): a page of the org's cursor, which no cursor is kept open
 * for while its files are copied. See `copyFilesOfTheOrg`.
 */
const FILES_PAGE = ROWS_PER_PAGE;

/**
 * The files a clone of the whole org copies, by the object their content is
 * read from: the latest version of each Salesforce File kept in Salesforce —
 * one kept outside it has no content to read — and each attachment; each
 * with the field its size is in, and the object it is counted under. See
 * `copyFilesOfTheOrg`.
 */
const WHOLE_ORG_FILES = [
  {
    object: 'ContentVersion',
    counted: 'ContentDocument',
    size: 'ContentSize',
    where: "IsLatest = true AND ContentLocation = 'S'",
  },
  { object: 'Attachment', counted: 'Attachment', size: 'BodyLength', where: '' },
] as const satisfies ReadonlyArray<{
  object: string;
  counted: ForgeFileObject;
  size: string;
  where: string;
}>;

/** The entry of a run's report of its files for `objectApiName`, made when it has none. */
function entryOfFiles(
  report: ForgeFilesReport,
  objectApiName: ForgeFileObject,
): ForgeFileObjectReport {
  let entry = report.objects.find((o) => o.objectApiName === objectApiName);
  if (!entry) {
    entry = { objectApiName, planned: 0, plannedBytes: 0, copied: 0, failed: 0 };
    report.objects.push(entry);
  }
  return entry;
}

/**
 * Whether the files of the record `sourceId` are the run's to copy: it
 * created the record, whichever part of it did, or the run it retries did —
 * which may have been refused some of its files, or have stopped before them.
 */
function takesFiles(state: ExecutionState, sourceId: string): boolean {
  return (
    state.remapper.wasCreated(sourceId) || state.config.writtenBefore.byTheRunRetried(sourceId)
  );
}

/**
 * Of a page of attachments a clone of the whole org reads, those under a
 * record the run created, each as the file to copy under it. One under a
 * record the run did not create — the target held it, or refused it — is not
 * copied, and not listed: see `copyFilesOfTheOrg`.
 */
function attachmentsOnTheRunsRecords(
  state: ExecutionState,
  attachments: readonly Record<string, unknown>[],
): FileToCopy[] {
  const files: FileToCopy[] = [];
  for (const attachment of attachments) {
    const id = attachment['Id'];
    const parent = attachment['ParentId'];
    if (typeof id !== 'string' || typeof parent !== 'string') continue;
    if (!takesFiles(state, parent)) continue;
    const named = attachment['Name'];
    const name = typeof named === 'string' && named !== '' ? named : id;
    const type = attachment['ContentType'];
    const size = attachment['BodyLength'];
    files.push({
      objectApiName: 'Attachment',
      sourceId: id,
      body: { objectApiName: 'Attachment', id },
      name,
      bytes: typeof size === 'number' && Number.isFinite(size) ? size : 0,
      hosts: [{ id: parent }],
      fields: {
        Name: name,
        ...(typeof type === 'string' && type !== '' ? { ContentType: type } : {}),
        IsPrivate: attachment['IsPrivate'] === true,
      },
    });
  }
  return files;
}

/** An object's filter, and what a pass that reads it again adds to it: see `StreamPass.where`. */
function withTheWhereOfAPass(
  filter: string | undefined,
  pass: StreamPass | undefined,
): string | undefined {
  if (!pass) return filter;
  return filter ? `(${filter}) AND ${pass.where}` : pass.where;
}

/**
 * Whether no clone of the run creates records of `objectApiName`: one
 * `isNeverCopied` names — but an object of a managed package the run writes.
 *
 * Those are left out of a walk from a record by their namespace alone
 * (`isNeverCopied` against `isNeverCopiedWhenPicked`): following a record's
 * reverse lookups pulled a package's configuration catalogue in. A clone of
 * the whole org holds them as nodes, as a checkpoint holds them as data, and
 * writes them as any other: taken for objects no clone creates, the lookups
 * at them were asked of the target, and a row naming one the run had not
 * written yet was held back as a row whose parent the target lacks. Every
 * other object of the list — what only the platform writes, setup, files —
 * stays one no clone creates, whatever the run holds: a node of it would be
 * one the run could not write.
 */
function neverCopiedIn(state: ExecutionState, objectApiName: string): boolean {
  if (!isNeverCopied(objectApiName)) return false;
  if (isNeverCopiedWhenPicked(objectApiName)) return true;
  return !state.writtenObjects.has(objectApiName);
}

/**
 * The DeveloperName of the target record type a row goes in with, from the
 * `RecordTypeId` it was read with: the one the run's mapping — the user's
 * decisions over it — sends it to. Nothing for a row the mapping does not
 * know, or one a decision sends to the object's default.
 */
function targetRecordTypeOf(
  config: ForgeStageConfig,
  recordTypeId: string | undefined,
): string | undefined {
  if (recordTypeId === undefined) return undefined;
  if (config.recordTypeDecisions.get(recordTypeId)?.to === null) return undefined;
  return config.recordTypeMappings?.find((m) => m.sourceId === recordTypeId)?.developerName;
}

/**
 * The record types of an object in the target, by namespace and DeveloperName,
 * once each is named by its `RecordType` row: what a decision's bare name
 * names there (`RunDecisions.holdsBack`). Nothing when one of them was not
 * named so — the row read failed — since the org's own and a package's of
 * one DeveloperName are then told apart by nothing.
 */
function targetTypesNamed(target: TargetObjectInfo | null): RecordTypeNameParts[] | undefined {
  const types = (target?.recordTypes ?? []).filter((type) => !type.master);
  if (types.some((type) => type.namespacePrefix === undefined)) return undefined;
  return types.map(partsOfRecordType);
}

/** The record types of an object in the target the user the run writes as may give a record. */
function recordTypesToMapTo(target: TargetObjectInfo | null): string[] {
  return (target?.recordTypes ?? [])
    .filter((type) => type.available && type.active && !type.master)
    .map((type) => type.developerName);
}

/** The values of a unique field one request asks the target for. */
const UNIQUE_VALUES_PER_REQUEST = 200;

/** The copies of quote lines one update gives their fields, as the REST API takes records a call. */
const UPDATES_PER_CALL = 200;

/** A value with a control character in it, which a SOQL literal is not asked with. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f]/;

/**
 * What the object's line says of the prices read in a currency the target
 * does not hold active (`pricesInTheCurrencyWritten`) — `, 4 GBP → USD:
 * price(s) … replaced by the source's own price …` — or nothing: of the
 * prices alone. Said only by the scanning step, it never reached the command
 * line, which prints the line an object ends on.
 */
function pricesSwappedNote(state: ExecutionState, objectApiName: string): string {
  if (!isPricebookEntry(objectApiName)) return '';
  const words = [
    ...describePriceCurrencies(state.pricesSwappedSaid),
    ...pricesKeptAsReadWords(state),
  ];
  return words.length === 0 ? '' : `, ${words.join('; ')}`;
}

/**
 * What the prices' line says of the prices a target of one currency takes at
 * their amount as read (`pricesKeptAsRead`), those left out for another of
 * their product and book aside: those read in another currency than the
 * target's, by currency — or, the target's unread, every currency the prices
 * written were read in, once they are more than one, one at least being
 * another. Run for real, a price the source held in EUR alone went in at 35
 * into an org of USD, and the line named none.
 */
function pricesKeptAsReadWords(state: ExecutionState): string[] {
  const kept = [...state.pricesKeptAsRead]
    .filter(([id]) => !state.prices.standsFor.has(id))
    .map(([, read]) => read);
  if (kept.length === 0) return [];
  const counted = (pairs: readonly string[]): string => {
    const counts = new Map<string, number>();
    for (const pair of pairs) counts.set(pair, (counts.get(pair) ?? 0) + 1);
    return [...counts].map(([pair, count]) => `${count} ${pair}`).join(', ');
  };
  const known = kept.filter(
    (read): read is { from: string; to: string } => read.to !== undefined && read.from !== read.to,
  );
  if (known.length > 0) {
    return [
      `${counted(known.map(({ from, to }) => `${from} → ${to}`))}: no price in the currency ` +
        'written in the source for the same product and price book, written in it at its ' +
        'amount as read, not converted',
    ];
  }
  const unread = kept.filter((read) => read.to === undefined).map(({ from }) => from);
  if (new Set(unread).size < 2) return [];
  return [
    `prices written in the target's one currency, which it did not say: ${counted(unread)}, at ` +
      'their amount as read, not converted',
  ];
}

/** The master record type's id, 15 or 18 characters: the same in every org, and in no mapping. */
const MASTER_RECORD_TYPE = /^012000000000000(AAA)?$/;

/**
 * What tells the journal of each update the second pass sent that the target
 * took: every lookup it filled in, by its record and field
 * (`ForgeRunStore.patched`).
 */
function marksIn(store: ForgeRunStore): NonNullable<CycleFkPatchInput['onPatched']> {
  return (_objectApiName, update) => {
    for (const field of Object.keys(update)) {
      if (field !== 'Id') store.patched(String(update['Id']), field);
    }
  };
}

/** The operations a node's write goes by, whose smaller calls its line says. */
const NODE_WRITE_OPS: readonly CallOp[] = ['insert', 'upsert'];

/**
 * What an object's line says of its rows sent in smaller calls since its
 * last line said them: ", 116 sent 58 at a time after the target's
 * automation hit a Salesforce limit"; nothing when none were. The run's
 * note (`smallerCallsReports`) names the limit and the trigger. Then of its
 * rows sent again for a record lock (`LockedSends.note`).
 */
function sentSmallerNote(state: ExecutionState, objectApiName: string): string {
  let note = '';
  for (const op of NODE_WRITE_OPS) {
    const report = state.splitting.sizes.report({ objectApiName, op });
    if (!report || report.to >= report.from) continue;
    const id = `${op}\u0000${objectApiName}`;
    const rows = report.rows - (state.smallerCallsSaid.get(id) ?? 0);
    if (rows <= 0) continue;
    state.smallerCallsSaid.set(id, report.rows);
    note +=
      `, ${rows} sent ${report.to} at a time after the target's automation hit a ` +
      'Salesforce limit';
  }
  return note + state.batchWriter.note(objectApiName);
}

/** Statuses owed to records written as drafts, by object, in the order they were written. */
function statusesByObject(
  owed: ExecutionState['deferredStatuses'],
): Map<string, Array<{ id: string; status: string }>> {
  const byObject = new Map<string, Array<{ id: string; status: string }>>();
  for (const { objectApiName, id, status } of owed) {
    const entries = byObject.get(objectApiName) ?? [];
    entries.push({ id, status });
    byObject.set(objectApiName, entries);
  }
  return byObject;
}

/**
 * The columns the dates of the run's records are read back by, tried in
 * turn: when each was created and last modified, by whom, and its system stamp; or,
 * for an object that keeps no `LastModifiedDate` — a relation of an email
 * message — the system stamp alone.
 */
const WRITTEN_DATE_COLUMNS: readonly (readonly string[])[] = [
  [...LAST_CHANGE_COLUMNS, 'SystemModstamp'],
  ['CreatedDate', 'LastModifiedDate', 'SystemModstamp'],
  ['SystemModstamp'],
];

/** The audit dates an org may let a user set on the records they create. */
const AUDIT_DATE_FIELDS: ReadonlySet<string> = new Set(['CreatedDate', 'LastModifiedDate']);

/**
 * The types of the fields whose values are text a record holds: what the
 * size of an email is measured by (`emailBytesOf`), as a record read whole
 * is measured by its string values.
 */
const TEXT_FIELD_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'picklist',
  'multipicklist',
  'combobox',
  'encryptedstring',
]);

/** A moment as a SOQL date-time literal, to the second: `2026-11-02T08:00:00Z`. */
function soqlDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A date the org wrote, in epoch milliseconds; NaN when there is none to read. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** The three characters every user id begins with, in every org. */
const USER_PREFIX = '005';

/**
 * The ids a simulation gives the rows it would have written, in place of the
 * ids the target would give them: shaped as the target's — the object's key
 * prefix, eighteen characters — so that a lookup at one reads as a lookup at a
 * record the run wrote, and kept, so that none of them leaves the run.
 */
class SimulatedIds {
  private readonly ids = new Set<string>();
  private issued = 0;
  /**
   * Per object and unique field of the target, the values the rows it would
   * have inserted hold, as the target compares them (`uniqueValueKey`), and
   * the id it gave the first of them: see `holderOf`.
   */
  private readonly uniqueValues = new Map<string, Map<string, string>>();

  /**
   * A new id for a record of the object whose ids begin with `keyPrefix`: as
   * of any id, its first fifteen characters name the record alone.
   */
  idFor(keyPrefix: string | null | undefined): string {
    this.issued++;
    const prefix = keyPrefix && /^[A-Za-z0-9]{3}$/.test(keyPrefix) ? keyPrefix : '000';
    const id = `${prefix}SIM${String(this.issued).padStart(9, '0')}AAA`;
    this.ids.add(id);
    return id;
  }

  /** Whether an id is one this simulation gave. */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /**
   * The id of the row it would have inserted first holding `key` in the
   * unique `field` of `objectApiName`: the record the target names as it
   * refuses a later row holding it, which the run links that row to.
   */
  holderOf(objectApiName: string, field: string, key: string): string | undefined {
    return this.uniqueValues.get(`${objectApiName}.${field}`)?.get(key);
  }

  /** Remember that the row it gave `id` holds `key` in the unique `field` of `objectApiName`. */
  hold(objectApiName: string, field: string, key: string, id: string): void {
    const of = `${objectApiName}.${field}`;
    const values = this.uniqueValues.get(of) ?? new Map<string, string>();
    if (!values.has(key)) values.set(key, id);
    this.uniqueValues.set(of, values);
  }
}

/**
 * The fields of the target a simulation holds the rows' values of against a
 * value held already: those it keeps unique and lets the run set, but an
 * external id an upsert matches rows by, which is no collision.
 */
function uniqueFieldsOf(
  config: Pick<ForgeStageConfig, 'upsertMode'>,
  targetFields: readonly FieldInfo[],
): FieldInfo[] {
  return targetFields.filter(
    (f) =>
      f.unique === true && f.createable && !(config.upsertMode === 'auto' && f.externalId === true),
  );
}

/** A value of a unique field as a row holds it, written: none when empty, or one no query can ask. */
function uniqueValueOf(row: Record<string, unknown>, field: string): string | undefined {
  const value = row[field];
  return typeof value === 'string' && value !== '' && !CONTROL_CHARACTER.test(value)
    ? value
    : undefined;
}

/**
 * Executes a Forge plan by processing graph nodes in topological order.
 *
 * Thin orchestrator over the stage pipeline in `./stages/`:
 * ScopeResolver (ordering + SOQL) → OrphanExpander (single-hop parents) →
 * RecordCleaner (remap/nullify/strip) → BatchWriter (insert/upsert) →
 * CycleFkPatcher (pass-2 cycle FK UPDATE). For each included node the
 * executor queries records from the source org, lets the stages transform
 * and write them, and tracks new ID mappings. A parent that fails skips the
 * children that cannot be written without it; the others lose their lookup at
 * it, and the second pass reports each one.
 */
/**
 * The standard price a custom price needs: of its product, in its currency
 * — absent from an org with one — and under its selling model when the run
 * keeps them. A standard price is the one of its own pair.
 */
function standardPairOf(row: Record<string, unknown>, sellingModels: boolean): string {
  return [
    row[PRICEBOOK_ENTRY_PRODUCT_FIELD],
    sellingModels ? row[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD] : '',
    row[PRICEBOOK_ENTRY_CURRENCY_FIELD],
  ]
    .map((value) => String(value ?? ''))
    .join('|');
}

/**
 * The fields of an email whose text it takes its storage by: those the run
 * writes, text of some kind, the user's exclusions left out.
 */
function emailTextFieldsOf(
  fields: readonly FieldInfo[],
  leftOut: readonly string[] | undefined,
): FieldInfo[] {
  const left = new Set(leftOut ?? []);
  return fields.filter(
    (f) =>
      f.createable &&
      f.queryable &&
      !f.isReference &&
      !left.has(f.name) &&
      (f.type === undefined || TEXT_FIELD_TYPES.has(f.type)),
  );
}

/** The emails whose text a sample weighs each email it draws at, on average. */
const EMAILS_WEIGHED = 200;

/** Why a price of a sample whose standard price is no longer its plan's is held back. */
const STANDARD_CHANGED_SINCE_THE_SAMPLE =
  'the standard price of its product, which it may not go without, changed since the sample';

/** A summary's `owners`, when the run sent a record with an owner. */
function ownersOrNothing(report: ForgeOwnersReport | undefined): { owners?: ForgeOwnersReport } {
  return report ? { owners: report } : {};
}

/** A summary's `sample`, when the run has one. */
function sampleResultOrNothing(result: WholeOrgSampleResult | undefined): {
  sample?: WholeOrgSampleResult;
} {
  return result ? { sample: result } : {};
}

/**
 * The options of a sample as they apply: each one left out at its default
 * (`FORGE_SAMPLE_DEFAULTS`), and the roots it draws among — its window, the
 * filters on its roots, its strata — as asked, none when none was.
 */
function sampleOptionsOf(sample: ForgeSampleStream): SampleDrawOptions {
  const asked = sample.options;
  const rootWhere = Object.entries(asked.rootWhere ?? {});
  return {
    seed: asked.seed ?? FORGE_SAMPLE_DEFAULTS.seed,
    draw: asked.draw ?? FORGE_SAMPLE_DEFAULTS.draw,
    parents: asked.parents ?? FORGE_SAMPLE_DEFAULTS.parents,
    children: asked.children ?? FORGE_SAMPLE_DEFAULTS.children,
    floor: asked.floor ?? FORGE_SAMPLE_DEFAULTS.floor,
    ...(asked.whole && asked.whole.length > 0 ? { whole: [...asked.whole] } : {}),
    ...(asked.window ? { window: { ...asked.window } } : {}),
    ...(rootWhere.length > 0 ? { rootWhere: Object.fromEntries(rootWhere) } : {}),
    ...(asked.strata && asked.strata.length > 0 ? { strata: [...asked.strata] } : {}),
  };
}

export { ForgeAbortedError };

export class ForgeExecutor {
  private readonly deps: ForgeExecutorDeps;
  private isPaused = false;
  private pauseResolve: (() => void) | null = null;
  private isAborted = false;
  /** What the disk said as it refused a line of the run's journal, when that aborted the run. */
  private journalRefused: string | undefined;
  /**
   * What aborts the Bulk API job a run has open when it is cancelled: made
   * for each run that sends jobs (`bulkTransportOf`), and aborted with it.
   */
  private bulkCancel = new AbortController();
  /** What stops the reads that draw the plan of a sample when the run is cancelled: see `drawThePlan`. */
  private sampling = new AbortController();
  /** The run `execute` has under way, for {@link summarySoFar}; null between runs. */
  private running: ExecutionState | null = null;
  /** Whether the target still takes the run's writes, asked after each of them. */
  private readonly target = new TargetWatch();
  /** The waits of its writes while no call reaches the target; `rowDeps` are its rows' writer's. */
  private readonly unreached = new UnreachedCalls(
    () => this.target.gone,
    () => this.isAborted,
  );
  private readonly rowDeps: ForgeExecutorDeps;
  /** What a part that takes a run up keeps of how its writes date the records of the parts before it. */
  private readonly stamps = new ResumeStamps(() => this.target.gone);
  /** What a run keeps of how its writes date the records of other runs. */
  private readonly dates = new CloneDates(() => this.target.gone);

  /**
   * @param deps - Injected dependencies for org data operations. Their reads
   *   of a statement too wide for one query URI are made in column groups
   *   (`readingInColumnGroups`).
   */
  constructor(deps: ForgeExecutorDeps) {
    const writes = this.stamps.watching(
      this.dates.watching(this.target.watching(readingInColumnGroups(deps))),
    );
    this.deps = this.unreached.waitingOut(writes);
    this.rowDeps = this.unreached.waitingOut(writes, UPDATES_ALONE);
  }

  /**
   * What the run under way has done so far, as a finished run's summary says
   * it — the records it created by then, per object — or undefined between
   * runs. The command line writes it to its summary file object after object,
   * so a process killed part way leaves what `--remove` takes back.
   */
  summarySoFar(): ExecutionSummary | undefined {
    return this.running ? this.summaryOf(this.running) : undefined;
  }

  /** Pause execution between batches. Idempotent — calling twice is safe. */
  pause(): void {
    if (this.isPaused) return;
    this.isPaused = true;
  }

  /** Resume execution after pause. */
  resume(): void {
    this.isPaused = false;
    const resolver = this.pauseResolve;
    this.pauseResolve = null;
    resolver?.();
  }

  /** Abort execution. Resumes any paused state to propagate the abort. */
  abort(): void {
    this.isAborted = true;
    // A job still open writes nothing once aborted; one closed goes on, and is waited for.
    this.bulkCancel.abort();
    // The plan of a sample being drawn reads no more.
    this.sampling.abort();
    // Snapshot+null+invoke so a concurrent pause/resume can't leak the
    // promise resolver into a paused state from a previous run.
    const resolver = this.pauseResolve;
    this.pauseResolve = null;
    this.isPaused = false;
    resolver?.();
  }

  /**
   * How a run sends its writes as Bulk API jobs, or undefined for a run that
   * sends none: one that does not write through the Bulk API
   * (`ExecuteOptions.writeApi`), a simulation, or deps that send no job.
   *
   * The run gets a job limiter of its own, one job at a time: shared by every
   * run of the extension, a second run under way at once — the panel and a
   * command — would be refused a job of its own, and would have written by
   * REST without a word. The objects it writes by REST whatever their number
   * are those a job cannot write as a REST call does (`FORGE_REST_ONLY_OBJECTS`)
   * and those an active duplicate rule of the target watches, which no job
   * can waive — the standard Account, Contact and Lead rules when the target
   * will not say. Its cancel is a signal of its own, aborted with the run.
   */
  private async bulkTransportOf(
    config: ForgeStageConfig,
    targetOrgId: string,
  ): Promise<BulkTransport | undefined> {
    if (config.writeApi !== 'auto' || config.dryRun || !this.deps.bulkWriteRecords) {
      return undefined;
    }
    const watched = await this.deps
      .duplicateRuleObjects?.(targetOrgId)
      .catch((): undefined => undefined);
    const ruled = watched ?? DUPLICATE_RULE_FALLBACK_OBJECTS;
    logger.info(
      `[forge] writing through the Bulk API: a job per ${FORGE_BULK_JOB_ROWS} rows of an ` +
        `object from ${FORGE_BULK_MIN_ROWS}, one at a time on a job limiter of the run's ` +
        `own; by REST: ${[...FORGE_REST_ONLY_OBJECTS, ...ruled].join(', ')}` +
        (watched ? '' : ' (the target did not say which objects its duplicate rules watch)'),
    );
    this.bulkCancel = new AbortController();
    if (this.isAborted) this.bulkCancel.abort();
    return {
      signal: this.bulkCancel.signal,
      restOnly: new Set([...FORGE_REST_ONLY_OBJECTS, ...ruled]),
      bulkUnsupported: new Set<string>(),
      manager: new BulkApiManager(1),
    };
  }

  /**
   * What the second pass sends an object's updates as Bulk API jobs with, for
   * a run that sends jobs: from `FORGE_BULK_MIN_ROWS` of them, the run's own
   * limiter and cancel, by REST for the objects the run writes by REST alone,
   * and the objects the org said no job writes shared with the first pass.
   * Nothing of it for a run that sends none, but where its updates sent
   * again for a record lock are counted.
   */
  private bulkUpdatesOf(
    state: ExecutionState,
  ): Pick<CycleFkPatchInput, 'bulkUpdate' | 'restOnly' | 'bulkUnsupported' | 'lockedSends'> {
    const { bulk } = state;
    const { lockedSends } = state.batchWriter;
    const send = this.deps.bulkWriteRecords;
    if (!bulk || !send) return { lockedSends };
    return {
      lockedSends,
      bulkUpdate: (objectName, records) =>
        send(state.targetOrgId, objectName, 'update', records, {
          bulkManager: bulk.manager,
          signal: bulk.signal,
        }),
      restOnly: bulk.restOnly,
      bulkUnsupported: bulk.bulkUnsupported,
    };
  }

  /**
   * Wait if paused, throw if aborted.
   * Called between batch iterations.
   */
  private async waitIfPaused(): Promise<void> {
    if (this.isAborted) {
      if (this.journalRefused !== undefined)
        throw new ForgeJournalRefusedError(this.journalRefused);
      throw new ForgeAbortedError(
        'Forge execution was aborted by user request. No further batches will be processed.',
      );
    }
    if (!this.isPaused) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.pauseResolve = resolve;
    });
    if (this.isAborted) {
      throw new ForgeAbortedError(
        'Forge execution was aborted while paused. No further batches will be processed.',
      );
    }
  }

  /**
   * Anonymize rows of `objectApiName` as the run asks: the fields selected on
   * the object's node, each with the method of its category — or, for an
   * object no node names a field of, the fields the run's detector names
   * in `fieldInfos`. Rows of an object with nothing selected, or of a run
   * that anonymizes nothing, are returned as they are.
   *
   * @param sources - Each row's record as the source holds it, index-aligned
   *   with `rows`: its id, and the values its texts may name, which the
   *   contact point stage has written over in the row.
   * @param fieldInfos - The object's source fields, for their types.
   * @param rename - Source to target field names: a renamed field is
   *   anonymized under the name the row holds it by.
   * @param write - Upserted, the personal key a page goes by goes as read; a
   *   field the target holds unique takes a pseudonym per value (`uniquePersonalFields.ts`).
   */
  private anonymizeRows(
    state: ExecutionState,
    objectApiName: string,
    rows: Record<string, unknown>[],
    sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
    fieldInfos: FieldInfo[],
    rename: Record<string, string>,
    write: AnonymizedWrite = {},
  ): Record<string, unknown>[] {
    const anonymization = state.config.anonymization;
    if (!state.anonymize || !anonymization) return rows;
    this.deps.sourcesSeen?.(objectApiName, sources);
    const named = this.personalFieldsWritten(state, anonymization, objectApiName, fieldInfos);
    const key = write.upsert?.keyAsRead(named, rows, fieldInfos, rename);
    const selected = named.filter((name) => name !== key);
    // In the mode everything, the short texts no rule names (`shortTextsOf`),
    // but for an encrypted one read masked, which no row carries.
    const masked = state.encryptedFieldsLeftOut.get(objectApiName);
    const read = masked ? fieldInfos.filter(({ name }) => !masked.has(name)) : fieldInfos;
    const { shortTextsOf, keyTextsOf } = anonymization;
    const texts = shortTextsOf?.(objectApiName, read, rename, write.targetFields) ?? [];
    // And those it leaves as read since a write finds records by them.
    const keys = keyTextsOf?.(objectApiName, read, rename, write.targetFields) ?? [];
    if (selected.length + texts.length + keys.length === 0) return rows;
    state.anonymizedAsWritten.note(objectApiName, selected, texts, rename, rows, write);
    sayPeopleNotInThePlan(state, anonymization, objectApiName, selected, fieldInfos);
    const as = anonymizedAs(anonymization, objectApiName, selected, fieldInfos, rename, write);
    const names = state.names?.of(as, sources);
    return state.anonymize({
      ...as,
      records: rows,
      // A mapping may put one personal field onto another the source also
      // holds: both are what the row's texts may name.
      asRead: (row, field) =>
        selected
          .filter((name) => (rename[name] ?? name) === field)
          .map((name) => sources[row]?.[name]),
      sourceIds: sources.map((source) => String(source['Id'] ?? '')),
      ...(anonymization.everything ? { everything: true } : {}),
      ...(texts.length > 0 ? { texts } : {}),
      ...(keys.length > 0
        ? { keys: state.anonymizedAsWritten.keys.of(objectApiName, keys, rename) }
        : {}),
      ...(names ? { names } : {}),
      choiceOf: requiredChoicesOf(write, fieldInfos, sources),
    });
  }

  /** How the run's names are read in the source, before it writes: see `NamesOfTheRun`. */
  private namesRead(state: ExecutionState): NamesRead {
    const { config, sample, sourceOrgId } = state;
    const { anonymization = NO_FIELDS, fieldMappings } = config;
    const drawn = (name: string): boolean => sample?.drawn.has(name) === true;
    return {
      copied: (name) => !config.referenceDataObjects.has(name) && state.writtenObjects.has(name),
      describe: (name) => this.deps.describeFields(sourceOrgId, name),
      as: (name, fields) => {
        const selected = this.personalFieldsWritten(state, anonymization, name, fields);
        return anonymizedAs(anonymization, name, selected, fields, fieldMappings[name] ?? {});
      },
      pages: (name, select, most, afterId) =>
        sample && drawn(name)
          ? this.pagesOfThePlanByIds(state, sample, name, select, afterId)
          : pagesOfStatement(
              this.deps,
              sourceOrgId,
              namesStatement(name, select, this.filterOf(state, name), most, afterId),
            ),
      query: (soql, onCut) => rowsOfStatement(this.deps, sourceOrgId, soql, onCut),
      ...copiesInTheTarget(state, this.deps, () => this.isAborted),
      prefixOf: async (name) => (await this.objectInfoOf(sourceOrgId, name))?.keyPrefix,
      ...(config.writtenBefore.size > 0
        ? {
            writtenBefore: {
              has: (id) => config.writtenBefore.has(id),
              most: (name) => config.stream?.resumeAfter.get(name)?.read ?? 0,
            },
          }
        : {}),
      held: async (name, read) => {
        const { ceiling = Infinity, resumeAfter } = config.stream ?? {};
        const most = Math.min(capOnEachObject(config) ?? Infinity, ceiling);
        const inPart = read >= most || resumeAfter?.has(name) === true;
        return inPart && !drawn(name) ? this.countOf(state, name) : undefined;
      },
      beyond: (name) =>
        !drawn(name) &&
        (!config.objectSoqlFilters?.[name] || capOnEachObject(config) !== undefined),
      perRequest: (name, select) =>
        drawn(name) ? idsPerStatement(name, firstColumns(select)) : ROWS_PER_PAGE,
      people: peopleOfTheRecords(state, {
        anonymization,
        capped: capOnEachObject(config) !== undefined,
        few: drawn,
        countRecords: this.deps.countRecords,
        hold: (name) => this.holdTheRootsReading(state, name, 1),
      }),
      stopped: () => this.isAborted,
    };
  }

  /**
   * The fields of an object the run anonymizes ({@link fieldsAnonymizedOn}),
   * named once per object and run: an orphan parent's fields are asked for
   * each parent fetched.
   */
  private personalFieldsWritten(
    state: ExecutionState,
    anonymization: ForgeRunAnonymization,
    objectApiName: string,
    fieldInfos: FieldInfo[],
  ): string[] {
    const known = state.detectedPersonalFields.get(objectApiName);
    if (known) return known;
    const named = fieldsAnonymizedOn(anonymization, objectApiName, fieldInfos);
    state.detectedPersonalFields.set(objectApiName, named);
    return named;
  }

  /**
   * The fields the user left out, under the names the source gives them, and
   * those that name nothing there (`matchFieldExclusions`): the object of each
   * exclusion found among the graph's whatever its case, and its fields read
   * from its describe — an object the source does not have answers
   * `NOT_FOUND`; one whose describe fails otherwise is kept as given, unsaid.
   * Nothing is asked when nothing is left out.
   */
  private async fieldExclusionsOfTheSource(
    exclusions: Readonly<Record<string, readonly string[]>>,
    graph: ForgeGraph,
    sourceOrgId: string,
  ): Promise<{ exclusions: Record<string, string[]>; unmatched: ForgeFieldExclusionUnmatched[] }> {
    const named = Object.keys(exclusions);
    if (named.length === 0) return { exclusions: {}, unmatched: [] };
    const objects = graph.nodes.map((node) => node.objectApiName);
    const fields = new Map<string, readonly string[] | null | undefined>();
    for (const given of named) {
      const object = objects.find((name) => name.toLowerCase() === given.toLowerCase()) ?? given;
      if (fields.has(object)) continue;
      try {
        const described = await this.deps.describeFields(sourceOrgId, object);
        fields.set(
          object,
          described.map((field) => field.name),
        );
      } catch (err) {
        fields.set(object, isNotFound(err) ? undefined : null);
      }
    }
    return matchFieldExclusions(exclusions, objects, (object) =>
      fields.has(object) ? fields.get(object) : null,
    );
  }

  /** Why this executor cannot copy files, or null when it can. */
  private fileCopyUnwired(): string | null {
    const { readFileBody, insertFile, remainingFileStorageMB } = this.deps;
    return readFileBody && insertFile && remainingFileStorageMB
      ? null
      : 'This session cannot copy files: it reads no file content or file storage. ' +
          'Nothing was read or written.';
  }

  /** What the file stage needs, from the executor's own deps; null when they are not wired. */
  private fileCopyDeps(): FileCopyDeps | null {
    const { readFileBody, insertFile, remainingFileStorageMB, updateRecords } = this.deps;
    if (!readFileBody || !insertFile || !remainingFileStorageMB) return null;
    return {
      queryRecords: (orgId, soql) => this.deps.queryRecords(orgId, soql),
      readFileBody,
      insertFile,
      insertRecords: this.deps.insertRecords,
      ...(updateRecords ? { updateRecords } : {}),
      remainingFileStorageMB,
    };
  }

  /**
   * Execute the forge plan for the given graph.
   *
   * @param graph - The dependency graph to execute.
   * @param sourceOrgId - ID of the source Salesforce org.
   * @param targetOrgId - ID of the target Salesforce org.
   * @param onProgress - Callback for progress events.
   * @returns Execution summary with counts.
   */
  async execute(
    graph: ForgeGraph,
    sourceOrgId: string,
    targetOrgId: string,
    onProgress: (event: ForgeProgressEvent) => void,
    options?: ExecuteOptions,
  ): Promise<ExecutionSummary> {
    this.isAborted = false;
    this.journalRefused = undefined;
    // A pause asked before it stands: the run is listed, and can be paused,
    // while its checkpoint is taken and its mute assigned.
    this.pauseResolve = null;
    this.target.begin();
    // Before the first describe of the objects the run adds: every request
    // from here on is the run's.
    const requestsBefore = this.deps.requestsSent?.();

    const resolved = resolveStageConfig(options);
    // A run asked to copy files that may not is refused before it reads
    // anything: stopped at the file stage instead, its records would already
    // be in the target without the files they were cloned for.
    if (resolved.files) {
      const notAccepted = fileCopyRefusal(
        resolved.anonymization !== undefined,
        resolved.files.acceptedAsIs,
      );
      if (notAccepted) throw new ForgeFilesRefusedError(notAccepted, 'FILES_NOT_ACCEPTED');
      const unwired = this.fileCopyUnwired();
      if (unwired) throw new ForgeFilesRefusedError(unwired, 'FILES_NOT_COPYABLE');
    }
    // The roots of a clone from records, before anything else is read: a
    // query that chooses none, or more than the run takes, is refused having
    // sent the source that one statement, and nothing else.
    const roots = await this.chooseTheRoots(
      resolved,
      sourceOrgId,
      resolved.dryRun ? undefined : resolved.stream?.store,
    );
    // An owner mapping that gives records to a user the target holds inactive,
    // or holds no user of, is refused before anything is read, a simulation's
    // as a run's: the target refuses every record that user would own, and
    // the run will not give them to the user it writes as instead of the one
    // chosen. The command line and the panel ask it first, before their own
    // reads of the target; asked again here, it holds whoever calls, and says
    // only what is true by now: discovery and the caller have read.
    const ownersRefused = await ownerMapRefusalOf(
      resolved.ownerMappings,
      (soql) => this.deps.queryRecords(targetOrgId, soql),
      NOTHING_WRITTEN,
    );
    if (ownersRefused) throw ownersRefused;
    // The record types the user decided to write as others, in ids, over the
    // run's own mapping: every stage that reads the mapping reads them.
    const recordTypeRows: RecordTypeRowsOfARun = new Map();
    const decided = await this.recordTypeDecisionsOf(
      options?.decisions?.recordTypeMappings ?? [],
      sourceOrgId,
      targetOrgId,
      recordTypeRows,
    );
    // The fields left out, under the source's names whatever case they were
    // given in, before a row is read: every reader compares them exactly.
    const leftOutFields = await this.fieldExclusionsOfTheSource(
      resolved.fieldExclusions,
      graph,
      sourceOrgId,
    );
    const config: ForgeStageConfig = {
      ...resolved,
      fieldExclusions: leftOutFields.exclusions,
      ...(decided.bySource.size === 0
        ? {}
        : {
            recordTypeMappings: withRecordTypeDecisions(resolved.recordTypeMappings, decided),
            recordTypeDecisions: decided.bySource,
          }),
    };
    const simulated = config.dryRun ? new SimulatedIds() : null;
    // What the user excluded by name stays out, whether discovery reached it
    // or the run would add it: see `ExecuteOptions.excludedObjects`.
    const leftOut = config.excludedObjects;
    // The items of an order come before the catalog: they price from it too.
    const forStatuses = await this.withWhatStatusesNeed(
      withObjectsLeftOut(graph, leftOut),
      sourceOrgId,
      leftOut,
    );
    // A run of whole tables clones the tables it names, and no other.
    const whole = config.isScoped
      ? await this.withWhatItsRecordsComeWith(forStatuses.graph, sourceOrgId, leftOut)
      : forStatuses.graph;
    const runGraph = await this.withSellingModelOptions(
      await this.withTheCatalogItNeeds(whole, sourceOrgId, leftOut),
      sourceOrgId,
      leftOut,
    );
    const readRecordType = this.deps.recordTypePicklists;
    // A simulation writes nothing to keep, and its ids are its own.
    const store = config.dryRun ? undefined : config.stream?.store;
    const startedAt = new Date();
    // What a line refused would name goes nowhere: the run stops as a cancel stops it.
    store?.onRefused((why) => {
      if (this.isAborted) return;
      this.journalRefused = why;
      this.abort();
    });
    store?.beginPart(startedAt);
    store?.orgClock(targetClock(this.deps.orgTime, targetOrgId, () => this.target.gone));
    // From here on, each write says how it finds and leaves the earlier parts' records.
    await this.stamps.begin(store, this.deps, targetOrgId, options?.retried?.created);
    this.dates.begin(this.deps, targetOrgId);
    // Named in the journal before the first write, as a sample's plan is: a
    // part that takes the run up writes these roots, and reads no query again.
    if (roots && store && !roots.fromTheJournal) {
      store.nameRoots({
        objectApiName: roots.objectApiName,
        ids: [...roots.ids],
        sha256: roots.sha256,
        readAt: roots.readAt,
        ...(roots.query ? { query: roots.query } : {}),
      });
    }
    // 2 000 smaller calls until a gate that read the target's requests allows fewer.
    const splitting = limitSplitting();
    this.unreached.begin(onProgress, splitting.again, store?.callsOut, store);
    const bulk = await this.bulkTransportOf(config, targetOrgId);
    const madeUp = config.anonymization !== undefined || !config.keepContactPoints;
    const maskingKey = madeUp ? store?.maskingKey() : undefined;
    const anonymizer = config.anonymization ? anonymizerOf(this.deps, maskingKey, store) : null;
    // An upsert matches by external id: one written neutralized is drawn the
    // same from one run to the next, or the next run matches nothing.
    const contactPoints = config.keepContactPoints
      ? null
      : new ContactPointNeutralizer(maskingKey, { upsertKeys: config.upsertMode === 'auto' });
    const pricesWritten = new PricesOfTheRun();
    const state: ExecutionState = {
      ...(bulk ? { bulk } : {}),
      config,
      sourceOrgId,
      targetOrgId,
      graph: runGraph,
      onProgress,
      remapper: new IdRemapper(store),
      scopeCache: config.isScoped ? new RecordScopeCache() : null,
      scopedBuilder: config.isScoped ? new ScopedSoqlBuilder() : null,
      // An empty mapping list still means "translate": the target org shares
      // no record type, and every RecordTypeId met must be reported as such.
      recordTypeMapper: config.recordTypeMappings ? new RecordTypeMapper() : null,
      referenceDataMapper: new ReferenceDataMapper((orgId, soql) =>
        this.deps.queryRecords(orgId, soql),
      ),
      // A parent copied from outside the graph is written as the run's rows
      // are: through nothing, on a simulation.
      orphanExpander: new OrphanExpander(
        simulated
          ? simulatedWrites(
              this.deps,
              (prefix) => simulated.idFor(prefix),
              async (orgId, objectName) =>
                this.deps.describeObject
                  ? this.deps.describeObject(orgId, objectName).then(
                      (info) => info.keyPrefix,
                      () => null,
                    )
                  : null,
            )
          : this.deps,
      ),
      batchWriter: new BatchWriter(this.rowDeps, this.deps.batchStrategy, undefined, splitting),
      splitting,
      smallerCallsSaid: new Map<string, number>(),
      failedObjects: new Set<string>(),
      failedInPart: new Set<string>(),
      notWritten: new RecordsNotWritten(
        config.stream?.everything === true,
        leftByAnEarlierPart({
          resumeAfter: config.stream?.resumeAfter,
          // An email that waited for its task goes in with the second pass of them.
          turnOver: (object) =>
            state.turnsEnded.has(object) && (object !== EMAIL_MESSAGE || state.taskTurnOver),
          wasRead: (id) => state.idsRead.has(id),
          inTarget: (id) => state.remapper.get(id) !== undefined,
        }),
      ),
      heldInTheOrg: new Map<string, 'held' | ParentNotWritten>(),
      leftAside: new Map<string, Map<string, ParentNotWritten & { count: number }>>(),
      turnsEnded: new Set<string>(),
      notCreatable: new Set<string>(),
      notInTarget: new Set<string>(),
      errors: [],
      truncatedObjects: new Set<string>(),
      cappedObjects: new Set<string>(),
      fieldExclusionsUnmatched: leftOutFields.unmatched,
      pendingFkUpdates: [],
      owedToRowsWrittenBefore: [],
      deferredNodes: [],
      turnsAhead: new Set<string>(),
      waitingFor: new Map<string, ForgeGraphNode[]>(),
      readAgainUnder: new Map<string, NodeReadOnce[]>(),
      askedForRowsThatNeedThem: new Map<string, Set<string>>(),
      targetHolds: new Map<string, boolean>(),
      targetReadsRefused: new Set<string>(),
      inactiveUsers: new Set<string>(),
      writesInactiveOwners: writesInactiveOwnersOnce((soql) =>
        this.deps.queryRecords(targetOrgId, soql),
      ),
      // Read only when the run looks for the same owners in the target, and
      // then as it reads its rows: in a simulation too, which reads both orgs.
      // A run that carries ids as read looks too: a queue of another Id, or a
      // user made apart in each sandbox, went to the user it writes as.
      ...(config.owners === 'same'
        ? {
            sameOwners: new OwnersInTarget({
              source: (soql) => this.deps.queryRecords(sourceOrgId, soql),
              target: (soql) => this.deps.queryRecords(targetOrgId, soql),
              writesAs: () => this.writesAs(state),
            }),
          }
        : {}),
      ownersSent: emptyOwnersTally(),
      ownersRead: new OwnersRead(),
      ownersInactive: new Map<string, OwnersInactive>(),
      lookupsOutsideTheRun: new Map<string, Map<string, LookupOutsideTheRun>>(),
      lookupsHeldBack: new Map<string, Map<string, LookupOutsideTheRun>>(),
      parentsOutside: new Map<string, ForgeGraphNode>(),
      readAsParents: new Map<string, { count: number; neededBy: Set<string> }>(),
      idsRead: store
        ? { add: (id: string) => store.noteRead(id), has: (id: string) => store.wasRead(id) }
        : new Set<string>(),
      catalogNodes: [],
      preread: new Map<string, PrereadNode>(),
      readByObject: new Map<string, number>(),
      notSent: new Map<string, number>(),
      failedReads: new Set<string>(),
      sourceKeyPrefixes: new Map<string, string>(),
      cursors: new Map<string, NodeCursor>(),
      counted: new Map<string, number>(),
      tableRecordTypes: new Map<string, Promise<TableRecordTypes | undefined>>(),
      keyPrefixesAsked: new Set<string>(),
      readObjects: new Set(runGraph.nodes.filter((n) => n.included).map((n) => n.objectApiName)),
      writtenObjects: new Set<string>(),
      sellingModels: runGraph.nodes.some(
        (n) => n.included && n.objectApiName === SELLING_MODEL_OBJECT,
      ),
      standardPricebookId: null,
      existingRecords: [],
      lifecycles: new Map(),
      deferredStatuses: [],
      ...(store ? { store } : {}),
      secondPassInStore: false,
      statusesGiven: false,
      articles: new ArticlePublisher(),
      leftDrafts: new Set<string>(),
      statusesLookedAt: new StatusesLookedAt(),
      statusChildren: forStatuses.added,
      pastDraft: new Map<string, Map<string, string>>(),
      noStatusNeeds: new RowsNoStatusNeeds(),
      heldForExclusions: new Map<string, Map<string, HeldForExclusion>>(),
      namedByRowsHeldBack: new Map<string, HeldForExclusion>(),
      readAtItsTurn: new Map(),
      statusChildrenRead: new Map(),
      shortOfRows: new ShortOfRows((id) => state.remapper.get(id), store),
      anonymize: anonymizer?.anonymize ?? null,
      contactPoints,
      detectedPersonalFields: new Map<string, string[]>(),
      anonymizedAsWritten: new AnonymizedAsWritten(),
      ...namesOf(config.anonymization, anonymizer, contactPoints),
      privateContacts: new PrivateContacts(runGraph, this.deps, targetOrgId),
      keysAsRead: new KeysAsRead(),
      fileScope: new Map<string, string[]>(),
      fileRequests: 0,
      fileCalls: 0,
      files: null,
      fileContentFieldsLeftOut: new Map<string, Set<string>>(),
      maskedSourceFields: maskedEncryptedFields(
        viewsEncryptedDataOnce((soql) => this.deps.queryRecords(sourceOrgId, soql)),
        async (objectApiName) => ({
          fields: await this.deps.describeFields(sourceOrgId, objectApiName),
        }),
      ),
      encryptedFieldsLeftOut: new Map<string, Set<string>>(),
      fieldsNotWritten: new FieldsNotWritten(),
      recordTypePicklists: new RecordTypePicklistReads(
        readRecordType &&
          ((objectApiName, recordTypeId) =>
            readRecordType(targetOrgId, objectApiName, recordTypeId)),
        async (name) => (await this.objectInfoOf(targetOrgId, name))?.recordTypes ?? [],
      ),
      picklistChanges: new PicklistChangeTally(),
      currencyChanges: new CurrencyReplacementTally(),
      currencyChangesById: new Map<string, CurrencyChange>(),
      recordTypesGiven: new Map<string, RecordTypeTally>(),
      recordTypesUnderTheLease: new Map<string, RecordTypeAvailability[]>(),
      pricesSwappedSaid: [],
      pricesWritten,
      simulatedPrices: new SimulatedPrices(
        (soql) => this.deps.queryRecords(targetOrgId, soql),
        simulated,
        pricesWritten,
        () => this.writesAs(state),
      ),
      standardAmounts: new StandardAmounts({
        query: (soql) => this.deps.queryRecords(targetOrgId, soql),
        runningUser: () => this.writesAs(state),
      }),
      pricesKeptAsRead: new Map(),
      prices: {
        standsFor: new Map<string, string>(),
        convertedInto: new Map<string, string>(),
        written: new Map<string, string>(),
        keys: new Map<string, string>(),
      },
      readsEverythingFirst: false,
      writtenWithoutFields: new Map<string, WrittenWithoutFields>(),
      leftEmptyByFilter: new Map(),
      contactsOnTheirOwn: new Set<string>(),
      withTheirRecord: new Set<string>(),
      startedAt,
      writtenByThePlatform: new Map<string, number>(),
      personContactsOutsideTheSample: 0,
      contactSentWith: new Map<string, string>(),
      leftToThePlatform: new RowsLeftToThePlatform(undefined, whyNotInvited(config, runGraph)),
      emailsAfterTheirTask: [],
      emailTasks: new EmailTasks(
        {
          source: (soql) => this.deps.queryRecords(sourceOrgId, soql),
          target: (soql) => this.deps.queryRecords(targetOrgId, soql),
          emailFields: (org) =>
            this.deps.describeFields(org === 'source' ? sourceOrgId : targetOrgId, EMAIL_MESSAGE),
          taskFields: () => this.deps.describeFields(targetOrgId, TASK),
        },
        startedAt,
      ),
      taskTurnOver: false,
      emailsInTwoPasses: false,
      emailsLeftForTheirTask: 0,
      emailsFirstPassRan: false,
      syncedQuotesLeft: 0,
      requestsBefore,
      ...(roots ? { roots } : {}),
      readUnder: new Map<string, Set<string>>(),
      simulated,
      gaps: config.dryRun ? new SimulationGaps() : null,
      secondPass:
        simulated && new SimulatedSecondPass(targetOrgId, this.deps, options?.mutes, simulated),
      decisionsApplied: new DecisionTally(),
      mayHaveBeenWritten: new Map<string, string[]>(),
      cutShort: new Set<string>(),
      sourceRecordTypes: new Map<string, Promise<RecordTypeAvailability[]>>(),
      recordTypeRows,
      successCount: 0,
      updatedCount: 0,
      linkedCount: 0,
      linkedToCreatedCount: 0,
      wouldInsertCount: 0,
      failedCount: 0,
      skippedCount: 0,
      orphanParentsCopied: new Map<string, number>(),
      theirs: ChangedAsItWrote.heard((_, ids) => store?.keepStamps(changedAsItWroteLine(ids))),
    };
    state.notWritten.brought.readById = state.askedForRowsThatNeedThem;
    state.batchWriter.directRelations.goOnFrom(options?.retried);
    state.batchWriter.goOnFrom(config.writtenBefore, state.sourceOrgId);
    state.emailTasks.goOnFrom({
      store,
      retried: options?.retried,
      writtenBefore: config.writtenBefore,
    });
    // What the run retried wrote is in the target: its children link to it as
    // to a record the target already held, and it is none of this run's own —
    // registered without its object, no removal of this run takes it back.
    for (const [sourceId, targetId] of config.writtenBefore) {
      state.remapper.addExisting(sourceId, targetId);
    }
    // A decision the orgs' record types cannot back is not applied, and said.
    for (const { decision, reason } of decided.unresolved) {
      state.errors.push({
        objectApiName: decision.object,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: `(record type ${decision.from} → ${decision.to ?? 'the default'})`,
            messages: [`The decision was not applied: ${reason}.`],
          },
        ],
      });
    }

    this.running = state;
    try {
      return await this.runPasses(state);
    } catch (thrown: unknown) {
      // Aborted by its journal, the run says so: no person stopped it.
      const err =
        this.journalRefused !== undefined && thrown instanceof ForgeAbortedError
          ? new ForgeJournalRefusedError(this.journalRefused)
          : thrown;
      // Stopped before the task node's turn, the email node ends on its first
      // write's line, as a run stopped at that turn ends it: see
      // `writeEmailsAfterTheirTask`. Kept for the write of the emails that
      // waited for their task, that line was never said, and the node's last
      // word was a step on the way: what it wrote and what it held back went
      // unsaid. The emails that waited are never written.
      this.endBeforeTheEmailsThatWaited(
        state,
        state.emailsAfterTheirTask.length + state.emailsLeftForTheirTask,
        err instanceof ForgeAbortedError,
      );
      this.saySyncedQuotesLeft(state);
      // What the run had done before it stopped goes with the error: thrown
      // bare, an abort or a failure past the first object took the tallies
      // with it, and the run was recorded as failed with nothing written.
      // Dated by the target first: removing what it created goes by those dates.
      await this.readWrittenBetween(state);
      this.reportDraftsLeft(state);
      nameLookupsLeft(state, (owed) => isToBeSet(state, owed, this.objectPointedAt(state, owed)));
      store?.settleReads();
      keepPartialSummary(err, this.summaryOf(state));
      throw err;
    } finally {
      state.theirs.stop();
      if (this.running === state) this.running = null;
      // Whatever ended the run, the journal holds every line it was given.
      store?.settleReads();
      await store?.settleClock();
      store?.flush();
    }
  }

  /**
   * The record type decisions of a run in ids, from the record types each
   * object's describe gives in both orgs: what the run writes a source record
   * type as. An org whose describe cannot be read gives none, and a decision
   * on it is said not applied.
   */
  private async recordTypeDecisionsOf(
    decisions: readonly ForgeRecordTypeMapping[],
    sourceOrgId: string,
    targetOrgId: string,
    rows: RecordTypeRowsOfARun,
  ): Promise<ReturnType<typeof recordTypeDecisionMappings>> {
    if (decisions.length === 0) return recordTypeDecisionMappings([], []);
    const describe = this.deps.describeObject;
    // Named by their rows: a decision names a package's record type with its
    // namespace, which the describe is not relied on to give.
    const typesOf = async (
      orgId: string,
      objectApiName: string,
    ): Promise<RecordTypeAvailability[]> =>
      describe
        ? describe(orgId, objectApiName).then(
            (info) => this.namedRecordTypes(rows, orgId, info.recordTypes),
            () => [],
          )
        : [];
    const objects = [...new Set(decisions.map((decision) => decision.object))];
    const recordTypes: RecordTypesOfAnObject[] = await Promise.all(
      objects.map(async (objectApiName) => ({
        objectApiName,
        source: await typesOf(sourceOrgId, objectApiName),
        target: await typesOf(targetOrgId, objectApiName),
      })),
    );
    return recordTypeDecisionMappings(decisions, recordTypes);
  }

  /**
   * An object's record types as its describe gives them, each named by the
   * `RecordType` row of its id — `ns__Retail` for a package's — from the
   * org's record types, read once a run per org, and only for a describe
   * that holds a record type of its own. Unread, or when that read fails,
   * they keep the describe's names, as before the namespace was read.
   */
  private async namedRecordTypes(
    rows: RecordTypeRowsOfARun,
    orgId: string,
    infos: RecordTypeAvailability[],
  ): Promise<RecordTypeAvailability[]> {
    if (!infos.some((info) => !info.master)) return infos;
    let pending = rows.get(orgId);
    if (!pending) {
      pending = this.deps.queryRecords(orgId, RECORD_TYPE_NAMES_SOQL).then(
        (read) => parseNamespacedRecordTypes(read),
        () => [],
      );
      rows.set(orgId, pending);
    }
    return withRecordTypeNames(infos, await pending);
  }

  /**
   * The target's key prefix and record types of an object, the record types
   * named by their rows wherever a name will be said: in a simulation, whose
   * gaps name them, and for an object one of whose record types the running
   * user may not use — and wherever a decision names a record type of the
   * object without a namespace, which the target's names tell the org's own
   * from a package's (`targetTypesNamed`). A real run whose record types are
   * all open, and that no such decision is about, sends no read for it.
   */
  private async targetObjectInfoOf(
    state: ExecutionState,
    objectApiName: string,
  ): Promise<TargetObjectInfo | null> {
    const info = await this.objectInfoOf(state.targetOrgId, objectApiName);
    if (!info) return info;
    const said =
      state.gaps !== null ||
      info.recordTypes.some((type) => !type.available && !type.master) ||
      state.config.decisions.namesARecordTypeBare(objectApiName);
    if (!said) return info;
    return {
      ...info,
      recordTypes: await this.namedRecordTypes(
        state.recordTypeRows,
        state.targetOrgId,
        info.recordTypes,
      ),
    };
  }

  /**
   * The fields a write of an object's rows leaves out: the user's exclusions,
   * and the classic encrypted fields the source's user reads masked, lacking
   * View Encrypted Data (`maskedEncryptedFields`) — named on the run's result
   * where a row holds one the write would have sent.
   *
   * Read masked, such a field gives `***-**-1234`, and a clone wrote the mask
   * into the target as if it were the value, over the real one of a record
   * an upsert found.
   *
   * @param written - Whether the write would send a field it does not leave out.
   */
  private async withMaskedLeftOut(
    state: ExecutionState,
    objectApiName: string,
    excluded: Set<string>,
    rows: readonly Record<string, unknown>[],
    written: (field: string) => boolean,
  ): Promise<Set<string>> {
    if (rows.length === 0) return excluded;
    const masked = await state.maskedSourceFields(objectApiName).catch((): string[] => []);
    const named = masked.filter(
      (field) =>
        !excluded.has(field) &&
        written(field) &&
        rows.some((row) => row[field] !== null && row[field] !== undefined),
    );
    this.noteEncryptedLeftOut(state, objectApiName, named);
    return masked.length > 0 ? new Set([...excluded, ...masked]) : excluded;
  }

  /** Name, on the run's result, encrypted fields of an object its records went without. */
  private noteEncryptedLeftOut(
    state: ExecutionState,
    objectApiName: string,
    fields: readonly string[],
  ): void {
    if (fields.length === 0) return;
    const known = state.encryptedFieldsLeftOut.get(objectApiName) ?? new Set<string>();
    for (const field of fields) known.add(field);
    state.encryptedFieldsLeftOut.set(objectApiName, known);
  }

  /**
   * Keep, for an object whose records the run writes, the fields of `described`
   * that hold a file's content, and hand back the others: the only ones read.
   *
   * Read, such a field gives the address of its file, never the file, and a
   * clone that wrote the value back sent that address where the file's content
   * belongs — a quote's generated document is one. The files stage reads a
   * Salesforce File's version and an attachment's body from their own address;
   * every other field of the kind is left empty, and said so.
   *
   * @param writes - Whether the run writes records of the object; a field left
   *   out of an object it writes nothing of is not worth saying.
   */
  private withoutFileContent(
    state: ExecutionState,
    objectApiName: string,
    described: FieldInfo[],
    writes: boolean,
  ): FieldInfo[] {
    const leftOut = described.filter((f) => isFileContentField(f) && f.createable);
    if (writes && leftOut.length > 0) {
      const known = state.fileContentFieldsLeftOut.get(objectApiName) ?? new Set<string>();
      for (const field of leftOut) known.add(field.name);
      state.fileContentFieldsLeftOut.set(objectApiName, known);
    }
    return described.filter((f) => !isFileContentField(f));
  }

  /**
   * Read back when the target dated the run's writes: the earliest
   * `CreatedDate` of the records it created and the latest `LastModifiedDate`
   * it left on them, by the org's own clock.
   *
   * Removing the run's records goes by these, not by this machine's clock: a
   * record the org stamped after the run ended is one changed since, and a
   * clock a second behind the org's made every record the run wrote last read
   * that way. Where both orgs let the run's user set audit fields, the clone
   * wrote the source's creation and modification dates, years before the
   * run, and a removal took what was created in the target since for the
   * run's own: those records are dated by their system stamp, which no one
   * sets.
   *
   * Best effort — a read refused leaves the run undated, and the removal then
   * dates it from the records themselves and from when the run was recorded.
   * Dated by the objects it could read, the run ended before the writes it
   * could not, and a removal read those as changes made since the run.
   */
  private async readWrittenBetween(state: ExecutionState): Promise<void> {
    if (state.config.dryRun || state.writtenBetween) return;
    if (state.config.stream?.everything === true && state.store) {
      await this.readWrittenBetweenByObject(state, state.store);
      return;
    }
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    const counted = new LastModifiedCount();
    const { before } = this.ownRecords(state);
    for (const { objectApiName, sourceIds } of state.remapper.createdByObject()) {
      const ids = sourceIds.flatMap((id) => {
        const target = state.remapper.get(id);
        return target ? [target] : [];
      });
      if (ids.length === 0) continue;
      const stampOnly = await this.auditDatesCopied(state, objectApiName);
      for (const list of idLists(ids)) {
        const rows = await this.writtenDatesOf(state.targetOrgId, objectApiName, list);
        if (!rows) return;
        for (const row of rows) {
          counted.row(objectApiName, before.asFound(objectApiName, row), before.since);
          // A record whose own date is not the org's, or that keeps none, is
          // dated by its system stamp.
          const stamp = epochOf(row['SystemModstamp']);
          const dated = (field: string): number => {
            const date = stampOnly ? Number.NaN : epochOf(row[field]);
            return Number.isFinite(date) ? date : stamp;
          };
          const created = dated('CreatedDate');
          const modified = dated('LastModifiedDate');
          if (Number.isFinite(created)) first = Math.min(first, created);
          if (Number.isFinite(modified)) last = Math.max(last, modified);
        }
      }
    }
    if (Number.isFinite(first) && Number.isFinite(last)) {
      state.writtenBetween = {
        first: new Date(first).toISOString(),
        last: new Date(Math.max(first, last)).toISOString(),
        ...before.with(counted.kept.lastModified),
      };
    }
    // Who last modified them, for a removal by the journal: see `changedWhileWriting`.
    const { lastModified } = counted.kept;
    if (lastModified) state.store?.keepStamps(lastModifiedLine(lastModified));
  }

  /**
   * When the target dated the writes of a clone of the whole org: per object
   * it created records of, the earliest creation and the latest system stamp
   * of its records created since the run began — one aggregate an object,
   * where reading the dates of each record back took a read per 200 of
   * millions of them (`readWrittenBetween`). Of an object whose audit dates
   * the run may have copied (`auditDatesCopied`), by the system stamp alone,
   * which no one sets.
   *
   * By the latest stamp of any of them, never by the first and last writes
   * alone: the second pass fills in the lookups of records written long
   * before it, whose stamp is then later than the last write of their object,
   * and a removal dated by that write read them as changed since the run,
   * and kept them. The records of the object that others created or touched
   * since the run began are taken with the run's: they date it no later than
   * now, and no earlier than it began, so a record changed after the run is
   * still read so.
   *
   * An object whose dates cannot be summed — refused, or keeping neither
   * column — dates the run to now, by this machine's clock, and
   * `JOURNAL_LAST_WRITE_SLACK_MS` past it: as a removal dates a run whose
   * journal is all it has, by its last line. Undated, a removal of a run of
   * millions of records read every record by itself.
   */
  private async readWrittenBetweenByObject(
    state: ExecutionState,
    store: ForgeRunStore,
  ): Promise<void> {
    // From when it began, on the org's clock. That clock not read, from a while
    // before, as it may be behind this machine's: what the run's user wrote
    // just then, the part before it among it, is taken with the run's.
    const ahead = (await store.clockAhead()) ?? -JOURNAL_LAST_WRITE_SLACK_MS;
    const since = soqlDateTime(state.startedAt.getTime() + ahead);
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    let undated = false;
    for (const { objectApiName, created } of store.countsByObject()) {
      if (created === 0) continue;
      const object = assertSoqlIdentifier(objectApiName);
      const stampOnly = await this.auditDatesCopied(state, objectApiName);
      const statements = [
        ...(stampOnly
          ? []
          : [
              `SELECT MIN(CreatedDate) f, MAX(SystemModstamp) l FROM ${object} WHERE CreatedDate >= ${since}`,
            ]),
        `SELECT MIN(SystemModstamp) f, MAX(SystemModstamp) l FROM ${object} WHERE SystemModstamp >= ${since}`,
      ];
      let dated = false;
      for (const soql of statements) {
        try {
          const [row] = await this.deps.queryRecords(state.targetOrgId, soql);
          const from = epochOf(row?.['f']);
          const to = epochOf(row?.['l']);
          if (Number.isFinite(from)) first = Math.min(first, from);
          if (Number.isFinite(to)) last = Math.max(last, to);
          dated = true;
          break;
        } catch {
          // The next statement, or none.
        }
      }
      if (!dated) undated = true;
    }
    if (undated) {
      first = Math.min(first, state.startedAt.getTime());
      last = Math.max(last, Date.now() + JOURNAL_LAST_WRITE_SLACK_MS);
    }
    if (Number.isFinite(first) && Number.isFinite(last)) {
      state.writtenBetween = {
        first: new Date(first).toISOString(),
        last: new Date(Math.max(first, last)).toISOString(),
        ...this.ownRecords(state).before.with(),
      };
    }
  }

  /**
   * The dates of some records the run created, read by the first set of
   * {@link WRITTEN_DATE_COLUMNS} their object keeps; undefined when none could
   * be read.
   *
   * @param list - The records' ids, quoted for an `IN (…)`.
   */
  private async writtenDatesOf(
    orgId: string,
    objectApiName: string,
    list: string,
  ): Promise<Record<string, unknown>[] | undefined> {
    const object = assertSoqlIdentifier(objectApiName);
    for (const columns of WRITTEN_DATE_COLUMNS) {
      try {
        return await this.deps.queryRecords(
          orgId,
          `SELECT Id, ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`,
        );
      } catch {
        // The next set of columns, or none.
      }
    }
    return undefined;
  }

  /**
   * Whether the run may have written the source's audit dates into its
   * records of an object: both orgs let its user set them, and a clone writes
   * every field both let it write. An object either org will not describe may
   * have them too.
   */
  private async auditDatesCopied(state: ExecutionState, objectApiName: string): Promise<boolean> {
    const settable = (fields: readonly FieldInfo[]): boolean =>
      fields.some((f) => AUDIT_DATE_FIELDS.has(f.name) && f.createable);
    try {
      const [source, target] = await Promise.all([
        this.deps.describeFields(state.sourceOrgId, objectApiName),
        this.deps.describeFields(state.targetOrgId, objectApiName),
      ]);
      return settable(source) && settable(target);
    } catch {
      return true;
    }
  }

  /** The read and write passes of {@link execute}, over the state it opened. */
  private async runPasses(state: ExecutionState): Promise<ExecutionSummary> {
    const { config, graph, sourceOrgId, targetOrgId, onProgress } = state;

    if (state.scopeCache && state.roots && config.rootObjectApiName) {
      state.scopeCache.add(config.rootObjectApiName, state.roots.ids);
    } else if (state.scopeCache && config.rootRecordId && config.rootObjectApiName) {
      state.scopeCache.add(config.rootObjectApiName, [config.rootRecordId]);
    }

    const sortedNodes = sortNodesForExecution(
      graph,
      config.isScoped ? config.rootObjectApiName : undefined,
    );

    /**
     * A record-scoped run reads and writes in two separate passes.
     *
     * Reading has to start at the root and work outwards, because that is the
     * only direction in which the scope is known: an object is read through
     * the ids of something already read. Writing has to go the other way,
     * parents before children, because a lookup the platform will not let a
     * record omit cannot be filled in afterwards. Those two orders disagree
     * for any object reached only through one of its own children — a product
     * behind a price book entry behind an opportunity's line items — and one
     * pass can only satisfy one of them. Run for real against two sandboxes,
     * that disagreement is what left every line item of a cloned opportunity
     * refused for want of a price book entry that was written too late.
     *
     * A full-table run has no scope to resolve, so it keeps the single pass:
     * two would hold every row of every object in memory to no purpose —
     * unless it copies files, whose size is checked against the target's
     * storage before anything is written, which needs every record read; or
     * unless its caller is to see every row before the first is written
     * (`beforeWrite`), which a single pass that writes each object as it
     * reads it never lets it do. A single pass's one order is the one writing
     * needs.
     */
    // A run read page by page writes each object as it reads it, as a run of
    // whole tables always could: its gate is shown counts, not rows.
    const streamed = this.streamsTheRun(state);
    const twoPhase = !streamed && readsBeforeWriting(config);
    state.readsEverythingFirst = twoPhase;
    // A clone of the whole org reads its emails page by page, in two passes:
    // see `streamEmailsAfterTheirTask`.
    state.emailsInTwoPasses = streamed && config.stream?.everything === true;
    // A run that writes each object as it reads it owes its second pass to
    // the journal, when it keeps one; one that reads every node first settles
    // the pass after each node it writes, from memory.
    state.secondPassInStore = state.store !== undefined && !twoPhase;
    // Taking up a run that filled in its lookups from memory: what its earlier
    // parts owed and never filled in is owed again, with this part's own.
    if (twoPhase && state.store) {
      state.pendingFkUpdates.push(...state.store.owedLeftByEarlierParts());
    }
    // A scoped read takes its turns in this order, save a node that waits for
    // a parent still to come: see `readInTurn`.
    if (twoPhase && state.scopeCache) {
      for (const node of sortedNodes) if (node.included) state.turnsAhead.add(node.objectApiName);
    }

    // The standard price book, when the run carries prices at all. See
    // `standard-pricebook.ts`: the platform refuses a custom price for a
    // product that has no standard one, and neither describe nor graph says
    // so. Best effort — a failure here costs the ordering, not the run.
    if (graph.nodes.some((n) => isPricebookEntry(n.objectApiName))) {
      try {
        const [sourceBook, targetBook] = await Promise.all([
          this.deps.queryRecords(sourceOrgId, STANDARD_PRICEBOOK_SOQL),
          this.deps.queryRecords(targetOrgId, STANDARD_PRICEBOOK_SOQL),
        ]);
        const sourceId = sourceBook[0]?.['Id'];
        const targetId = targetBook[0]?.['Id'];
        if (typeof sourceId === 'string' && typeof targetId === 'string') {
          state.standardPricebookId = sourceId;
          // Never cloned — every org has exactly one and it cannot be
          // created. Registered so entries pointing at it remap, as a record
          // the target already held: the run did not create it.
          state.remapper.addExisting(sourceId, targetId);
          // Among the books the run has, so a standard entry found under a
          // product in scope is not filtered out as belonging to a book
          // outside the graph. Matched and never reached, it brings none of
          // its own entries: those come by product, for the prices in hand.
          state.scopeCache?.add(PRICEBOOK_OBJECT, [sourceId]);
          // Matched rather than read, and the entries in it can be written
          // all the same, so it holds them in scope like a book that is read.
          state.readObjects.add(PRICEBOOK_OBJECT);
          // With no price book node to read, it is all the run will have of
          // the object: settled as read, a required lookup at a book stays
          // held to it instead of waiting for a read that never comes.
          if (!graph.nodes.some((n) => n.included && n.objectApiName === PRICEBOOK_OBJECT)) {
            state.scopeCache?.addRead(PRICEBOOK_OBJECT, []);
          }
        }
      } catch (err) {
        state.errors.push({
          objectApiName: PRICEBOOK_ENTRY_OBJECT,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(standard price book lookup)',
              messages: [extractErrorMessage(err)],
            },
          ],
        });
      }
    }

    // Pre-flight: skip nodes the target org refuses to accept inserts on
    // (read-only system entities like Case History or audit-log variants).
    // The check is best-effort — when the dep is not provided we fall back
    // to the legacy behaviour of letting the runtime reject batch-by-batch.
    // The describes run in waves before the loop rather than one per node
    // awaited inside it, which made a large graph wait for each answer in turn
    // before the first record was written. Settled, so a describe that failed
    // is read below instead of rejecting the whole run. Abort is checked
    // between waves: nothing is written yet, but a user who hits Abort should
    // not wait for the describes of a graph that will not be executed, and the
    // node loop below turns the stop into ForgeAbortedError. A name left out of
    // the map falls through exactly as when the dep is absent.
    //
    // A dry run asks too: the check is a describe of the target, a read.
    // Without it, a dry run listed as "would be inserted" what a real run
    // refuses — run between two sandboxes, a RevenueTransactionErrorLog record
    // the real run of the same clone could not write.
    //
    // Reference data is left out: matched by name in the target, it is never
    // inserted, so whether the target takes inserts of it says nothing about
    // the run. Asked, a refusal skipped rows the run only had to find, and the
    // records pointing at them lost the link.
    const creatableChecks = new Map<string, PromiseSettledResult<boolean>>();
    const isObjectCreatable = this.deps.isObjectCreatable;
    if (isObjectCreatable) {
      const names = [
        ...new Set(
          sortedNodes
            .filter((n) => n.included && !config.referenceDataObjects.has(n.objectApiName))
            .map((n) => n.objectApiName),
        ),
      ];
      for (let i = 0; i < names.length; i += CONCURRENT_DESCRIBE_LIMIT) {
        if (this.isAborted) break;
        const wave = names.slice(i, i + CONCURRENT_DESCRIBE_LIMIT);
        const settled = await Promise.allSettled(
          wave.map(async (name) => isObjectCreatable(targetOrgId, name)),
        );
        wave.forEach((name, j) => creatableChecks.set(name, settled[j]));
      }
    }
    // An object the target does not have is no failed describe: nothing of it
    // can be written there, and the run reads none of it. Run between two
    // sandboxes, a custom object of the source missing from the target was
    // reported twice, by this check and by its write's describe, both as a
    // describe that failed, and read under the source's schema all the same.
    // Out of what the run reads, no required lookup at it holds a read back,
    // nothing waits for its turn, and nothing read before it is read again
    // under it.
    for (const [name, check] of creatableChecks) {
      if (check.status !== 'rejected' || !isNotFound(check.reason)) continue;
      state.notInTarget.add(name);
      state.readObjects.delete(name);
      state.turnsAhead.delete(name);
    }
    for (const node of graph.nodes) {
      const check = creatableChecks.get(node.objectApiName);
      if (!node.included || (check?.status === 'fulfilled' && !check.value)) continue;
      if (state.notInTarget.has(node.objectApiName)) continue;
      state.writtenObjects.add(node.objectApiName);
    }

    // Once what the target takes no record of is known: the order asks its describes.
    const runOrder = twoPhase ? sortedNodes : await this.singlePassOrder(state);
    // A sample of the whole org draws its plan, or takes one up, before its
    // gate: the gate counts the plan, and the run reads it.
    if (streamed) await this.planTheSample(state, runOrder);
    // A run read page by page holds no row before it writes the first: its
    // gate is shown what a count of each table says it will write, before
    // anything is read.
    if (streamed && config.beforeWrite) await this.countBeforeWrite(state, runOrder);
    // Its texts name people it has not read yet: their names, before it writes.
    if (!twoPhase) await state.names?.readAhead(runOrder, this.namesRead(state));

    for (const node of runOrder) {
      // Abort is checked per node, not only per batch: waitIfPaused() runs
      // between batches, so a node small enough to fit one batch never reached
      // it, and the per-node catch below swallowed every error anyway — the
      // loop advanced to the next object and kept writing after Abort.
      //
      // Throwing rather than breaking keeps abort a single signal: the caller
      // sees ForgeAbortedError whether the user hit Abort mid-batch or between
      // objects, instead of a rejection in one case and a partial summary that
      // looks like success in the other.
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }

      if (!node.included) {
        state.skippedCount++;
        onProgress({
          objectName: node.objectApiName,
          status: 'skipped',
          progress: 100,
          message: `Skipped ${node.objectApiName} (${excludedReason(node)})`,
        });
        continue;
      }

      if (state.notInTarget.has(node.objectApiName)) {
        // Of a clone from records, said once the scope says whether the run
        // holds records of it: see `reportNotInTargetOfTheScope`.
        if (state.scopeCache && node.objectApiName !== config.rootObjectApiName) {
          (state.notInTargetPutOff ??= []).push(node);
        } else {
          this.reportNotInTarget(node, state);
        }
        await this.endTurn(node.objectApiName, state);
        continue;
      }

      // What the graph says the rows cannot do without is known before they
      // are read; what their own fields say, once `readNode` has them.
      if (await this.skipForFailedParent(node, state)) {
        await this.endTurn(node.objectApiName, state);
        continue;
      }

      const creatableCheck = creatableChecks.get(node.objectApiName);
      if (creatableCheck) {
        if (creatableCheck.status === 'fulfilled') {
          // Still read, for whether the clone holds a record of it: see
          // `reportNotCreatable`.
          if (!creatableCheck.value) state.notCreatable.add(node.objectApiName);
        } else {
          const err: unknown = creatableCheck.reason;
          // Surface as a per-object error instead of silently dropping —
          // the user gets a clear hint when auth dropped or describe blocked.
          state.errors.push({
            objectApiName: node.objectApiName,
            stage: 'scope',
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: '(target describe failed)',
                messages: [
                  `isObjectCreatable check failed: ${err instanceof Error ? err.message : String(err)}`,
                ],
              },
            ],
          });
        }
      }

      if (twoPhase) {
        await this.readInTurn(node, state);
      } else if (streamed && this.streamsNode(node, state)) {
        await this.streamNode(node, state);
        state.turnsEnded.add(node.objectApiName);
        // The tasks of a clone of the whole org are read page by page too:
        // the emails on a case go in after their turn.
        if (node.objectApiName === TASK) await this.writeEmailsAfterTheirTask(state);
      } else {
        if (await this.readNode(node, state, false, true)) await this.writeNode(node, state);
        this.target.stopIfGone();
        state.turnsEnded.add(node.objectApiName);
        // The emails that wait for the task each names go in once the task
        // node has had its turn: see `writeEmailsAfterTheirTask`.
        if (node.objectApiName === TASK) await this.writeEmailsAfterTheirTask(state);
        // And the contacts the platform wrote with the person accounts are
        // known once the accounts have had theirs.
        if (node.objectApiName === ACCOUNT) await this.mapContactsOfPersonAccounts(state);
        this.releaseRows(state, node.objectApiName);
      }
    }

    // A node can be an ancestor whose IDs are only knowable from a
    // descendant — an Opportunity's price book entry is reached through its
    // line items, not the other way round — and the execution order puts
    // parents first, so its turn came before anything could say which rows
    // it needed. Asked once more now that the pass has filled the cache, it
    // answers; asked and still out of scope, it reports as it always did.
    // One retry, not a loop: a second unscoped verdict means nothing read in
    // this run refers to the object at all.
    //
    // The catalog — its nodes put off and those read at their turn alike — is
    // read after the other nodes put off that can name its rows, and before
    // those its rows name: see `sortNodesAskedAgain`.
    const deferred = sortNodesAskedAgain(
      state.deferredNodes.splice(0, state.deferredNodes.length),
      state.catalogNodes,
      followedEdges(graph),
    );
    const lastOfTheCatalog = deferred
      .map((node) => CATALOG_OBJECTS.has(node.objectApiName))
      .lastIndexOf(true);
    for (const [index, node] of deferred.entries()) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      // The retry does not relax the rule the first pass applied: a node a
      // failed parent cannot be written without is still skipped, or the run
      // writes children of records that were never created.
      if (await this.skipForFailedParent(node, state)) continue;
      if (twoPhase) {
        // A row of the catalog that only rows held back name is not read:
        // what held them back is known before the catalog's read.
        if (state.scopeCache && CATALOG_OBJECTS.has(node.objectApiName)) {
          this.holdBackWhatHeldRowsCost(state);
          this.leaveOutWhatOnlyRowsHeldBackName(state, node.objectApiName);
        }
        await this.readNode(node, state, false, false);
        // What was read before it under the ids of it met so far, read again
        // under its rows: see `readUnderWhatWaited`.
        await this.readUnderWhatWaited(
          node.objectApiName,
          state,
          lastOfTheCatalog >= 0 && index > lastOfTheCatalog
            ? 'after the catalog'
            : 'before the catalog',
        );
      } else if (await this.readNode(node, state, false, true)) {
        await this.writeNode(node, state);
        this.target.stopIfGone();
        state.turnsEnded.add(node.objectApiName);
        this.releaseRows(state, node.objectApiName);
      }
    }

    // What the records read after the catalog named of it, read by id — and
    // what its rows read then name, read by the nodes read after it once more.
    await this.readCatalogAgain(
      state,
      lastOfTheCatalog < 0 ? [] : deferred.slice(lastOfTheCatalog + 1),
    );
    await this.reportNotInTargetOfTheScope(state);
    // The catalog's rows are read again no more: a clone of the whole org
    // lets them go with the rest.
    for (const objectApiName of [...state.preread.keys()]) {
      this.releaseRows(state, objectApiName, true);
    }

    // Every row is read: what was read before a row it cannot be written
    // without was held back is held back with it, and a row of the catalog
    // that only rows held back name, once they are, with what hangs from it.
    if (twoPhase) {
      do {
        this.holdBackWhatHeldRowsCost(state);
      } while (this.holdBackWhatOnlyRowsHeldBackName(state));
      // Then what the rows kept cannot be written without and no node of the
      // graph holds, read by id with nothing under it, and what that holds
      // back in turn: see `readParentsOutsideTheGraph`.
      if (await this.readParentsOutsideTheGraph(state)) {
        do {
          this.holdBackWhatHeldRowsCost(state);
        } while (this.holdBackWhatOnlyRowsHeldBackName(state));
      }
    }

    state.ownersRead.end(state);
    state.errors.push(...state.noStatusNeeds.notes(state.statusChildren, state.graph));
    await sayWhatFiltersLeftOut(state, this.deps, (object) => this.readsArchived(state, object));
    if (twoPhase) {
      await sayWhatIsLeftOut(state, this.deps.countRecords);
      await sayWhatIsPastTheGraph(state, this.deps);
      // Before a record of theirs is anonymized: see `ForgeRunAnonymization.meet`.
      await config.anonymization?.meet?.(objectsRead(state.preread));
      // Whom its texts may name: those it read, and those they point at.
      await state.names?.takeRead(state.preread, this.namesRead(state));
    }
    // What the read of a clone from records sent, once every row is read:
    // what its bound on requests to the source weighed (`reads.source`).
    const requestsRead = this.deps.requestsSent?.();
    if (state.roots && requestsRead !== undefined && state.requestsBefore !== undefined) {
      state.readRequests = requestsRead - state.requestsBefore;
    }

    // The files of what was read, chosen and measured while nothing is
    // written yet: a run whose files do not fit in the target stops here. A
    // clone of the whole org holds no record by then: its files were summed
    // at its gate, and are found from the files once the records are written.
    const everything = config.stream?.everything === true;
    const filesToCopy = config.files && !everything ? await this.prepareFiles(state) : [];

    // Every row the run writes is in hand, and none is written: the caller
    // sees them all before the first goes, and what it throws stops the run
    // here. A run whose dry run said 37 records wrote 34 216 into a sandbox,
    // with nothing between its reads and its writes to look at how many.
    if (twoPhase && config.beforeWrite) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      // The prices the write may read besides those in hand, counted with
      // them: see `pricesTheGateCounts`.
      const pricesForLines = await this.pricesTheGateCounts(state);
      const capped = cappedObjectsOf(state).cappedObjects;
      const targetOf = (name: string): NonNullable<PrereadNode['targetSetsPending']> =>
        state.preread.get(name)?.targetSetsPending ??
        settledTargetFieldSets(this.deps.describeFields, state.targetOrgId, name);
      const counted = await this.withoutWhatTheTargetHoldsByValue(
        state,
        await this.withoutWhatThePlatformWrites(
          state,
          await Promise.all(
            [...state.preread].map(([objectApiName, read]) =>
              this.toWriteAtTheGate(
                state,
                objectApiName,
                read,
                isPricebookEntry(objectApiName) ? pricesForLines : 0,
              ),
            ),
          ),
        ),
      );
      const objects = await relationsAtTheGate(counted, state, targetOf, this.deps);
      const typeReads = await this.recordTypeRequests(state, objects);
      // Read before the gate prices the run, the read of why the target will
      // take none of some fields' values is among what it counts as sent.
      await state.fieldsNotWritten.beforeTheGate(
        objects,
        {
          sourceOf: (name) => state.preread.get(name)?.createableSet,
          targetOf,
          choices: config,
        },
        definitionsOfOrg(this.deps.queryTooling, state.targetOrgId),
      );
      const told = await this.toldAtTheGate(state, objects);
      const left = await this.leftToFinishOf(state, told);
      const writeReads =
        (await this.writeReadsOf(state, told, typeReads.readBack)) +
        left.requests +
        this.dates.readsAtMost([...told, ...left.calls]);
      const answer = await config.beforeWrite({
        objects: told,
        ...(capped ? { capped } : {}),
        ...typeReads,
        ...(writeReads > 0 ? { writeReads } : {}),
        ...(state.fileRequests > 0 ? { fileRequests: state.fileRequests } : {}),
        ...(state.roots ? { roots: boundaryRootsOf(state.roots) } : {}),
        dryRun: config.dryRun,
      });
      await this.afterTheGate(state, answer, objects);
    }

    // The write pass. Every row is in hand, so the order is free to be the
    // one writing needs: parents first, the root no longer pulled to the
    // front because nothing is being scoped any more — and the catalog in the
    // order the platform takes it, which the fields read say more about than
    // the graph does. A simulation goes through it too, with a writer that
    // writes nothing: stopped before it, a dry run said "would be inserted" of
    // rows the write stage holds back, cleans or changes.
    if (twoPhase) {
      for (const node of await this.writeOrderOf(state)) {
        if (this.isAborted) {
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        // Nodes excluded, out of scope or resolved as reference data left
        // nothing to write and have already reported.
        const read = state.preread.get(node.objectApiName);
        if (!read) continue;
        // Parents failed while being written are known only now, and the
        // rows read of the node are known too.
        if (await this.skipForFailedParent(node, state, read.fieldInfos, read.records)) continue;
        await this.writeNode(node, state);
        this.target.stopIfGone();
        if (node.objectApiName === TASK) await this.writeEmailsAfterTheirTask(state);
        if (node.objectApiName === ACCOUNT) await this.mapContactsOfPersonAccounts(state);
        state.pendingFkUpdates.push(...this.owedNowWritten(state));
        await state.secondPass?.settle(state);

        // Settle what this node's write has just made resolvable, before the
        // next one reads it. An opportunity's price book is nullified at
        // insert, and its line items are refused for want of it — waiting
        // until the end of the run is waiting until after they were written.
        if (state.pendingFkUpdates.length > 0 && !config.dryRun) {
          const stillPending: PendingFkUpdate[] = [];
          const settled = await patchCycleFkUpdates({
            pendingFkUpdates: state.pendingFkUpdates.splice(0, state.pendingFkUpdates.length),
            remapper: state.remapper,
            updateRecords: this.deps.updateRecords,
            targetOrgId,
            enabled: true,
            onProgress,
            deferUnresolved: true,
            stillPending,
            stopped: () => this.isAborted,
            targetGone: () => this.target.gone,
            splitting: state.splitting,
            ...this.bulkUpdatesOf(state),
            onPatched: this.patchedInTheJournal(state),
            onAnswered: () => state.store?.flush(),
            ...this.toldOfRefusedLookups(state),
            ...this.secondPassOfTheSample(state),
          });
          if (settled) state.errors.push(settled);
          state.pendingFkUpdates.push(...stillPending);
        }
      }
    }

    // Emails still waiting for the task each names — the task node skipped,
    // or never reached — go in with what the run could give them.
    await this.writeEmailsAfterTheirTask(state);

    // Pass 2 — patch nullified cycle FKs whose targets are now cloned, and the
    // lookups of rows the run retried wrote at records this run wrote. Those
    // at a record outside the clone are said, never owed: see
    // `sayLookupsOutsideTheClone`.
    state.pendingFkUpdates.push(...this.owedNowWritten(state));
    await state.secondPass?.end(
      state,
      onProgress,
      (owed) => this.keepLookupsInTheClone(state, owed, new Map()),
      this.toldOfRefusedLookups(state).leftOut,
    );
    const pass2Error = state.secondPassInStore
      ? await this.secondPassFromTheJournal(state)
      : await patchCycleFkUpdates({
          pendingFkUpdates: await this.notFilledInSince(
            state,
            await this.sayLookupsOutsideTheClone(state, state.pendingFkUpdates),
          ),
          remapper: state.remapper,
          updateRecords: this.deps.updateRecords,
          targetOrgId,
          enabled: !config.dryRun,
          onProgress,
          stopped: () => this.isAborted,
          targetGone: () => this.target.gone,
          splitting: state.splitting,
          ...this.bulkUpdatesOf(state),
          onPatched: this.patchedInTheJournal(state),
          onAnswered: () => state.store?.flush(),
          ...this.toldOfRefusedLookups(state),
          ...this.secondPassOfTheSample(state),
        });
    if (pass2Error) {
      state.errors.push(pass2Error);
    }
    // Stopped during the pass, or during the settle of the last node: the run
    // ends cancelled, with what the pass filled and what it left.
    if (this.isAborted) {
      throw new ForgeAbortedError(
        'Forge execution was aborted by user request. Remaining objects were not processed.',
      );
    }
    this.target.stopIfUnreached();

    // The relations left to the platform are made by now: linked, and given what they lack.
    const relations = state.privateContacts.onceTheirAccountIsGiven(state);
    if (relations) await this.streamNode(relations.node, state, relations.pass);

    // Files come after the records they hang on: a file is published on the
    // record the run created, and there is nothing to publish it on before.
    if (filesToCopy.length > 0 && !config.dryRun) {
      await this.writeFiles(state, filesToCopy);
    } else if (everything && config.files && !config.dryRun) {
      await this.copyFilesOfTheOrg(state, config.files.maxFileBytes);
    }

    this.target.stopIfUnreached();

    // Statuses come back last, once everything the records carry is written —
    // save those the user's exclusions leave no rows under, which stay drafts.
    this.reportDraftsExclusionsLeave(state);
    await this.restoreStatuses(state);
    this.target.stopIfUnreached();

    const { publishArticle } = this.deps;
    await state.articles.publish(state, { ...this.statusOrg(state), publishArticle });
    this.target.stopIfUnreached();

    // The last write is through: the bypass the gate's lease holds is held no
    // longer, and what follows only reads.
    await this.giveTheLeaseBack(state);

    const orphanExpansionError = state.orphanExpander.buildErrorReport();
    if (orphanExpansionError) {
      state.errors.push(orphanExpansionError);
    }
    this.saySyncedQuotesLeft(state);

    // Every write is done: the target's dates of them are final, and so are
    // the record types it gave the records sent without one.
    await this.readWrittenBetween(state);
    await this.readBackRecordTypes(state);
    // What the gate did not read of why the target took none of some fields.
    await state.fieldsNotWritten.classify(
      definitionsOfOrg(this.deps.queryTooling, state.targetOrgId),
    );
    return this.summaryOf(state);
  }

  /**
   * Keep what the gate's answer asks of the write before its first record:
   * the smaller calls it allows the run, from the target's requests it read;
   * the lease it took, given back once the last write is through
   * (`giveTheLeaseBack`), and, when the lease assigned a permission set, the
   * record types of the objects written read again (`readAgainUnderTheLease`).
   */
  private async afterTheGate(
    state: ExecutionState,
    answer: ForgeWriteGateAnswer | void,
    objects: ForgeWriteBoundary['objects'],
  ): Promise<void> {
    const allowed = answer ? answer.splitAllowance : undefined;
    if (allowed !== undefined) state.splitting.allowance.limitTo(allowed);
    state.batchWriter.ruledRows.keep((answer && answer.ruledRows) || 0);
    const lease = answer ? answer.lease : undefined;
    if (!lease) return;
    state.lease = lease;
    if (lease.assigned > 0) await this.readAgainUnderTheLease(state, objects);
  }

  /**
   * Read again from the target the record types of the objects the run
   * writes whose records may go without one, once the mute's lease assigned a
   * permission set: a set may open a record type to the user the run writes
   * as, and a record created without one then gets another. On a scratch org,
   * a describe read just after an assignment already said what it opened, and
   * one asked only if modified since a time before it answered in full.
   *
   * Only what the run says of the type given reads them. What the gate held
   * back for a record type closed to that user stays held back, as the gate
   * said it would: written, the rows past what it was shown.
   */
  private async readAgainUnderTheLease(
    state: ExecutionState,
    objects: ForgeWriteBoundary['objects'],
  ): Promise<void> {
    const again = this.deps.describeObjectAgain;
    if (!again) return;
    const read = await Promise.all(
      objects.map(async ({ objectApiName, rows, counted }) => {
        if (!(await this.mayGoWithoutRecordType(state, objectApiName, rows, counted))) return [];
        try {
          const info = await again(state.targetOrgId, objectApiName);
          return [[objectApiName, info.recordTypes] as const];
        } catch {
          // Unread, the run says what the describe it holds gives, and reads
          // back what the target gave all the same.
          return [];
        }
      }),
    );
    for (const [objectApiName, recordTypes] of read.flat()) {
      state.recordTypesUnderTheLease.set(objectApiName, recordTypes);
    }
  }

  /**
   * Whether rows of an object the run is about to write may go in without a
   * record type into a target that has one besides Master for it: of rows in
   * hand, one on Master in the source, one a decision sends to the default,
   * or any when the run writes no `RecordTypeId` for the object; of an object
   * counted rather than read, any. Read from the describe the run holds.
   */
  private async mayGoWithoutRecordType(
    state: ExecutionState,
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    counted: ForgeCountedObject | undefined,
  ): Promise<boolean> {
    if (rows.length === 0 && (counted?.rows ?? 0) === 0) return false;
    const target = await this.objectInfoOf(state.targetOrgId, objectApiName);
    if (!target?.recordTypes.some((type) => !type.master)) return false;
    if (rows.length === 0) return true;
    const { config } = state;
    const written =
      state.preread.get(objectApiName)?.createableSet.has('RecordTypeId') === true &&
      !(config.fieldExclusions[objectApiName] ?? []).includes('RecordTypeId') &&
      config.fieldMappings[objectApiName]?.['RecordTypeId'] === undefined;
    return (
      !written ||
      rows.some((row) => {
        const read = row['RecordTypeId'];
        return (
          typeof read !== 'string' ||
          namesMasterRecordType(read) ||
          config.recordTypeDecisions.get(read)?.to === null
        );
      })
    );
  }

  /**
   * The requests the run will send once its writes are through to read back
   * the record types the target gave (`ForgeWriteBoundary.readBack`): one an
   * object whose rows may go without one (`mayGoWithoutRecordType`), and the
   * read of the record types' names when the run has not read them yet. And
   * the describes of the same objects a mute's lease has it read again.
   */
  private async recordTypeRequests(
    state: ExecutionState,
    objects: ForgeWriteBoundary['objects'],
  ): Promise<Pick<ForgeWriteBoundary, 'readBack' | 'typesReadAgain'>> {
    const may = await Promise.all(
      objects.map(({ objectApiName, rows, counted }) =>
        this.mayGoWithoutRecordType(state, objectApiName, rows, counted),
      ),
    );
    const reads = may.filter(Boolean).length;
    // A dry run reads the names to say what the target would give, where its
    // run reads them once its writes are through: counted as the run's.
    const named = state.recordTypeRows.has(state.targetOrgId) && !state.config.dryRun;
    if (reads === 0) return {};
    return {
      readBack: named ? reads : reads + 1,
      ...(this.deps.describeObjectAgain ? { typesReadAgain: reads } : {}),
    };
  }

  /** The requests the write of `objects` sends the target beside their rows (`ForgeWriteBoundary.writeReads`). */
  private writeReadsOf(
    state: ExecutionState,
    objects: ForgeWriteBoundary['objects'],
    readBack = 0,
  ): Promise<number> {
    const { config, targetOrgId } = state;
    return readsOfTheWrite(objects, state, {
      describe: this.deps.describeFields,
      recordTypesOf: async (name) => (await state.recordTypePicklists.typesOf?.(name)) ?? [],
      // `readBack` counts the names it reads; read already, they are read no more.
      namesUnread: readBack === 0 && (config.dryRun || !state.recordTypeRows.has(targetOrgId)),
      clock: this.deps.orgTime !== undefined && (config.dryRun || state.store !== undefined),
      outsideTheRun: (name) => this.isOutsideTheRun(state, name),
      readOf: (name) => this.readOf(state, name),
      neverCopied: (name) => neverCopiedIn(state, name),
      objectOf: (id, candidates) => this.objectOfSourceId(state, id, candidates),
    });
  }

  /** What a run that takes one up, or retries one, sends the target to finish what that one left. */
  private leftToFinishOf(
    state: ExecutionState,
    objects: ForgeWriteBoundary['objects'],
    wholeOrg?: WholeOrgSent,
  ): Promise<LeftToFinish> {
    const { describeFields, orgTime, publishArticle } = this.deps;
    const { stream } = state.config;
    return requestsLeftToFinish(state, objects, {
      stamps: this.stamps,
      targetSetsOf: (name) =>
        state.preread.get(name)?.targetSetsPending ??
        settledTargetFieldSets(describeFields, state.targetOrgId, name),
      fieldsOf: (name) => describeFields(state.sourceOrgId, name).catch(() => []),
      filledInByNone: (owed) => leavesTheSyncedQuote(state, owed),
      articles: () => (publishArticle ? articlesLeftToPublish(state) : new Map()),
      clock: orgTime !== undefined && (state.config.dryRun || state.store !== undefined),
      names: () => this.namesOfTheCopies(state),
      rowsAPage: stream?.writeWindow ?? stream?.pageSize,
      owedAPage: stream?.secondPassPageSize ?? SECOND_PASS_PAGE,
      ...(wholeOrg ? { wholeOrg } : {}),
    });
  }

  /**
   * The requests to the target that read what the copies the run before wrote
   * are named: past its gate, of a run that writes as it reads.
   */
  private async namesOfTheCopies(state: ExecutionState): Promise<number> {
    if (!state.names || state.readsEverythingFirst) return 0;
    const run = this.namesRead(state);
    let requests = 0;
    for (const node of state.graph.nodes) {
      const written = await this.writtenBeforeOf(state, node, undefined);
      const read = state.counted.get(node.objectApiName) ?? 0;
      requests += await requestsForTheNamesOfCopies(node.objectApiName, { written, read }, run);
    }
    return requests;
  }

  /**
   * Give back the lease the gate took, once the run's last write is through.
   * A lease never throws as it is given back; should one, the run's writes
   * stand, and whoever took it gives it back again and says what it left.
   */
  private async giveTheLeaseBack(state: ExecutionState): Promise<void> {
    const lease = state.lease;
    if (!lease) return;
    state.lease = undefined;
    try {
      await lease.giveBack();
    } catch (err: unknown) {
      logger.warn(
        `[forge] the mute's lease was not given back as the writes ended: ${extractErrorMessage(err)}`,
      );
    }
  }

  /**
   * Read back, once the writes are through and the lease given back, the
   * record types the target gave the records the run created without one:
   * one request an object, of its first records. A read that fails is said
   * in the org's words, and fails nothing: the records are in. A simulation
   * reads none back: it created nothing.
   */
  private async readBackRecordTypes(state: ExecutionState): Promise<void> {
    if (state.simulated) return;
    await Promise.all(
      [...state.recordTypesGiven].map(async ([objectApiName, tally]) => {
        if (tally.ids.length === 0) return;
        try {
          const rows = await this.deps.queryRecords(
            state.targetOrgId,
            recordTypeReadBackSoql(objectApiName, tally.ids),
          );
          tally.readBack = recordTypesReadBack(rows, tally.types);
        } catch (err: unknown) {
          tally.readBack = { read: 0, types: [], unread: extractErrorMessage(err) };
        }
      }),
    );
  }

  /**
   * What counts, as an object's rows are written, the records created without
   * a record type — or, by a simulation, that would be —: undefined when the
   * target has no type besides Master for the object, and nothing is said.
   * The type the target gives them is predicted from its describe, read again
   * under the lease when the lease assigned a permission set
   * (`readAgainUnderTheLease`); a real run reads back what it gave.
   *
   * @param held - The target's describe of the object, as the run holds it.
   * @param recordTypeWritten - Whether the write sends `RecordTypeId` for the object at all.
   */
  private async recordTypeCounter(
    state: ExecutionState,
    objectApiName: string,
    held: TargetObjectInfo | null,
    recordTypeWritten: boolean,
  ): Promise<((built: CleanedRecord | undefined, targetId?: string) => void) | undefined> {
    const infos = state.recordTypesUnderTheLease.get(objectApiName) ?? held?.recordTypes ?? [];
    if (!infos.some((type) => !type.master)) return undefined;
    const types = await this.namedRecordTypes(state.recordTypeRows, state.targetOrgId, infos);
    const predicted = predictedRecordTypeOf(recordTypeGivenOf(types));
    const decisions = state.config.recordTypeDecisions;
    return (built, targetId) => {
      let tally = state.recordTypesGiven.get(objectApiName);
      if (!tally) {
        tally = { rows: 0, why: {}, ...(predicted ? { predicted } : {}), types, ids: [] };
        state.recordTypesGiven.set(objectApiName, tally);
      }
      const why = withoutRecordTypeWhy(built, recordTypeWritten, decisions);
      tally.rows++;
      tally.why[why] = (tally.why[why] ?? 0) + 1;
      if (targetId !== undefined && tally.ids.length < RECORD_TYPE_READ_BACK_IDS) {
        tally.ids.push(targetId);
      }
    };
  }

  /**
   * Whether the run is read and written page by page: asked to be, of whole
   * tables, copying no file, with no email in its graph. A run read from a
   * record reads what the record reaches and writes once every node is read;
   * one that copies files measures them all before it writes; an email on a
   * case waits for the task it names, held until the tasks are written, and
   * takes its own size of storage, which no count says. One that upserts
   * judges an object's keys on all its rows before its first page, by them
   * alone: see `keysOfTheTable`.
   *
   * A clone of the whole org (`stream.everything`) is read page by page
   * whatever it holds: read whole, its emails and its files would be held to
   * the end of the run. Its emails go in two passes
   * (`streamEmailsAfterTheirTask`), its files are found once its records are
   * written (`copyFilesOfTheOrg`), and its gate is shown counts.
   */
  private streamsTheRun(state: ExecutionState): boolean {
    const { config, graph } = state;
    if (config.stream === undefined || config.isScoped) return false;
    if (config.stream.everything === true) return true;
    return (
      config.files === undefined &&
      !graph.nodes.some((n) => n.included && n.objectApiName === EMAIL_MESSAGE)
    );
  }

  /**
   * Of a run read page by page that upserts, the external ids an object's
   * pages may match by: each createable one whose value, as the rows go with
   * it — another field's, where one is mapped there (`keysByValueSent`) —,
   * every row the run reads of the object holds, none twice. Read before the
   * first page, the id and those
   * fields alone, in the order of the ids, under the object's filter, from
   * the first row, as far as the run reads: the rows of a run it resumes are
   * judged with its own, so the key is the one that run matched by. A run read
   * whole picks its key on every row it writes of the object at once; page by
   * page, a key unique on each page could repeat across two, and the second
   * upsert wrote over the record the first had created. The read holds the
   * values of the keys still in the running, never the rows.
   *
   * A simulation reads them too, from the source alone: judged on each page,
   * its dry run said upserted rows its run inserted (`wouldBeWrittenRows`).
   * None when the run does not upsert, or the read fails: every page is then
   * inserted, as when no key is unique.
   */
  private async keysOfTheTable(
    state: ExecutionState,
    node: ForgeGraphNode,
    cursor: NodeCursor,
  ): Promise<TableUpsertKeys | undefined> {
    const { config, sourceOrgId } = state;
    if (config.upsertMode !== 'auto' || !this.deps.upsertRecords) return undefined;
    const object = node.objectApiName;
    const keys: TableUpsertKeys = { unique: new Set(), sent: new Set() };
    try {
      cursor.described ??= await this.deps.describeFields(sourceOrgId, object);
      const candidates = keysByValueSent(cursor.described, {
        excluded: new Set(config.fieldExclusions[object] ?? []),
        renamed: config.fieldMappings[object] ?? {},
      });
      if (candidates.length === 0) return keys;
      const idField = cursor.described.find((f) => f.name === 'Id');
      const query = buildNodeQuery({
        node,
        edges: state.graph.edges,
        fieldInfos: [...(idField ? [idField] : []), ...new Set(candidates.map(({ from }) => from))],
        scopedBuilder: null,
        scopeCache: null,
        extraWhere: this.filterOf(state, object),
        maxRecordsPerObject: this.readBound(state, node),
        inIdOrder: {},
      });
      if (query.kind !== 'query' || query.statements.length !== 1) return keys;
      const most = query.limit ?? Infinity;
      /** Per key still in the running, the field its rows' values are read from, and those met. */
      const met = new Map(
        candidates.map(({ name, from }) => [name, { from: from.name, values: new Set<string>() }]),
      );
      let read = 0;
      const pages = pagesOfStatement(
        this.deps,
        sourceOrgId,
        query.statements[0],
        config.stream?.pageSize,
        undefined,
        this.readOptionsOf(state, object),
      );
      try {
        for await (const page of pages) {
          for (const row of page) {
            if (read >= most) break;
            read++;
            for (const [name, { from, values }] of met) {
              const value = upsertKeyValue(row[from]);
              if (value === undefined || values.has(value)) {
                met.delete(name);
              } else {
                values.add(value);
              }
            }
          }
          if (read >= most || met.size === 0 || this.isAborted) break;
        }
      } finally {
        await pages.return(undefined);
      }
      return { unique: new Set(met.keys()), sent: keys.sent };
    } catch (err) {
      logger.warn(
        `[forge] upsert: the external ids of ${object} could not be read — inserting it: ` +
          extractErrorMessage(err),
      );
      return keys;
    }
  }

  /**
   * Whether a node of a run read page by page is itself read so: not the
   * catalog, whose prices go in two rounds, the standard ones first, one per
   * product and book, which the rows of every page decide together; not the
   * tasks, which the platform writes with the emails; not an object mapped by
   * name. Those are read whole, within the run, as before.
   *
   * A clone of the whole org reads its tasks page by page as well: an org
   * holds millions of them. Each page asks which of its tasks the platform
   * wrote with the run's emails, and only sends the others (`EmailTasks`).
   */
  private streamsNode(node: ForgeGraphNode, state: ExecutionState): boolean {
    const object = node.objectApiName;
    return (
      !CATALOG_OBJECTS.has(object) &&
      !isPricebookEntry(object) &&
      (object !== TASK || state.config.stream?.everything === true) &&
      !state.config.referenceDataObjects.has(object)
    );
  }

  /**
   * Let go of the rows of `objectApiName` a clone of the whole org has
   * written: its read keeps what the write of a next page, a second pass and
   * the end of the run read of it — the fields described, those the target
   * takes, its describe of the target — and none of the rows. Kept, the last
   * page of each object, or each object read whole, stayed in memory to the
   * end of the run: some two thousand objects of up to ten thousand rows.
   *
   * The catalog keeps its rows until it is read again no more
   * (`readCatalogAgain`), and is let go then (`catalogToo`). Any other run
   * keeps its rows, as before: a run read whole reads them again at its end.
   */
  private releaseRows(state: ExecutionState, objectApiName: string, catalogToo = false): void {
    if (state.config.stream?.everything !== true) return;
    if (!catalogToo && (CATALOG_OBJECTS.has(objectApiName) || isPricebookEntry(objectApiName))) {
      return;
    }
    const read = state.preread.get(objectApiName);
    if (!read || read.records.length === 0) return;
    state.preread.set(objectApiName, { ...read, records: [] });
  }

  /**
   * Whether a run reads `objectApiName` with its archived rows: a task or an
   * event, which an org archives a year after it is done, and `query` then no
   * longer answers. Read and counted through `queryAll` (`ReadOptions.all`),
   * the deleted rows left out by the statement (`filterOf`). A clone of the
   * whole org has no other read of them; any other run whose deps have no
   * cursor reads what `query` answers.
   */
  private readsArchived(state: ExecutionState, objectApiName: string): boolean {
    if (!ARCHIVED_ACTIVITIES.has(objectApiName)) return false;
    return state.config.stream?.everything === true || this.deps.queryPages !== undefined;
  }

  /**
   * The `WHERE` of what the run reads of `objectApiName`, without the
   * parentheses: the object's filter, and, of an object read with its
   * archived rows (`readsArchived`), `IsDeleted = false` — `queryAll` answers
   * the recycle bin's rows too, which no copy writes. Undefined for none.
   */
  private filterOf(state: ExecutionState, objectApiName: string): string | undefined {
    const filter = state.config.objectSoqlFilters?.[objectApiName];
    if (!this.readsArchived(state, objectApiName)) return filter;
    return filter ? `(${filter}) AND IsDeleted = false` : 'IsDeleted = false';
  }

  /** How a statement of `objectApiName` is read: through `queryAll` when `readsArchived`. */
  private readOptionsOf(state: ExecutionState, objectApiName: string): ReadOptions | undefined {
    return this.readsArchived(state, objectApiName) ? { all: true } : undefined;
  }

  /**
   * Every row of `soql`, a statement of `objectApiName` on the source, at
   * once: through `queryRecords`, but of an object read with its archived rows
   * (`readsArchived`), whose pages are read through the cursor's `queryAll`
   * and gathered here — `queryRecords` has no `queryAll`, and the archived
   * rows a count or a read of the record types left out were then met only
   * on the pages, past the judgement made before the first of them. Deps
   * with no cursor have no read of the archived rows: the read fails, as
   * `pagesOfStatement` refuses one, and the caller does without it.
   *
   * @param onTruncated - See `ForgeExecutorDeps.queryRecords`: no bound cuts
   *   a read through the cursor short but the statement's own `LIMIT`.
   */
  private async readWholeOf(
    state: ExecutionState,
    objectApiName: string,
    soql: string,
    onTruncated?: () => void,
  ): Promise<Record<string, unknown>[]> {
    const options = this.readOptionsOf(state, objectApiName);
    if (!options) return this.deps.queryRecords(state.sourceOrgId, soql, onTruncated);
    const rows: Record<string, unknown>[] = [];
    const pages = pagesOfStatement(
      this.deps,
      state.sourceOrgId,
      soql,
      undefined,
      undefined,
      options,
    );
    for await (const page of pages) {
      for (const row of page) rows.push(row);
    }
    return rows;
  }

  /**
   * The most rows of a node a run read page by page reads: the cap on each
   * object, and the ceiling of a node it reads so. Undefined for no bound.
   */
  private readBound(state: ExecutionState, node: ForgeGraphNode): number | undefined {
    // An object of a sample's plan reads the plan's ids, which bound it.
    if (state.sample?.drawn.has(node.objectApiName)) return undefined;
    const cap = state.config.maxRecordsPerObject;
    const capped = cap !== undefined && cap > 0 ? Math.floor(cap) : undefined;
    const ceiling = this.streamsNode(node, state) ? state.config.stream?.ceiling : undefined;
    if (capped === undefined) return ceiling;
    return ceiling === undefined ? capped : Math.min(capped, ceiling);
  }

  /**
   * The roots of a clone from records (`ExecuteOptions.roots`), chosen before
   * anything else is read: those the journal of the run this one resumes
   * names; a dry run's plan, when it is of this source, this query and these
   * ids, and less than a day old; the ids named; or those the query chooses,
   * read by one statement of the run's own (`rootsStatement`). Those read
   * now are kept where the caller says (`keepAt`), for the run after a dry
   * run to take up.
   *
   * Refused, nothing written: a query that cannot choose them, one that
   * chooses none or more than the run takes, a plan of another source, query
   * or ids, a resume whose journal names no roots — and a run without roots
   * that resumes one whose journal names some, which would read whole what
   * the earlier part read from its roots.
   */
  private async chooseTheRoots(
    config: ForgeStageConfig,
    sourceOrgId: string,
    store: ForgeRunStore | undefined,
  ): Promise<ChosenRoots | undefined> {
    const asked = config.roots;
    const resumes = store?.resumes === true;
    const named = resumes ? store?.roots : undefined;
    if (!asked) {
      if (named)
        throw ForgeRunGateError.of(rootsPlanMismatchStop(named.objectApiName, 'otherQuery'));
      return undefined;
    }
    const { objectApiName, cap } = asked;
    const bounds = {
      cap,
      readTotal: asked.readTotal,
      readingBound: rootsReadingBound(asked.sourceRequestsLeft),
      ...(asked.sourceRequestsLeft !== undefined
        ? { sourceRequestsLeft: asked.sourceRequestsLeft }
        : {}),
    };
    if (resumes) {
      if (!named) throw ForgeRunGateError.of(rootsPlanGoneStop(objectApiName));
      if (named.objectApiName.toLowerCase() !== objectApiName.toLowerCase()) {
        throw ForgeRunGateError.of(rootsPlanMismatchStop(objectApiName, 'otherQuery'));
      }
      if (rootsSha256(named.ids) !== named.sha256) {
        throw ForgeRunGateError.of(rootsPlanMismatchStop(objectApiName, 'changed'));
      }
      return {
        objectApiName,
        from: 'plan',
        ...(named.query ? { query: named.query } : {}),
        ids: new Set(named.ids.map(asId18)),
        sha256: named.sha256,
        readAt: named.readAt,
        fromTheJournal: true,
        ...bounds,
      };
    }
    let readAgain: ChosenRoots['readAgain'];
    const plan = asked.plan;
    if (plan) {
      const refusal = rootPlanRefusal(plan, {
        sourceOrgId,
        sourceOrganizationId: asked.sourceOrganizationId,
        objectApiName,
        ...(asked.query ? { query: asked.query } : {}),
        ...(asked.ids ? { ids: asked.ids } : {}),
      });
      if (refusal) throw ForgeRunGateError.of(rootsPlanMismatchStop(objectApiName, refusal));
      // Past a day, the records its query chose may be others: read again,
      // and said. Ids named one by one are the same ids whenever, and so are
      // those of the run a retry retries, which wrote under them: read
      // again, a retry wrote records its run never chose.
      const ofTheRunRetried = asked.planOfTheRunRetried === true;
      if (
        rootPlanAgeMs(plan, new Date()) < ROOT_PLAN_MAX_AGE_MS ||
        asked.query === undefined ||
        ofTheRunRetried
      ) {
        return {
          objectApiName,
          from: 'plan',
          ...(plan.query ? { query: plan.query } : {}),
          ids: new Set(plan.ids.map(asId18)),
          sha256: plan.sha256,
          readAt: plan.readAt,
          fromTheJournal: false,
          ...(ofTheRunRetried ? { ofTheRunRetried: true as const } : {}),
          ...bounds,
        };
      }
      readAgain = { roots: plan.ids.length, readAt: plan.readAt };
    } else if (asked.planPastItsDay !== undefined && asked.query !== undefined) {
      // Swept past its day before the run looked for it: read again all the
      // same, and said as of a plan handed past its day.
      readAgain = { ...asked.planPastItsDay };
    }
    let ids: string[];
    let from: ForgeRootsFrom;
    let readBefore: string | undefined;
    if (asked.ids !== undefined) {
      const notIds = asked.ids.filter((id) => !isRootId(id));
      if (notIds.length > 0) {
        throw ForgeRunGateError.of({
          code: 'ROOTS_QUERY_REFUSED',
          message:
            `${JSON.stringify(notIds[0]?.slice(0, 40))} is not the id of a record: name each ` +
            `${objectApiName} record by its 15- or 18-character id. Nothing was read or written.`,
          roots: { objectApiName },
        });
      }
      ids = sortedRootIds(asked.ids);
      from = 'records';
      if (ids.length > cap) throw ForgeRunGateError.of(rootsExceededStop(objectApiName, cap, from));
    } else if (asked.query !== undefined) {
      const issue = rootsQueryIssue(asked.query);
      if (issue) throw ForgeRunGateError.of(rootsQueryRefusedStop(issue, objectApiName));
      // Read by the caller before anything else, by the same statement: not
      // sent again.
      const chosen = asked.chosen;
      const rows = chosen
        ? chosen.ids.map((id) => ({ Id: id }))
        : await this.deps.queryRecords(
            sourceOrgId,
            rootsStatement(
              objectApiName,
              asked.query,
              config.objectSoqlFilters?.[objectApiName],
              cap,
            ),
          );
      ids = sortedRootIds(
        rows.flatMap((row) => (typeof row['Id'] === 'string' ? [row['Id']] : [])),
      );
      from = 'query';
      readBefore = chosen?.readAt;
      if (ids.length > cap) {
        throw ForgeRunGateError.of(rootsExceededStop(objectApiName, cap, from, asked.query));
      }
    } else {
      throw new Error(
        `Internal error: the roots of ${objectApiName} were asked with neither a query nor ids.`,
      );
    }
    if (ids.length === 0) {
      throw ForgeRunGateError.of(noRootsStop(objectApiName, asked.query, cap));
    }
    const readAt = readBefore ?? new Date().toISOString();
    if (asked.keepAt !== undefined) {
      await keepRootPlan(asked.keepAt, {
        sourceOrgId,
        sourceOrganizationId: asked.sourceOrganizationId,
        fingerprint: asked.fingerprint ?? '',
        objectApiName,
        ...(asked.query ? { query: asked.query } : {}),
        from: from === 'records' ? 'records' : 'query',
        readAt,
        ids,
      });
    }
    return {
      objectApiName,
      from,
      ...(asked.query ? { query: asked.query } : {}),
      ids: new Set(ids),
      sha256: rootsSha256(ids),
      readAt,
      fromTheJournal: false,
      ...(readAgain ? { readAgain } : {}),
      ...bounds,
    };
  }

  /**
   * Of a clone from records, hold what it is about to send the source to the
   * requests its read may: those sent since the run began, and `statements`
   * more for `objectApiName`. Past the bound, refused (`API_BUDGET_EXCEEDED`,
   * of the source), before the statements go and with nothing written —
   * every read of such a run comes before its first write. Deps that count
   * no request hold nothing.
   */
  private holdTheRootsReading(
    state: ExecutionState,
    objectApiName: string,
    statements: number,
  ): void {
    const roots = state.roots;
    const now = this.deps.requestsSent?.();
    if (!roots || now === undefined || state.requestsBefore === undefined) return;
    const sent = now - state.requestsBefore;
    if (sent + statements <= roots.readingBound) return;
    throw ForgeRunGateError.of(
      rootsReadingStop({
        roots: roots.ids.size,
        bound: roots.readingBound,
        sent,
        next: statements,
        objectApiName,
        sourceRequestsLeft: roots.sourceRequestsLeft,
      }),
    );
  }

  /**
   * Of a clone from records, hold the records it has read to the most it may
   * hold before it writes, once `objectApiName` is read: past it, refused
   * (`READ_BOUND_EXCEEDED`), the objects read named with their rows, the one
   * just read last. Nothing is written by then.
   */
  private holdTheRootsRows(state: ExecutionState, objectApiName: string): void {
    const roots = state.roots;
    if (!roots) return;
    let total = 0;
    for (const rows of state.readByObject.values()) total += rows;
    if (total <= roots.readTotal) return;
    const objects = [...state.readByObject]
      .filter(([name]) => name !== objectApiName)
      .map(([name, rows]) => ({ objectApiName: name, rows }));
    objects.push({ objectApiName, rows: state.readByObject.get(objectApiName) ?? 0 });
    throw ForgeRunGateError.of(rootsReadBoundStop(roots.ids.size, roots.readTotal, objects));
  }

  /**
   * Of a clone of the whole org that copies a sample of it (`stream.sample`),
   * its plan, before its gate: the plan its journal names when the run
   * resumes another — refused when it is no longer on this machine, or no
   * longer as it was drawn (`SAMPLE_PLAN_GONE`) —, the dry run's plan the
   * caller hands over, or one drawn now and kept where the caller says
   * (`drawThePlan`). A run that writes names its plan in its journal before
   * its first write. From here on the run reads each object the plan draws by
   * its ids alone, and its gate counts them.
   *
   * A run that resumes one whose journal names a plan, without a sample, or
   * one whose journal names none, with a sample, is refused
   * (`SAMPLE_PLAN_MISMATCH`): the first would write every record of a table
   * the earlier part wrote a part of, the second would draw a sample beside
   * every record the earlier part wrote.
   */
  private async planTheSample(
    state: ExecutionState,
    runOrder: readonly ForgeGraphNode[],
  ): Promise<void> {
    const { config, store } = state;
    const sample = config.stream?.everything === true ? config.stream.sample : undefined;
    const named = store?.samplePlan;
    if (!sample) {
      if (named) {
        throw new SampleRefusedError(
          'SAMPLE_PLAN_MISMATCH',
          'The run this one resumes copied a sample of the whole org: resume it as a sample. ' +
            NOTHING_WRITTEN,
        );
      }
      return;
    }
    let plan: SamplePlan;
    if (named) {
      try {
        plan = await SamplePlan.open(named.dir, { sha256: named.sha256 });
      } catch (err) {
        if (!(err instanceof SamplePlanError)) throw err;
        throw new SampleRefusedError(
          'SAMPLE_PLAN_GONE',
          `The plan of the sample the run resumes is ${
            err.refusal === 'gone' ? 'no longer on this machine' : 'no longer as it was drawn'
          }: it cannot go on with the same records. ${NOTHING_WRITTEN} Copy a new sample ` +
            'rather than resume this one.',
        );
      }
    } else if (store?.resumes) {
      throw new SampleRefusedError(
        'SAMPLE_PLAN_MISMATCH',
        'The run this one resumes copied every record of the whole org, not a sample: resume ' +
          `it as it was set up. ${NOTHING_WRITTEN}`,
      );
    } else {
      plan = sample.plan ?? (await this.drawThePlan(state, runOrder, sample));
    }
    if (store && !named) store.nameSamplePlan({ dir: plan.dir, sha256: plan.sha256 });
    state.sample = await this.runSampleOf(state, plan);
  }

  /**
   * Draw the plan of a sample of the whole org against the source, and keep
   * it where the caller says (`stream.sample.keepAt`): see `sample/`. The
   * objects of the run, their lookups as the source describes them — those
   * the user leaves out of the rows left out of the draw —, the record types
   * the run holds back read from the tables as the run would read them
   * (`recordTypesOfTable`), the budget read of the target once. A cancel
   * stops the reads before their next request.
   */
  private async drawThePlan(
    state: ExecutionState,
    runOrder: readonly ForgeGraphNode[],
    sample: ForgeSampleStream,
  ): Promise<SamplePlan> {
    const { config, sourceOrgId } = state;
    const options = sampleOptionsOf(sample);
    const nodes = runOrder.filter(
      (node) =>
        node.included &&
        (state.writtenObjects.has(node.objectApiName) ||
          config.referenceDataObjects.has(node.objectApiName)),
    );
    const described = new Map<string, FieldInfo[]>();
    for (const node of nodes) {
      described.set(
        node.objectApiName,
        await this.deps.describeFields(sourceOrgId, node.objectApiName),
      );
    }
    // A master-detail lookup, as the graph tells it: its record comes with
    // every detail, never cut to a number of them.
    const masterDetail = (child: string, field: FieldInfo): boolean =>
      field.nillable === false &&
      state.graph.edges.some(
        (edge) =>
          edge.type === 'master-detail' &&
          edge.targetObject === child &&
          (field.referenceTo ?? []).includes(edge.sourceObject),
      );
    const objects: SampleObjectInput[] = [];
    const verdicts = new Map<string, { closed: Set<string>; lacking: Set<string> }>();
    for (const node of nodes) {
      const object = node.objectApiName;
      const left = new Set(config.fieldExclusions[object] ?? []);
      const fields: SampleField[] = (described.get(object) ?? [])
        .filter((field) => field.isReference && !left.has(field.name))
        .map((field) => ({
          name: field.name,
          referenceTo: field.referenceTo ?? [],
          isMasterDetail: masterDetail(object, field),
          ...(field.nillable !== undefined ? { nillable: field.nillable } : {}),
          createable: field.createable,
          ...(field.updateable !== undefined ? { updateable: field.updateable } : {}),
        }));
      objects.push({
        objectApiName: object,
        rows: node.recordCount,
        keyPrefix:
          (await this.objectInfoOf(sourceOrgId, object))?.keyPrefix ??
          state.sourceKeyPrefixes.get(object) ??
          null,
        fields,
      });
      if (this.streamsNode(node, state) && !config.referenceDataObjects.has(object)) {
        const types = await this.recordTypesOfTable(state, node);
        if (types && types.closedInSource.length > 0) {
          verdicts.set(object, {
            closed: new Set(types.closedInSource.map(idKey)),
            lacking: new Set(types.lackingInSource.map(idKey)),
          });
        }
      }
    }
    // Cut to the objects the target's duplicate rules watch as its gate
    // reads them, and to the reads of the source of what it writes: cut to
    // the standard rules and to the target alone, a sample was priced
    // otherwise than its gate priced it, and refused there.
    const restOnly = await this.restOnlyOfTheWholeOrg(state);
    const terms = runSampleTermsOf(await sample.budget(), {
      ...(restOnly ? { restOnly } : {}),
      ...(sample.sourceRequestsLeft !== undefined
        ? {
            source: {
              left: sample.sourceRequestsLeft,
              objects: nodes.map((node) => ({
                objectApiName: node.objectApiName,
                columns: fieldsToSelect(
                  (described.get(node.objectApiName) ?? []).filter(
                    (field) => !isFileContentField(field),
                  ),
                  config.fieldExclusions[node.objectApiName],
                ),
                sourceRows: node.recordCount,
              })),
            },
          }
        : {}),
    });
    // A price in a currency the target does not hold goes as the source's
    // own in the currency it is written in: the plan takes that one in, so
    // that the run writes none beyond it.
    const currencies =
      state.standardPricebookId && nodes.some((n) => isPricebookEntry(n.objectApiName))
        ? await this.runCurrencies(state)
        : undefined;
    const writtenIn = currencies && this.priceCurrencyWrittenIn(state, currencies.target);
    // An email takes the size of its text, which no count says: each drawn is
    // weighed at the average of the text of two hundred of the source's, and
    // the plan's own are weighed exactly at the gate (`emailBytesOf`).
    const averageBytes = new Map<string, number>();
    if (nodes.some((n) => n.objectApiName === EMAIL_MESSAGE)) {
      const average = await this.averageEmailBytes(state, described.get(EMAIL_MESSAGE) ?? []);
      if (average !== undefined) averageBytes.set(EMAIL_MESSAGE, average);
    }
    const priceCurrencyWrittenIn = writtenIn
      ? (code: string): string | undefined =>
          currencies.target.active.has(code) ? undefined : writtenIn(code)
      : undefined;
    this.sampling = new AbortController();
    if (this.isAborted) this.sampling.abort();
    // What a window of the last days counts back from: the start of the draw.
    const now = Date.now();
    let drawing: Awaited<ReturnType<typeof drawSampleOfTheOrg>>;
    try {
      drawing = await drawSampleOfTheOrg({
        source: {
          pages: (soql, read) =>
            pagesOfStatement(this.deps, sourceOrgId, soql, undefined, undefined, read),
          count: async (soql, read) => {
            const countRecords = this.deps.countRecords;
            if (countRecords) {
              return read ? countRecords(sourceOrgId, soql, read) : countRecords(sourceOrgId, soql);
            }
            // Deps that count nothing: the rows of the statement read, counted here.
            let rows = 0;
            const select = soql.replace(/^SELECT COUNT\(\) FROM /, 'SELECT Id FROM ');
            for await (const page of pagesOfStatement(
              this.deps,
              sourceOrgId,
              select,
              undefined,
              undefined,
              read,
            )) {
              rows += page.length;
            }
            return rows;
          },
        },
        objects,
        order: nodes.map((node) => node.objectApiName),
        excluded: new Map([...config.excludedObjects].map((object) => [object, null])),
        referenceData: config.referenceDataObjects,
        fieldsOf: (object) =>
          described
            .get(object)
            ?.filter((field) => field.queryable)
            .map((field) => ({
              name: field.name,
              // What a stratum is held to: a picklist, a checkbox, a lookup.
              ...(field.type !== undefined ? { type: field.type } : {}),
              ...(field.groupable !== undefined ? { groupable: field.groupable } : {}),
              ...(field.sortable !== undefined ? { sortable: field.sortable } : {}),
              ...(field.aggregatable !== undefined ? { aggregatable: field.aggregatable } : {}),
            })),
        filterOf: (object) => config.objectSoqlFilters?.[object],
        options,
        budget: terms,
        ...(config.stream?.wholeReadBound !== undefined
          ? { maxRecordsPerObject: config.stream.wholeReadBound }
          : {}),
        recordTypeVerdict: (object, recordTypeId) => {
          const verdict = verdicts.get(object);
          const key = idKey(recordTypeId);
          if (verdict?.lacking.has(key)) return 'recordTypeNotInTarget';
          return verdict?.closed.has(key) ? 'heldBack' : undefined;
        },
        ...(sample.sourceRequestsLeft !== undefined
          ? { sourceRequestsLeft: sample.sourceRequestsLeft }
          : {}),
        ...(sample.maxRows !== undefined ? { maxRows: sample.maxRows } : {}),
        ...(priceCurrencyWrittenIn ? { priceCurrencyWrittenIn } : {}),
        ...(averageBytes.size > 0 ? { averageBytes } : {}),
        now,
        // A record type of a stratum named by its DeveloperName, as the
        // source's describe lists it: no request of its own.
        labelsOf: async (object, field) => {
          if (field.toLowerCase() !== 'recordtypeid') return undefined;
          const types = (await this.objectInfoOf(sourceOrgId, object))?.recordTypes ?? [];
          const names = new Map(
            types.map((type) => [idKey(type.recordTypeId), type.developerName]),
          );
          return (value) => (typeof value === 'string' ? names.get(idKey(value)) : undefined);
        },
        signal: this.sampling.signal,
        ...(sample.onProgress ? { onProgress: sample.onProgress } : {}),
      });
    } catch (err) {
      if (err instanceof SampleTooLarge) {
        // Fewer roots read fewer records under them: a window, or filters on them.
        throw new SampleTooLargeError(
          `${err.message} Or draw among fewer roots: a window of dates (--fit-window) or a ` +
            'filter on the roots of the large objects (--fit-where).',
          { rows: err.rows, most: err.most },
        );
      }
      if (err instanceof SampleCancelled || this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      throw err;
    }
    const { cut } = drawing;
    if (cut.kind === 'cannotFit') {
      const heaviest = cut.heaviest
        .map((o) => `${o.objectApiName} (${o.rows} records${o.whole ? ', copied whole' : ''})`)
        .join(', ');
      // Without floors, what does not fit is the first root itself: no floor
      // of 0 to propose, and what the smallest sample takes to say. Drawn by
      // strata, each value keeps its floor: those roots said, and fewer strata.
      const floors = drawing.strataFloors;
      const taken = cut.noRoot
        ? 'the objects copied whole and the first root drawn with the records it brings'
        : floors
          ? 'the objects copied whole and the roots kept of each object and of each value of ' +
            `its strata (${floors.roots} roots for the floors of ${floors.values} values)`
          : 'the objects copied whole and the roots kept of each object';
      const ways = cut.noRoot
        ? 'Leave objects out (--exclude-object)'
        : floors
          ? 'Keep no root of each object and value (--fit-floor 0), stratify fewer objects ' +
            '(--fit-strata), leave objects out (--exclude-object)'
          : 'Keep no root of each object (--fit-floor 0), leave objects out (--exclude-object)';
      const held = SAMPLE_HELD_BY[cut.limitedBy];
      const sizedInMB = cut.limitedBy === 'storage' || cut.limitedBy === 'within';
      throw new SampleCannotFitError(
        `No sample of the whole org fits: ${taken} take ${cut.rows} records, ` +
          `${(cut.storageBytes / BYTES_PER_MB).toFixed(1)} MB, ${held.past}; the heaviest are ` +
          `${heaviest}. ${NOTHING_WRITTEN} ${ways}${held.more}.`,
        cut.heaviest,
        {
          limitedBy: cut.limitedBy,
          ...(sizedInMB
            ? {
                needMB: roundedMB(cut.storageBytes, 'up'),
                // What the sample may take of the bound that held it: of the
                // storage, past which more MB asked gives nothing, what the
                // storage leaves it.
                budgetMB: roundedMB(
                  cut.limitedBy === 'storage' && terms.storageBytes !== undefined
                    ? terms.storageBytes
                    : terms.budget.bytes,
                  'down',
                ),
              }
            : {}),
          heaviest: cut.heaviest.map((o) => o.objectApiName),
        },
      );
    }
    const report = sampleReportOf({ ...drawing, cut }, options, terms.budget);
    return keepSamplePlan(sample.keepAt, {
      sourceOrgId,
      sourceOrganizationId: sample.sourceOrganizationId,
      fingerprint: sample.fingerprint,
      drawnAt: new Date(),
      drawnBy: config.dryRun ? 'dryRun' : 'run',
      sample: report,
      ...(drawing.newestByIds.length > 0 ? { newestByIds: drawing.newestByIds } : {}),
      ...(drawing.oldestByIds.length > 0 ? { oldestByIds: drawing.oldestByIds } : {}),
      ids: [...cut.ids].map(([objectApiName, ids]) => ({ objectApiName, ids })),
      counts: {
        personAccounts: Object.fromEntries(cut.personAccounts),
        byThePlatform: cut.byThePlatform.map((entry) => ({ ...entry })),
      },
    });
  }

  /**
   * The size of the text of an email of the source, on average, read of
   * {@link EMAILS_WEIGHED} of them under the run's filter, in one statement:
   * what a sample weighs each email it draws at before its plan is known.
   * Undefined when the source holds none, or would not answer: the email is
   * then weighed by the documented sizes alone, and its plan at the gate.
   */
  private async averageEmailBytes(
    state: ExecutionState,
    fields: readonly FieldInfo[],
  ): Promise<number | undefined> {
    const texts = emailTextFieldsOf(fields, state.config.fieldExclusions[EMAIL_MESSAGE]);
    if (texts.length === 0) return undefined;
    const filter = this.filterOf(state, EMAIL_MESSAGE);
    try {
      const rows = await this.readWholeOf(
        state,
        EMAIL_MESSAGE,
        `SELECT Id, ${texts.map((f) => f.name).join(', ')} FROM ${EMAIL_MESSAGE}` +
          `${filter ? ` WHERE ${filter}` : ''} LIMIT ${EMAILS_WEIGHED}`,
      );
      if (rows.length === 0) return undefined;
      let bytes = 0;
      for (const row of rows) {
        for (const [name, value] of Object.entries(row)) {
          if (name !== 'Id' && typeof value === 'string') bytes += Buffer.byteLength(value, 'utf8');
        }
      }
      return Math.ceil(bytes / rows.length);
    } catch (err) {
      logger.warn(
        '[forge] the size of the emails could not be read before the sample was drawn: ' +
          extractErrorMessage(err),
      );
      return undefined;
    }
  }

  /**
   * What the run holds of its plan (`RunSample`): the ids of each object it
   * draws by their key, read once from the plan's files, and the key prefix
   * each begins with. The objects drawn are those of the run the plan does
   * not copy whole, reference data aside: one the plan kept none of is read
   * by no id, and writes nothing, and one that held no record as the plan was
   * drawn is said with them (`noRecordDrawn`). A table emptied since is no
   * object of the run: every record the plan holds of it is gone.
   */
  private async runSampleOf(state: ExecutionState, plan: SamplePlan): Promise<RunSample> {
    const { manifest } = plan;
    const whole = new Set(manifest.sample.whole.map((entry) => entry.objectApiName));
    const drawn = new Set(
      [...state.writtenObjects].filter(
        (object) => !whole.has(object) && !state.config.referenceDataObjects.has(object),
      ),
    );
    const { emptied, filled } = planInTheGraph(manifest.sample, state.graph);
    const noneOf = filled
      .filter((object) => drawn.has(object))
      .map((objectApiName) => ({
        objectApiName,
        sourceRows:
          state.graph.nodes.find((n) => n.objectApiName === objectApiName)?.recordCount ?? 0,
      }));
    for (const object of emptied) if (!whole.has(object)) drawn.add(object);
    const ids = new Map<string, Set<string>>();
    const prefixes = new Map<string, string>();
    for (const object of drawn) {
      const keys = new Set<string>();
      for await (const page of plan.ids(object)) for (const id of page) keys.add(idKey(id));
      ids.set(object, keys);
      const first = keys.values().next().value;
      const prefix =
        first?.slice(0, 3) ??
        (await this.objectInfoOf(state.sourceOrgId, object))?.keyPrefix ??
        state.sourceKeyPrefixes.get(object);
      if (prefix) prefixes.set(object, prefix);
    }
    return {
      plan,
      report: {
        ...manifest.sample,
        noRecordDrawn: [...manifest.sample.noRecordDrawn, ...noneOf],
        plan: plan.placeAfter(state.config.writtenBefore),
      },
      drawn,
      ids,
      prefixes,
      counts: manifest.counts ?? { personAccounts: {}, byThePlatform: [] },
      gone: new Map(emptied.map((object) => [object, new Set(ids.get(object))])),
      readToTheEnd: new Map(emptied.map((object) => [object, 0])),
      changed: new Map(),
      leftEmpty: new Map(),
      reads: new Map(),
      withoutStandard: new Set(),
    };
  }

  /**
   * Of a sample of the whole org, the drawn object a lookup's value names a
   * record of, among the objects the lookup may name: the one, or the one
   * whose key prefix the value begins with. Undefined when it names none the
   * plan draws: an object copied whole, or one outside the run.
   */
  private drawnObjectNamed(
    sample: RunSample,
    referenceTo: readonly string[],
    value: string,
  ): string | undefined {
    const drawn = referenceTo.filter((object) => sample.drawn.has(object));
    if (drawn.length === 0) return undefined;
    if (referenceTo.length === 1) return drawn[0];
    return drawn.find((object) => {
      const prefix = sample.prefixes.get(object);
      return prefix !== undefined && value.startsWith(prefix);
    });
  }

  /** Whether the plan holds the record `id` of the drawn object `objectApiName`. */
  private inThePlan(sample: RunSample, objectApiName: string, id: string): boolean {
    return sample.ids.get(objectApiName)?.has(idKey(id)) === true;
  }

  /**
   * Of a sample of the whole org, whether a lookup's value names a record the
   * run never writes: of an object the plan draws, and either outside the
   * plan or gone from the source since it was drawn. A lookup at it is
   * written empty, and owed nothing (`cleanNodeRecords`, the second pass).
   */
  private outsideTheSample(
    state: ExecutionState,
    referenceTo: readonly string[],
    value: string,
  ): boolean {
    const sample = state.sample;
    if (!sample) return false;
    const object = this.drawnObjectNamed(sample, referenceTo, value);
    if (object === undefined) return false;
    return (
      !this.inThePlan(sample, object, value) || sample.gone.get(object)?.has(idKey(value)) === true
    );
  }

  /**
   * What the second pass of a sample's run is told: a lookup owed at a record
   * the run never writes — outside the plan, or gone since — is left empty
   * and counted, no failure (`CycleFkPass`). Nothing for any other run.
   */
  private secondPassOfTheSample(state: ExecutionState): {
    outsideTheSample?: (update: PendingFkUpdate) => boolean;
    onLeftOutsideTheSample?: (objectApiName: string, field: string) => void;
  } {
    const sample = state.sample;
    if (!sample) return {};
    return {
      outsideTheSample: (update) => {
        const value = update.sourceRefId;
        const object = [...sample.drawn].find((name) => {
          const prefix = sample.prefixes.get(name);
          return prefix !== undefined && value.startsWith(prefix);
        });
        return object !== undefined && this.outsideTheSample(state, [object], value);
      },
      onLeftOutsideTheSample: (objectApiName, field) =>
        this.noteLeftOutsideTheSample(state, objectApiName, field),
    };
  }

  /** Count, for the run's result, a lookup of `objectApiName` written empty at a record outside the sample. */
  private noteLeftOutsideTheSample(
    state: ExecutionState,
    objectApiName: string,
    field: string,
  ): void {
    const sample = state.sample;
    if (!sample) return;
    const fields = sample.leftEmpty.get(objectApiName) ?? new Map<string, number>();
    fields.set(field, (fields.get(field) ?? 0) + 1);
    sample.leftEmpty.set(objectApiName, fields);
  }

  /**
   * What the gate of a sample's run is shown of an object its plan draws, as
   * `countToWrite` shows an object of every record: the plan's ids of it,
   * after the last one a run it resumes wrote — those that run wrote past it
   * taken off, and the standard price book, linked to the target's, too —;
   * the person accounts and their contacts the plan counted; the records the
   * platform writes with the plan's, which the run links to; and the rows the
   * plan left aside, never sent (`noParentInSource`, `outsideFilter`). The
   * rows the plan held back for their record type, or for a record held back,
   * are not read and never failed: the plan's report says them.
   */
  private async countToWriteOfThePlan(
    state: ExecutionState,
    node: ForgeGraphNode,
    sample: RunSample,
  ): Promise<{
    read: number;
    counted: ForgeCountedObject;
    leftOut?: ForgeRowsLeftOut;
    capped?: true;
    partial?: true;
  }> {
    const object = node.objectApiName;
    const resumed = state.config.stream?.resumeAfter.get(object);
    const keys = sample.ids.get(object) ?? new Set<string>();
    const after = resumed && SALESFORCE_ID.test(resumed.lastId) ? resumed.lastId : undefined;
    const ahead = (id: string): boolean => after === undefined || compareIds(id, after) > 0;
    let read = 0;
    if (!resumed?.done) for (const key of keys) if (ahead(key)) read++;
    const writtenBefore = Math.min(read, await this.writtenBeforeOf(state, node, resumed));
    const standard = state.standardPricebookId;
    const linkedToTarget =
      object === PRICEBOOK_OBJECT &&
      standard &&
      keys.has(idKey(standard)) &&
      ahead(standard) &&
      !state.config.writtenBefore.has(standard)
        ? Math.min(1, read - writtenBefore)
        : 0;
    let rows = Math.max(0, read - writtenBefore - linkedToTarget);
    const persons = Math.min(rows, sample.counts.personAccounts[object] ?? 0);
    let byThePlatform = 0;
    if (object === CONTACT && persons > 0 && (await this.personAccountsInTarget(state)) === true) {
      // Written by the platform with their person account, linked to.
      byThePlatform = persons;
    }
    const pair = sample.counts.byThePlatform.find((entry) => entry.objectApiName === object);
    if (pair) byThePlatform += Math.min(rows - byThePlatform, pair.inPlan);
    rows -= byThePlatform;
    const aside = (reason: 'noParentInSource' | 'outsideFilter'): number =>
      sample.report.dropped
        .filter((entry) => entry.objectApiName === object && entry.reason === reason)
        .reduce((sum, entry) => sum + entry.rows, 0);
    const leftOut: ForgeRowsLeftOut = {
      ...(writtenBefore > 0 ? { writtenBefore } : {}),
      ...(linkedToTarget > 0 ? { linkedToTarget } : {}),
      ...(byThePlatform > 0 ? { byThePlatform } : {}),
      ...(aside('noParentInSource') > 0 ? { noParentInSource: aside('noParentInSource') } : {}),
      ...(aside('outsideFilter') > 0 ? { outsideFilter: aside('outsideFilter') } : {}),
    };
    const ofPersons = object === CONTACT && byThePlatform > 0 ? 0 : persons;
    return {
      read,
      counted: { rows, ...(ofPersons > 0 ? { personAccounts: Math.min(ofPersons, rows) } : {}) },
      ...(Object.keys(leftOut).length > 0 ? { leftOut } : {}),
    };
  }

  /**
   * Of a sample whose plan draws contacts, the contacts the platform writes
   * with the person accounts the run writes beyond those of its plan, said
   * among what it writes with the run's records (`leftOut.byThePlatform`),
   * counted in no row the run sends: the platform writes one with every
   * person account, whichever of their contacts the plan drew
   * (`contactWithItsAccount`). Run for real, a sample copied 70 person
   * accounts whole and drew 10 of their contacts: its dry run said 10
   * contacts written by the platform, the target held 70 after its run, and
   * its verification counted 60 created besides.
   */
  private async personContactsBeyondThePlan(
    state: ExecutionState,
    objects: ReadonlyArray<{
      readonly objectApiName: string;
      readonly counted: ForgeCountedObject;
      leftOut?: ForgeRowsLeftOut;
    }>,
  ): Promise<void> {
    if (!state.sample?.drawn.has(CONTACT)) return;
    const contacts = objects.find((o) => o.objectApiName === CONTACT);
    const persons = objects.find((o) => o.objectApiName === ACCOUNT)?.counted.personAccounts ?? 0;
    if (!contacts || persons <= 0) return;
    if ((await this.personAccountsInTarget(state)) !== true) return;
    const inPlan = contacts.leftOut?.byThePlatform ?? 0;
    if (persons <= inPlan) return;
    contacts.leftOut = { ...contacts.leftOut, byThePlatform: persons };
  }

  /**
   * How the run reads an object of its sample's plan, decided once and kept,
   * the gate pricing what the run then does: by the plan's ids, or by its
   * table's cursor, its rows kept to the plan's, whichever sends fewer
   * requests (`runReadOf`) — and by the cursor whatever it costs for a task
   * or an event, which the org may have archived (`READ_BY_CURSOR_ALONE`).
   * The table's rows are discovery's count of it.
   */
  private async readOfThePlan(
    state: ExecutionState,
    sample: RunSample,
    node: ForgeGraphNode,
    planRows: number,
  ): Promise<RunRead> {
    const object = node.objectApiName;
    const kept = sample.reads.get(object);
    if (kept) return kept;
    const described = await this.deps.describeFields(state.sourceOrgId, object);
    const read = runReadOf({
      objectApiName: object,
      columns: fieldsToSelect(
        described.filter((field) => !isFileContentField(field)),
        state.config.fieldExclusions[object],
      ),
      sourceRows: node.recordCount,
      planRows,
    });
    sample.reads.set(object, read);
    return read;
  }

  /** The ids of the plan of `objectApiName` past `after`, the last one a run before this one wrote. */
  private planRowsAfter(sample: RunSample, objectApiName: string, after?: string): number {
    const keys = sample.ids.get(objectApiName);
    if (!keys) return 0;
    if (after === undefined) return keys.size;
    let rows = 0;
    for (const key of keys) if (compareIds(key, after) > 0) rows++;
    return rows;
  }

  /**
   * The rows of an object of a sample's plan, by its ids, past `after`: in
   * lists as long as a statement of `select` holds (`idsPerStatement`), under
   * the object's filter, each list's rows in the plan's order. An id the
   * source no longer answers for is gone since the plan, kept as such when
   * `tellGone` is set: no failure, and a lookup at it is written empty.
   */
  private async *pagesOfThePlanByIds(
    state: ExecutionState,
    sample: RunSample,
    objectApiName: string,
    select: readonly string[],
    after?: string,
    tellGone = false,
  ): AsyncGenerator<Record<string, unknown>[]> {
    const object = assertSoqlIdentifier(objectApiName);
    const filter = this.filterOf(state, object);
    const per = Math.max(
      1,
      idsPerStatement(object, firstColumns(select), filter ? `(${filter})` : undefined),
    );
    for await (const listed of sample.plan.ids(object, {
      ...(after !== undefined ? { after } : {}),
      size: per,
    })) {
      if (this.isAborted) return;
      const ids = listed.filter((id) => SALESFORCE_ID.test(id));
      if (ids.length === 0) continue;
      const statement =
        `SELECT ${select.join(', ')} FROM ${object} WHERE ` +
        `${filter ? `(${filter}) AND ` : ''}Id IN (${ids.map((id) => `'${id}'`).join(', ')})`;
      const rows = await this.readWholeOf(state, object, statement);
      rows.sort((a, b) => compareIds(String(a['Id']), String(b['Id'])));
      if (tellGone) {
        const found = new Set(rows.map((row) => idKey(String(row['Id']))));
        const gone = sample.gone.get(object) ?? new Set<string>();
        for (const id of ids) if (!found.has(idKey(id))) gone.add(idKey(id));
        if (gone.size > 0) sample.gone.set(object, gone);
      }
      yield rows;
    }
  }

  /** Every row of {@link pagesOfThePlanByIds}, gathered: an object of the plan read whole, or the gate's reads of one. */
  private async rowsOfThePlan(
    state: ExecutionState,
    sample: RunSample,
    objectApiName: string,
    select: readonly string[],
    after?: string,
    tellGone = false,
  ): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    for await (const page of this.pagesOfThePlanByIds(
      state,
      sample,
      objectApiName,
      select,
      after,
      tellGone,
    )) {
      for (const row of page) rows.push(row);
    }
    return rows;
  }

  /**
   * The pages of an object of a sample's plan, read page by page from where
   * its cursor stands (`statement`, the read of its whole table in the order
   * of its ids, after the last id it has): by the plan's ids, or by that
   * statement with each page kept to the plan's, as decided for the object
   * (`readOfThePlan`), gathered into the run's windows. Read by the cursor, an
   * id of the plan the table no longer held is gone since the plan.
   */
  private async *pagesOfThePlan(
    state: ExecutionState,
    sample: RunSample,
    node: ForgeGraphNode,
    cursor: NodeCursor,
    statement: string,
  ): AsyncGenerator<Record<string, unknown>[]> {
    const object = node.objectApiName;
    const after = cursor.lastId ?? cursor.resumeAfter;
    const how = await this.readOfThePlan(
      state,
      sample,
      node,
      this.planRowsAfter(sample, object, after),
    );
    const select = /^SELECT (.+?) FROM /.exec(statement)?.[1]?.split(', ') ?? ['Id'];
    const source =
      how.by === 'ids'
        ? this.pagesOfThePlanByIds(state, sample, object, select, after, true)
        : this.cursorKeptToThePlan(state, sample, object, statement, after);
    yield* inPagesOf(source, state.config.stream?.writeWindow ?? state.config.stream?.pageSize);
  }

  /** The pages of `statement` kept to the plan's ids: see {@link pagesOfThePlan}. */
  private async *cursorKeptToThePlan(
    state: ExecutionState,
    sample: RunSample,
    objectApiName: string,
    statement: string,
    after?: string,
  ): AsyncGenerator<Record<string, unknown>[]> {
    const keys = sample.ids.get(objectApiName) ?? new Set<string>();
    const met = new Set<string>();
    const pages = pagesOfStatement(
      this.deps,
      state.sourceOrgId,
      statement,
      undefined,
      () => state.truncatedObjects.add(objectApiName),
      this.readOptionsOf(state, objectApiName),
    );
    try {
      for await (const page of pages) {
        const kept = page.filter((row) => {
          const key = idKey(String(row['Id']));
          if (!keys.has(key)) return false;
          met.add(key);
          return true;
        });
        if (kept.length > 0) yield kept;
      }
    } finally {
      await pages.return(undefined);
    }
    const gone = sample.gone.get(objectApiName) ?? new Set<string>();
    for (const key of keys) {
      if (!met.has(key) && (after === undefined || compareIds(key, after) > 0)) gone.add(key);
    }
    if (gone.size > 0) sample.gone.set(objectApiName, gone);
  }

  /**
   * Of a sample's run, what it did of each object of its plan, for its
   * result: the records written or linked to, by this part and the parts
   * before it, those gone from the source since the plan, and those held back
   * for a record that changed since. None on a dry run, whose gate says the plan.
   */
  private sampleResultOf(state: ExecutionState): WholeOrgSampleResult | undefined {
    const sample = state.sample;
    if (!sample || state.simulated) return undefined;
    const counts = new Map(
      state.remapper.countsByObject().map((entry) => [entry.objectApiName, entry]),
    );
    const report = sample.report;
    const roots = sampleRootsResultOf(report.roots);
    return {
      seed: report.seed,
      draw: report.draw,
      share: report.share,
      sha256: report.plan.sha256,
      drawnAt: report.plan.drawnAt,
      // Whether the run drew it or took a simulation's up: why it drew its
      // own, of a run that did, is its caller's to add.
      drawnBy: report.plan.drawnBy,
      ...(roots ? { roots } : {}),
      objects: report.objects.map((object) => {
        const done = counts.get(object.objectApiName);
        const now = done ? done.created + (done.linked ?? 0) : 0;
        const before = state.store?.earlierRecordsOf(object.objectApiName) ?? 0;
        return {
          ...object,
          written: Math.min(object.kept, now + before),
          goneSinceTheSample: object.whole
            ? this.goneOfAnObjectCopiedWhole(state, object, now + before)
            : (sample.gone.get(object.objectApiName)?.size ?? 0),
          changedSinceTheSample: sample.changed.get(object.objectApiName) ?? 0,
        };
      }),
      ...(sample.leftEmpty.size > 0
        ? {
            leftEmpty: [...sample.leftEmpty].flatMap(([objectApiName, fields]) =>
              [...fields].map(([field, rows]) => ({ objectApiName, field, rows })),
            ),
          }
        : {}),
    };
  }

  /**
   * Of an object a sample copies whole, the records gone from the source since
   * its plan counted them. The plan holds no id of it: they are what its table
   * lacks of that count once read to its end, never more than the run left
   * unwritten. None where the read or the count cannot say: a table read in
   * part, or counted by the approximation the org gives of a large one.
   */
  private goneOfAnObjectCopiedWhole(
    state: ExecutionState,
    { objectApiName, kept }: WholeOrgSample['objects'][number],
    written: number,
  ): number {
    const read = state.sample?.readToTheEnd.get(objectApiName);
    if (
      read === undefined ||
      state.cappedObjects.has(objectApiName) ||
      state.truncatedObjects.has(objectApiName) ||
      state.graph.nodes.some(
        (node) => node.objectApiName === objectApiName && node.recordCountApproximate === true,
      )
    ) {
      return 0;
    }
    return Math.max(0, kept - Math.max(read, written));
  }

  /**
   * Show the gate of a run read page by page what it will write, before a
   * row is read: per object it writes, the rows a count of its table says,
   * under the run's filter and no more than the run reads of it, the person
   * accounts and their contacts apart. A count that fails, or deps that count
   * nothing, leave discovery's count. What the run writes nothing of — an
   * object left out, refused by the target, mapped by name — is not shown.
   *
   * A clone of the whole org is measured where a count says too little: the
   * size of its emails, read page by page (`emailBytesOf`); its files, the
   * nodes it reads whole past their bound, the phone numbers past those the
   * fiction holds, and how its writes and reads go (`measureTheWholeOrg`).
   */
  private async countBeforeWrite(
    state: ExecutionState,
    runOrder: readonly ForgeGraphNode[],
  ): Promise<void> {
    const { config } = state;
    const beforeWrite = config.beforeWrite;
    if (!beforeWrite) return;
    const everything = config.stream?.everything === true;
    const objects: Array<{
      objectApiName: string;
      rows: Record<string, unknown>[];
      counted: ForgeCountedObject;
      leftOut?: ForgeRowsLeftOut;
      mayBeByThePlatform?: ForgeMayBeByThePlatform;
      leftEmpty?: ForgeLookupLeftEmpty[];
    }> = [];
    /** The objects whose count is past the cap on each object: the gate says so. */
    const pastTheCap: string[] = [];
    /** The objects the run reads part of their table of, by the cap or the ceiling. */
    const readInPart = new Set<string>();
    /** Of a clone of the whole org, the nodes it reads whole, and their rows. */
    const readWhole: Array<{ objectApiName: string; rows: number }> = [];
    /** Of a clone of the whole org, the nodes it writes: what it reads of each, and whether whole. */
    const written: Array<{ node: ForgeGraphNode; read: number; whole: boolean }> = [];
    for (const node of runOrder) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      const object = node.objectApiName;
      if (!node.included || !state.writtenObjects.has(object)) continue;
      const wholeRead = everything && !this.streamsNode(node, state);
      if (config.referenceDataObjects.has(object)) {
        // Mapped by name, never written: read whole all the same.
        if (wholeRead) {
          readWhole.push({ objectApiName: object, rows: await this.rowsOf(state, node) });
        }
        continue;
      }
      const { read, counted, leftOut, capped, partial } = state.sample?.drawn.has(object)
        ? await this.countToWriteOfThePlan(state, node, state.sample)
        : await this.countToWrite(state, node);
      state.counted.set(object, read);
      if (capped) pastTheCap.push(object);
      if (partial) readInPart.add(object);
      // Of a sample, the catalog it draws is read by the plan's ids, which no
      // bound of a read cuts: its gate holds it to none.
      if (wholeRead && !state.sample?.drawn.has(object)) {
        readWhole.push({ objectApiName: object, rows: read });
      }
      if (everything) written.push({ node, read, whole: wholeRead });
      objects.push({ objectApiName: object, rows: [], counted, ...(leftOut ? { leftOut } : {}) });
    }
    // The contact roles the platform writes with the opportunities the run
    // creates, told from a read of the roles' table, out of what it writes
    // and said apart, as a run read whole leaves them out of its gate; where
    // they cannot be told, how many there may be, counted in. Of an
    // opportunity a run before it wrote, the target says it once the roles'
    // turn comes: counted in too, and said.
    // A sample's plan counted them, each with the opportunity and the
    // contact it goes with (`countToWriteOfThePlan`).
    const roles = state.sample?.drawn.has(OPPORTUNITY_CONTACT_ROLE)
      ? undefined
      : objects.find((o) => o.objectApiName === OPPORTUNITY_CONTACT_ROLE);
    const opportunities = objects.find((o) => o.objectApiName === OPPORTUNITY_OBJECT);
    const told = roles
      ? await this.rolesThePlatformWritesOfTheTables(state, runOrder, objects, readInPart)
      : undefined;
    if (roles && told !== undefined && told > 0) {
      const taken = Math.min(told, roles.counted.rows);
      roles.counted = { ...roles.counted, rows: roles.counted.rows - taken };
      roles.leftOut = { ...roles.leftOut, byThePlatform: taken };
    }
    const writtenBefore = opportunities?.leftOut?.writtenBefore ?? 0;
    const mayBe = roles
      ? this.rolesThePlatformMayWriteOfTheCounts(
          state,
          roles.counted.rows,
          (told === undefined ? (opportunities?.counted.rows ?? 0) : 0) + writtenBefore,
        )
      : 0;
    if (roles && mayBe > 0) {
      roles.mayBeByThePlatform =
        told !== undefined ? { rows: mayBe, before: true } : { rows: mayBe };
    }
    await this.personContactsBeyondThePlan(state, objects);
    if (this.isAborted) {
      throw new ForgeAbortedError(
        'Forge execution was aborted by user request. Remaining objects were not processed.',
      );
    }
    const held = everything ? await this.heldAtTheGate(state, runOrder, objects) : undefined;
    if (held) held.requests += await this.pricesReplacedAtTheGate(state, objects);
    const asked = await directRelationsOfTheTables(objects, readInPart, state, this.deps);
    if (held) held.requests += asked;
    const measured = everything
      ? await this.measureTheWholeOrg(state, objects, readWhole, written, held)
      : undefined;
    const wholeOrg =
      measured && state.sample
        ? {
            ...measured,
            sample: {
              report: state.sample.report,
              byThePlatform: state.sample.counts.byThePlatform,
            },
          }
        : measured;
    if (this.isAborted) {
      throw new ForgeAbortedError(
        'Forge execution was aborted by user request. Remaining objects were not processed.',
      );
    }
    const perObject = capOnEachObject(config);
    // Counted for a dry run too, which its gate prices as the run's: it said
    // fewer requests than the run then took.
    const { readBack, ...again } = await this.recordTypeRequests(state, objects);
    const atTheGate = await this.toldAtTheGate(state, objects);
    // A clone of the whole org prices them by the object (`forgeRequestPartsOf`).
    const left = await this.leftToFinishOf(state, atTheGate, sentOfTheWholeOrg(measured));
    const datesRead = this.dates.readsAtMost([...atTheGate, ...left.calls]);
    const writeReads =
      (everything ? 0 : await this.writeReadsOf(state, atTheGate, readBack)) +
      (wholeOrg ? 0 : datesRead + left.requests);
    const answer = await beforeWrite({
      objects: atTheGate,
      ...(perObject !== undefined && pastTheCap.length > 0
        ? { capped: { perObject, objects: pastTheCap } }
        : {}),
      ...(readBack !== undefined ? { readBack } : {}),
      ...(everything ? {} : again),
      ...(writeReads > 0 ? { writeReads } : {}),
      ...(wholeOrg
        ? {
            wholeOrg: {
              ...wholeOrg,
              ...(datesRead > 0 ? { datesRead } : {}),
              ...(left.requests > 0 ? { leftToFinish: left.requests } : {}),
            },
          }
        : {}),
      dryRun: config.dryRun,
    });
    await this.afterTheGate(state, answer, objects);
  }

  /** What the gate is told of `objects` besides their rows: the parents, currencies and dates their write reads. */
  private async toldAtTheGate(
    state: ExecutionState,
    objects: ForgeWriteBoundary['objects'],
  ): Promise<ForgeWriteBoundary['objects']> {
    const { describeFields } = this.deps;
    const told = await withParentsFetched(
      await withCurrenciesRead(objects, state, describeFields),
      state,
      describeFields,
      (id, candidates) => this.objectOfSourceId(state, id, candidates),
    );
    await state.config.anonymization?.meet?.(objectsWritten(told));
    return this.stamps.withDatesRead(told);
  }

  /**
   * Of a clone of the whole org, the rows its write will hold back one by one
   * (`rowsHeldInTheWholeOrg`), counted out of what its gate is shown, as the
   * run will not write them: the rows of a record type closed to the user it
   * writes as, of a table it writes the rest of (`leftOut.heldBack`), and
   * those of a record type the target has none of
   * (`leftOut.recordTypeNotInTarget`); those whose lookup they may not leave
   * empty names a record the source does not hold
   * (`leftOut.noParentInSource`), or one it holds outside the filter its
   * object is read through, which the run does not copy
   * (`leftOut.outsideFilter`); and what hangs from any of them through such
   * a lookup, held back with them (`leftOut.withoutParent`) or left aside
   * with them. Run for real, a dry run counted 157 records, the run wrote
   * 106: 34 orphan prices sent and refused, and the lines and quotes under an
   * opportunity of a closed type. Another counted an opportunity of a record
   * type the target lacked, which the run sent with the source's id, and the
   * target refused. Counted to write, the children of a parent outside its
   * filter were held back by the run, as failed, which ended partial.
   *
   * The rows of the closed types and those of the types the target lacks
   * are read apart, each said with its own reason; so are the orphans and
   * the rows outside a filter, and what hangs from each.
   *
   * Read by id from the source, parents first, as the run will meet them:
   * the rows of the closed types (`RecordTypeId IN …`), the orphans (`Field
   * NOT IN (SELECT Id FROM Parent)`), those outside the parent's filter
   * (`Field NOT IN (SELECT Id FROM Parent WHERE (filter))`, less the
   * orphans), then the rows under each (`Field IN
   * …`), {@link HELD_AT_THE_GATE_MOST} ids at most — past them the rows under
   * are counted in, said too many rather than too few. A read the source
   * refuses counts nothing out: the run finds those rows as it writes. The
   * rows told are held back by the run as told here.
   *
   * @returns What its gate prices of these reads: the requests they sent, a
   *   page per 2 000 ids of each, and per object the lookups its rows may
   *   not leave empty, which the run reads by id as it writes each page
   *   (`rowsHeldInTheWholeOrg`), past the most ids it reads too. Unpriced,
   *   a dry run said fewer requests of the source than its run sent.
   */
  private async heldAtTheGate(
    state: ExecutionState,
    runOrder: readonly ForgeGraphNode[],
    objects: Array<{
      objectApiName: string;
      counted: ForgeCountedObject;
      leftOut?: ForgeRowsLeftOut;
      leftEmpty?: ForgeLookupLeftEmpty[];
    }>,
  ): Promise<HeldAtTheGateReads> {
    const { config } = state;
    const written = runOrder.filter(
      (node) =>
        node.included &&
        state.writtenObjects.has(node.objectApiName) &&
        !config.referenceDataObjects.has(node.objectApiName),
    );
    const turn = new Map(written.map((node, at) => [node.objectApiName, at]));
    /** Per object, the ids held back and why, in the order told. */
    const told = new Map<string, Map<string, 'held' | ParentNotWritten>>();
    /** Per object, how many of them are of a closed record type. */
    const ofTypes = new Map<string, number>();
    /** Per object, how many of them are of a record type the target has none of. */
    const ofLacking = new Map<string, number>();
    let left = HELD_AT_THE_GATE_MOST;
    /** Per object, the lookups written empty for a record told, and their rows. */
    const leftEmpty = new Map<string, ForgeLookupLeftEmpty[]>();
    /** The ids told left aside for a record outside its object's filter, or under one so left aside. */
    const outside = new Set<string>();
    /** Tell `id` held back or left aside, unless told already or past the most ids: whether it was. */
    const tell = (object: string, id: string, why: 'held' | ParentNotWritten): boolean => {
      const ids = told.get(object) ?? new Map<string, 'held' | ParentNotWritten>();
      if (ids.has(id) || left <= 0) return false;
      ids.set(id, why);
      told.set(object, ids);
      left--;
      return true;
    };
    const reads: HeldAtTheGateReads = { requests: 0, lookups: new Map() };
    /** The ids `idsUnder` reads, its pages counted among the gate's requests. */
    const idsUnder = async (object: string, condition: string): Promise<string[] | undefined> => {
      const ids = await this.idsUnder(state, object, condition);
      reads.requests += Math.max(1, Math.ceil((ids?.length ?? 0) / ROWS_PER_PAGE));
      return ids;
    };
    for (const node of written) {
      if (this.isAborted) break;
      const object = node.objectApiName;
      // A sample's plan held back and left aside what it drew already: read
      // by its ids, nothing of it is held back one by one again.
      if (state.sample?.drawn.has(object)) continue;
      if (left > 0 && this.streamsNode(node, state)) {
        const types = await this.recordTypesOfTable(state, node);
        if (types && types.closed.length > 0 && this.typesHeldRowByRow(state, types)) {
          // Read apart, those of a closed type, then those the target lacks:
          // the gate says each with its own reason.
          const lacking = new Set(types.lackingInSource);
          for (const [inSource, counts] of [
            [types.closedInSource.filter((type) => !lacking.has(type)), ofTypes],
            [types.lackingInSource, ofLacking],
          ] as const) {
            const list = inSource.map((type) => `'${type}'`).join(', ');
            if (!list) continue;
            const before = told.get(object)?.size ?? 0;
            for (const id of (await idsUnder(object, `RecordTypeId IN (${list})`)) ?? []) {
              tell(object, id, 'held');
            }
            counts.set(object, (told.get(object)?.size ?? 0) - before);
          }
        }
      }
      const fields = await this.deps
        .describeFields(state.sourceOrgId, object)
        .catch((): FieldInfo[] => []);
      for (const f of fields) {
        const [parent] = f.referenceTo ?? [];
        const before = parent === undefined ? undefined : turn.get(parent);
        if (
          !f.isReference ||
          (f.referenceTo ?? []).length !== 1 ||
          before === undefined ||
          before >= (turn.get(object) ?? 0) ||
          !f.createable ||
          (config.fieldExclusions[object] ?? []).includes(f.name) ||
          !isRequiredLookup(object, f.name, f.nillable)
        ) {
          continue;
        }
        reads.lookups.set(object, (reads.lookups.get(object) ?? 0) + 1);
        // Past the most ids it reads, the run finds the rest as it writes.
        if (left <= 0) continue;
        const field = assertSoqlIdentifier(f.name);
        const parentObject = assertSoqlIdentifier(parent);
        const orphans = await idsUnder(
          object,
          `${field} != null AND ${field} NOT IN (SELECT Id FROM ${parentObject})`,
        );
        for (const id of orphans ?? []) {
          tell(object, id, {
            field: f.name,
            parentObject: parent,
            reason: notInTheSource(f.name, parent),
          });
        }
        // A parent read through a filter: the run writes the records under
        // it alone, and a row naming another is left aside as no copy of the
        // run writes it. Read after the orphans, which it finds too, so that
        // each is said with its own reason; not when they could not be read.
        const filter = config.objectSoqlFilters?.[parent];
        if (filter && orphans !== undefined) {
          const outsideIt = await idsUnder(
            object,
            `${field} != null AND ${field} NOT IN (SELECT Id FROM ${parentObject} WHERE (${filter}))`,
          );
          for (const id of outsideIt ?? []) {
            const why = {
              field: f.name,
              parentObject: parent,
              reason: outsideTheFilter(f.name, parent),
            };
            if (tell(object, id, why)) outside.add(id);
          }
        }
        const above = told.get(parent);
        if (!above || above.size === 0) continue;
        const heldAbove = [...above].filter(([, why]) => why === 'held').map(([id]) => id);
        const asideAbove = [...above]
          .filter(([id, why]) => why !== 'held' && !outside.has(id))
          .map(([id]) => id);
        const outsideAbove = [...above].filter(([id]) => outside.has(id)).map(([id]) => id);
        const under = {
          field: f.name,
          parentObject: parent,
          reason: leftAsideUnder(f.name, parent),
        };
        for (const [ids, why, ofTheFilter] of [
          [heldAbove, 'held', false],
          [asideAbove, under, false],
          [outsideAbove, under, true],
        ] as const) {
          for (const list of idLists(ids)) {
            if (left <= 0) break;
            for (const id of (await idsUnder(object, `${field} IN (${list})`)) ?? []) {
              if (tell(object, id, why) && ofTheFilter) outside.add(id);
            }
          }
        }
      }
      // The lookups its rows may leave empty that name a record told held
      // back or left aside: written empty (`heldByTheRun`), the rows written
      // all the same. Counted, its dry run says what its run does: run for
      // real, 162 tasks naming an opportunity of a closed record type were
      // counted written, and went with the source's id.
      for (const f of fields) {
        if (
          !f.isReference ||
          f.name === 'RecordTypeId' ||
          !f.createable ||
          (config.fieldExclusions[object] ?? []).includes(f.name) ||
          ((f.referenceTo ?? []).length === 1 && isRequiredLookup(object, f.name, f.nillable))
        ) {
          continue;
        }
        const named = new Set<string>();
        for (const parent of f.referenceTo ?? []) {
          const above = parent === object ? undefined : told.get(parent);
          if (!above || above.size === 0) continue;
          for (const list of idLists([...above.keys()])) {
            const ids = await idsUnder(object, `${assertSoqlIdentifier(f.name)} IN (${list})`);
            for (const id of ids ?? []) named.add(id);
          }
        }
        // A row held back or left aside itself is not written at all.
        for (const id of told.get(object)?.keys() ?? []) named.delete(id);
        if (named.size === 0) continue;
        const empty = leftEmpty.get(object) ?? [];
        empty.push({ field: f.name, rows: named.size });
        leftEmpty.set(object, empty);
      }
    }
    for (const entry of objects) {
      const empty = leftEmpty.get(entry.objectApiName);
      if (empty) entry.leftEmpty = empty;
    }
    for (const entry of objects) {
      const ids = told.get(entry.objectApiName);
      if (!ids || ids.size === 0) continue;
      const types = ofTypes.get(entry.objectApiName) ?? 0;
      const lacking = ofLacking.get(entry.objectApiName) ?? 0;
      const held = [...ids.values()].filter((why) => why === 'held').length;
      const ofTheFilter = [...ids.keys()].filter((id) => outside.has(id)).length;
      const aside = ids.size - held - ofTheFilter;
      const rows = Math.max(0, entry.counted.rows - ids.size);
      const persons = entry.counted.personAccounts;
      entry.counted = {
        rows,
        ...(persons !== undefined && Math.min(persons, rows) > 0
          ? { personAccounts: Math.min(persons, rows) }
          : {}),
      };
      entry.leftOut = {
        ...entry.leftOut,
        ...(types > 0 ? { heldBack: (entry.leftOut?.heldBack ?? 0) + types } : {}),
        ...(lacking > 0
          ? { recordTypeNotInTarget: (entry.leftOut?.recordTypeNotInTarget ?? 0) + lacking }
          : {}),
        ...(held - types - lacking > 0 ? { withoutParent: held - types - lacking } : {}),
        ...(aside > 0 ? { noParentInSource: aside } : {}),
        ...(ofTheFilter > 0 ? { outsideFilter: ofTheFilter } : {}),
      };
    }
    for (const ids of told.values()) {
      for (const [id, why] of ids) state.heldInTheOrg.set(id, why);
    }
    return reads;
  }

  /**
   * Of a clone of the whole org, the prices its write leaves out for another
   * of the source's (`settlePriceCurrencies`), counted out of what its gate
   * is shown and said apart (`leftOut.currencyReplaced`): a price in a
   * currency the target does not hold active, of a product and book the
   * source prices in the currency it would go in — the target's corporate
   * one, or the one the user mapped its own to — which the run writes in its
   * place. Run for real, a dry run counted 13 prices and the run wrote 10:
   * three GBP prices went as the USD price of the same product and book.
   *
   * Read from the source as the run reads its prices, whole, the fields the
   * settling reads alone, up to {@link HELD_AT_THE_GATE_MOST} of them; the
   * rows the gate holds back or leaves aside left out, counted already
   * (`heldInTheOrg`). A read the source refuses counts nothing out, as the
   * currencies of an org that cannot be read.
   *
   * @returns The requests its reads of the source sent: a page per 2 000
   *   prices, and the read of the source's currencies when it sent it.
   */
  private async pricesReplacedAtTheGate(
    state: ExecutionState,
    objects: Array<{
      objectApiName: string;
      counted: ForgeCountedObject;
      leftOut?: ForgeRowsLeftOut;
    }>,
  ): Promise<number> {
    const entry = objects.find((o) => o.objectApiName === PRICEBOOK_ENTRY_OBJECT);
    if (!entry || entry.counted.rows <= 0 || !state.standardPricebookId) return 0;
    // Past the most rows the gate reads, counted in: too many rather than too few.
    if ((state.counted.get(PRICEBOOK_ENTRY_OBJECT) ?? 0) > HELD_AT_THE_GATE_MOST) return 0;
    const fields = await this.deps
      .describeFields(state.sourceOrgId, PRICEBOOK_ENTRY_OBJECT)
      .catch((): FieldInfo[] => []);
    if (!fields.some((f) => f.name === PRICEBOOK_ENTRY_CURRENCY_FIELD)) return 0;
    const columns = [
      'Id',
      PRICEBOOK_ENTRY_BOOK_FIELD,
      PRICEBOOK_ENTRY_PRODUCT_FIELD,
      PRICEBOOK_ENTRY_CURRENCY_FIELD,
      ...(fields.some((f) => f.name === 'IsActive') ? ['IsActive'] : []),
      ...(state.sellingModels && fields.some((f) => f.name === PRICEBOOK_ENTRY_SELLING_MODEL_FIELD)
        ? [PRICEBOOK_ENTRY_SELLING_MODEL_FIELD]
        : []),
    ];
    const filter = this.filterOf(state, PRICEBOOK_ENTRY_OBJECT);
    const sample = state.sample;
    let read: Record<string, unknown>[];
    try {
      read = sample?.drawn.has(PRICEBOOK_ENTRY_OBJECT)
        ? await this.rowsOfThePlan(state, sample, PRICEBOOK_ENTRY_OBJECT, columns)
        : await this.readWholeOf(
            state,
            PRICEBOOK_ENTRY_OBJECT,
            `SELECT ${columns.join(', ')} FROM ${PRICEBOOK_ENTRY_OBJECT}` +
              (filter ? ` WHERE ${filter}` : ''),
          );
    } catch (err) {
      logger.warn(
        `[forge] the prices replaced in another currency could not be counted at the gate: ${extractErrorMessage(err)}`,
      );
      return 1;
    }
    const pages = Math.max(1, Math.ceil(read.length / ROWS_PER_PAGE));
    const currenciesUnread = state.currencies === undefined;
    const prices = read.filter((row) => !state.heldInTheOrg.has(String(row['Id'])));
    const input = await this.priceCurrencyInput(state, prices, fields);
    const sent =
      pages + (currenciesUnread && state.currencies !== undefined ? CURRENCY_REQUESTS_MOST : 0);
    if (!input) {
      // A target of one currency takes one price per product of a book: the
      // others stand for it (`keptPrices`), counted out as the write leaves
      // them out. Its currency read here is one request more.
      const unread = state.oneCurrency === undefined;
      const key = await this.pricesKeyOf(state);
      if (!key.oneCurrency) return sent;
      const left = Math.min(entry.counted.rows, keptPricebookEntries(prices, key).standsFor.length);
      if (left > 0) {
        entry.counted = { ...entry.counted, rows: entry.counted.rows - left };
        entry.leftOut = { ...entry.leftOut, currencyReplaced: left };
      }
      return sent + (unread && this.deps.orgCurrency ? 1 : 0);
    }
    const replaced = Math.min(entry.counted.rows, settlePriceCurrencies(input, []).standsFor.size);
    if (replaced === 0) return sent;
    entry.counted = { ...entry.counted, rows: entry.counted.rows - replaced };
    entry.leftOut = { ...entry.leftOut, currencyReplaced: replaced };
    return sent;
  }

  /**
   * The ids of the rows of `objectApiName` the run reads that meet
   * `condition`, under its filter and after the checkpoint of the run it
   * resumes; undefined when the source would not answer.
   */
  private async idsUnder(
    state: ExecutionState,
    objectApiName: string,
    condition: string,
  ): Promise<string[] | undefined> {
    const resumed = state.config.stream?.resumeAfter.get(objectApiName);
    const filter = this.filterOf(state, objectApiName);
    const terms = [
      ...(filter ? [`(${filter})`] : []),
      ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
      condition,
    ];
    try {
      const rows = await this.readWholeOf(
        state,
        objectApiName,
        `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${terms.join(' AND ')}`,
      );
      return rows.map((row) => String(row['Id']));
    } catch (err) {
      logger.warn(
        `[forge] the ${objectApiName} records held back could not be counted at the gate: ${extractErrorMessage(err)}`,
      );
      return undefined;
    }
  }

  /**
   * What a clone of the whole org tells its gate besides the counts
   * ({@link WholeOrgBoundary}): how its writes go, by object, and the
   * objects it writes by REST whatever their number; the text of its emails,
   * which takes their storage and no count says; the files it may copy; the
   * requests its reads of the source take still; the nodes it reads whole
   * whose rows are past the bound of such a read; and the phone numbers past
   * those the fiction holds. Each read is the source's — the target's
   * duplicate rules but — counted among the run's requests as the others are.
   *
   * @param objects - What the gate is shown of each object, as counted.
   * @param readWhole - The nodes the run reads whole, and their rows.
   * @param written - The nodes it writes: what it reads of each, and whether whole.
   * @param held - What its reads of the rows it holds back one by one sent,
   *   and the lookups the run reads by id as it writes (`heldAtTheGate`).
   */
  private async measureTheWholeOrg(
    state: ExecutionState,
    objects: ReadonlyArray<{ objectApiName: string; counted?: ForgeCountedObject }>,
    readWhole: ReadonlyArray<{ objectApiName: string; rows: number }>,
    written: ReadonlyArray<{ node: ForgeGraphNode; read: number; whole: boolean }>,
    held?: HeldAtTheGateReads,
  ): Promise<WholeOrgBoundary> {
    const { config } = state;
    const bound = config.stream?.wholeReadBound;
    const over =
      bound === undefined
        ? []
        : readWhole
            .filter(({ rows }) => rows > bound)
            .map(({ objectApiName, rows }) => ({ objectApiName, rows, bound }));
    const whole = new Set(written.filter((w) => w.whole).map((w) => w.node.objectApiName));
    const { writes, restOnly } = await this.writesOfTheWholeOrg(state, objects, whole);
    // An email takes the size of its text, which no count says.
    const emails = written.find(
      ({ node }) => node.objectApiName === EMAIL_MESSAGE && node.included,
    );
    const counted = objects.find((o) => o.objectApiName === EMAIL_MESSAGE)?.counted?.rows ?? 0;
    const emailTextBytes =
      emails && counted > 0 ? await this.emailBytesOf(state, emails.node) : undefined;
    const files = config.files
      ? await this.filesOfTheOrg(state, config.files.maxFileBytes)
      : undefined;
    const blanked = config.keepContactPoints
      ? 0
      : await this.phoneNumbersPastTheFiction(state, written);
    // Run for real, ten person accounts went in as business accounts in a
    // target without any: the run said it, its dry run did not.
    const persons = objects.find((o) => o.objectApiName === ACCOUNT)?.counted?.personAccounts ?? 0;
    const asBusiness =
      persons > 0 && (await this.personAccountsInTarget(state)) === false ? persons : 0;
    return {
      writes,
      ...(restOnly ? { restOnly } : {}),
      ...(emailTextBytes !== undefined ? { emailTextBytes } : {}),
      ...(config.files ? { files: files ?? { unmeasured: true as const } } : {}),
      sourceReads:
        (await this.sourceReadsOf(state, written, readWhole, files)) +
        idReadsAsItWrites(written, held?.lookups),
      ...(held && held.requests > 0 ? { heldReads: held.requests } : {}),
      ...(over.length > 0 ? { readWholeOver: over } : {}),
      ...(blanked > 0 ? { contactPointsBlanked: blanked } : {}),
      ...(asBusiness > 0 ? { personAccountsAsBusiness: asBusiness } : {}),
    };
  }

  /**
   * How the writes of a clone of the whole org go, per object it writes, as
   * its count says it: see `WholeOrgBoundary.writes`. By REST alone for a run
   * that sends no job, and for the objects the run writes so whatever their
   * number — those a job cannot write, and those an active duplicate rule of
   * the target watches, which no job can waive (`bulkTransportOf`): asked of
   * the target here on a dry run, which sends no job and would write so.
   *
   * @param whole - The objects the run reads whole, written in one go.
   * @returns The writes, and of a run that sends jobs the objects it writes
   *   by REST whatever their number (`WholeOrgBoundary.restOnly`).
   */
  private async writesOfTheWholeOrg(
    state: ExecutionState,
    objects: ReadonlyArray<{ objectApiName: string; counted?: ForgeCountedObject }>,
    whole: ReadonlySet<string>,
  ): Promise<{ writes: WholeOrgBoundary['writes']; restOnly?: ReadonlySet<string> }> {
    const { config } = state;
    const sendsJobs = config.writeApi === 'auto' && this.deps.bulkWriteRecords !== undefined;
    const restOnly: ReadonlySet<string> =
      (await this.restOnlyOfTheWholeOrg(state)) ?? new Set<string>();
    const window = config.stream?.writeWindow ?? config.stream?.pageSize ?? ROWS_PER_PAGE;
    const writes = objects.map(({ objectApiName, counted }) => {
      const rows = Math.max(0, counted?.rows ?? 0);
      const asJobs = sendsJobs && !restOnly.has(objectApiName);
      // A window — the whole object, read whole — goes in jobs of a job's
      // worth at most, the rest of it under the threshold by REST.
      const sizes = whole.has(objectApiName)
        ? [rows]
        : [
            ...Array.from({ length: Math.floor(rows / window) }, () => window),
            ...(rows % window > 0 ? [rows % window] : []),
          ];
      let jobs = 0;
      let jobRows = 0;
      for (const size of asJobs ? sizes : []) {
        for (let start = 0; start < size; start += FORGE_BULK_JOB_ROWS) {
          const chunk = Math.min(FORGE_BULK_JOB_ROWS, size - start);
          if (chunk < FORGE_BULK_MIN_ROWS) continue;
          jobs++;
          jobRows += chunk;
        }
      }
      return { objectApiName, rows, jobs, jobRows, restRows: rows - jobRows };
    });
    return sendsJobs ? { writes, restOnly } : { writes };
  }

  /**
   * The objects a clone of the whole org that sends jobs writes by REST
   * whatever their number (`WholeOrgBoundary.restOnly`): its transport's, or,
   * of a simulation, those no job writes and those an active duplicate rule
   * of the target watches — the standard rules' when the target will not
   * say —, read once for the cut of its sample and its gate. Undefined for a
   * run that sends no job.
   */
  private restOnlyOfTheWholeOrg(state: ExecutionState): Promise<ReadonlySet<string> | undefined> {
    const sendsJobs = state.config.writeApi === 'auto' && this.deps.bulkWriteRecords !== undefined;
    if (!sendsJobs) return Promise.resolve(undefined);
    if (state.bulk) return Promise.resolve(state.bulk.restOnly);
    state.restOnlyRead ??= (async () => {
      const watched = await this.deps
        .duplicateRuleObjects?.(state.targetOrgId)
        .catch((): undefined => undefined);
      return new Set([...FORGE_REST_ONLY_OBJECTS, ...(watched ?? DUPLICATE_RULE_FALLBACK_OBJECTS)]);
    })();
    return state.restOnlyRead;
  }

  /**
   * The requests a clone of the whole org's reads of the source take still:
   * see `WholeOrgBoundary.sourceReads`. The emails on a case, read again once
   * their tasks are written, are counted by the emails that name a task, or
   * by every email when the source will not count them.
   */
  private async sourceReadsOf(
    state: ExecutionState,
    written: ReadonlyArray<{ node: ForgeGraphNode; read: number }>,
    readWhole: ReadonlyArray<{ objectApiName: string; rows: number }>,
    files: { count: number } | undefined,
  ): Promise<number> {
    const pages = (rows: number): number =>
      Math.max(1, Math.ceil(Math.max(0, rows) / ROWS_PER_PAGE));
    const readOnce = new Map<string, number>();
    for (const { node, read } of written) readOnce.set(node.objectApiName, read);
    for (const { objectApiName, rows } of readWhole) readOnce.set(objectApiName, rows);
    let requests = 0;
    for (const [objectApiName, rows] of readOnce) {
      const node = written.find((w) => w.node.objectApiName === objectApiName)?.node;
      // An object of a sample's plan: by its ids, or its table's cursor,
      // the cheaper, as the run reads it (`readOfThePlan`).
      requests +=
        state.sample?.drawn.has(objectApiName) && node
          ? (await this.readOfThePlan(state, state.sample, node, rows)).requests
          : pages(rows);
    }
    if (state.names) requests += await namesAheadRequests(readOnce, this.namesRead(state));
    const emails = written.find(({ node }) => node.objectApiName === EMAIL_MESSAGE);
    const tasks = written.find(({ node }) => node.objectApiName === TASK);
    if (emails && emails.read > 0 && tasks) {
      const counted = await this.countOf(state, EMAIL_MESSAGE, 'ActivityId != null');
      const naming = Math.min(counted ?? emails.read, emails.read);
      const related = written.some(({ node }) => node.objectApiName === EMAIL_RELATION);
      requests += pages(naming) + emailTaskSourceReads(tasks.read, naming, related);
    }
    if (state.config.files) {
      const count = files?.count ?? 0;
      // Each kind listed a page at a time, the links of each 200 Salesforce
      // Files read, and each file's content.
      requests += WHOLE_ORG_FILES.length + Math.ceil(count / ROWS_PER_PAGE);
      requests += Math.ceil(count / FILE_LINKS_AT_ONCE) + count;
    }
    return requests;
  }

  /**
   * The rows of a node under the run's filter, as a count says, or
   * discovery's count when the count fails or the deps count nothing.
   */
  private async rowsOf(state: ExecutionState, node: ForgeGraphNode): Promise<number> {
    return (await this.countOf(state, node.objectApiName)) ?? node.recordCount;
  }

  /**
   * How many rows of `objectApiName` the source holds under the run's filter
   * and `extra`, read as the object is (`readOptionsOf`); undefined when the
   * count fails or the deps count nothing.
   */
  private async countOf(
    state: ExecutionState,
    objectApiName: string,
    extra?: string,
  ): Promise<number | undefined> {
    const countRecords = this.deps.countRecords;
    if (!countRecords) return undefined;
    const filter = this.filterOf(state, objectApiName);
    const terms = [...(filter ? [`(${filter})`] : []), ...(extra ? [extra] : [])];
    const where = terms.length > 0 ? ` WHERE ${terms.join(' AND ')}` : '';
    const soql = `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}${where}`;
    const options = this.readOptionsOf(state, objectApiName);
    try {
      return await (options
        ? countRecords(state.sourceOrgId, soql, options)
        : countRecords(state.sourceOrgId, soql));
    } catch {
      return undefined;
    }
  }

  /**
   * The data storage the emails a clone of the whole org writes take: the
   * size of their text, which no count says and one email may hold a hundred
   * thousand characters of. Read page by page — the id and the text fields
   * the run writes, under its filter, after where a run it resumes stopped —
   * and summed a page at a time, never held. Undefined when the read fails:
   * the gate then measures the emails by their count.
   */
  private async emailBytesOf(
    state: ExecutionState,
    node: ForgeGraphNode,
  ): Promise<number | undefined> {
    const object = node.objectApiName;
    try {
      const fields = await this.deps.describeFields(state.sourceOrgId, object);
      const texts = emailTextFieldsOf(fields, state.config.fieldExclusions[object]);
      if (texts.length === 0) return 0;
      const sample = state.sample;
      if (sample?.drawn.has(object)) {
        let planned = 0;
        const rows = await this.rowsOfThePlan(
          state,
          sample,
          object,
          ['Id', ...texts.map((f) => f.name)],
          state.config.stream?.resumeAfter.get(object)?.lastId,
        );
        for (const row of rows) {
          for (const [name, value] of Object.entries(row)) {
            if (name !== 'Id' && typeof value === 'string') {
              planned += Buffer.byteLength(value, 'utf8');
            }
          }
        }
        return planned;
      }
      const resumed = state.config.stream?.resumeAfter.get(object);
      const filter = this.filterOf(state, object);
      const terms = [
        ...(filter ? [`(${filter})`] : []),
        ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
      ];
      const where = terms.length > 0 ? ` WHERE ${terms.join(' AND ')}` : '';
      const columns = ['Id', ...texts.map((f) => f.name)].join(', ');
      let bytes = 0;
      const pages = pagesOfStatement(
        this.deps,
        state.sourceOrgId,
        `SELECT ${columns} FROM ${assertSoqlIdentifier(object)}${where} ORDER BY Id`,
        state.config.stream?.pageSize,
        undefined,
        this.readOptionsOf(state, object),
      );
      try {
        for await (const page of pages) {
          for (const row of page) {
            for (const [name, value] of Object.entries(row)) {
              if (name !== 'Id' && typeof value === 'string') {
                bytes += Buffer.byteLength(value, 'utf8');
              }
            }
          }
          if (this.isAborted) break;
        }
      } finally {
        await pages.return(undefined);
      }
      return bytes;
    } catch (err) {
      logger.warn(
        '[forge] the size of the emails could not be read — measured by their count: ' +
          extractErrorMessage(err),
      );
      return undefined;
    }
  }

  /**
   * The files a clone of the whole org may copy, as the source sums them:
   * the latest version of each Salesforce File kept in Salesforce, and each
   * attachment, within `maxFileBytes` — and how many are past it; of a run
   * taken up, those still to copy. Summed by the org (`SUM`), or, refused so,
   * page by page; undefined when neither answers, which the gate is told
   * (`WholeOrgBoundary.files`).
   */
  private async filesOfTheOrg(
    state: ExecutionState,
    maxFileBytes: number,
  ): Promise<
    { bytes: number; count: number; attachments: number; overCeiling: number } | undefined
  > {
    let bytes = 0;
    let count = 0;
    let attachments = 0;
    let overCeiling = 0;
    for (const { object, counted, size, where } of WHOLE_ORG_FILES) {
      // Of a run taken up, those after the last page the parts before copied.
      const at = state.config.stream?.resumeAfter.get(checkpointKey(counted, FILES_PASS));
      const after = at && SALESFORCE_ID.test(at.lastId) ? `Id > '${at.lastId}'` : '';
      const within = [where, `${size} <= ${maxFileBytes}`, after].filter(Boolean).join(' AND ');
      const past = [where, `${size} > ${maxFileBytes}`].filter(Boolean).join(' AND ');
      const summed = at?.done
        ? { bytes: 0, count: 0 }
        : await this.sumOfFiles(state, object, size, within);
      if (!summed) return undefined;
      bytes += summed.bytes;
      count += summed.count;
      if (object === 'Attachment') attachments = summed.count;
      const beyond = await this.deps
        .countRecords?.(state.sourceOrgId, `SELECT COUNT() FROM ${object} WHERE ${past}`)
        .catch((): undefined => undefined);
      overCeiling += beyond ?? 0;
    }
    return { bytes, count, attachments, overCeiling };
  }

  /** The bytes and number of the files of `object` under `where`: see `filesOfTheOrg`. */
  private async sumOfFiles(
    state: ExecutionState,
    object: string,
    size: string,
    where: string,
  ): Promise<{ bytes: number; count: number } | undefined> {
    try {
      const [row] = await this.deps.queryRecords(
        state.sourceOrgId,
        `SELECT SUM(${size}) total, COUNT(Id) n FROM ${object} WHERE ${where}`,
      );
      const total = Number(row?.['total'] ?? 0);
      const n = Number(row?.['n'] ?? 0);
      if (Number.isFinite(total) && Number.isFinite(n)) return { bytes: total, count: n };
    } catch {
      // Summed page by page instead: an org may refuse to sum a large table.
    }
    try {
      let bytes = 0;
      let count = 0;
      const pages = pagesOfStatement(
        this.deps,
        state.sourceOrgId,
        `SELECT Id, ${size} FROM ${object} WHERE ${where} ORDER BY Id`,
        state.config.stream?.pageSize,
      );
      try {
        for await (const page of pages) {
          for (const row of page) {
            const value = row[size];
            bytes += typeof value === 'number' && Number.isFinite(value) ? value : 0;
            count++;
          }
          if (this.isAborted) break;
        }
      } finally {
        await pages.return(undefined);
      }
      return { bytes, count };
    } catch (err) {
      logger.warn(
        `[forge] the files of ${object} could not be measured: ${extractErrorMessage(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Of a clone of the whole org that neutralizes the contact points it
   * writes, the phone numbers past the `FICTIONAL_NUMBERS` the fiction holds,
   * at most: each field of each object it writes that the neutralizer gives
   * a fictional number to (`contactPointFieldsOf`) — a phone field, and a
   * text its API name gives to a phone, `Mobile_Phone__c` of type string —
   * counted where it holds a value, under the run's filter. The same number
   * takes one fictional number however often it is met, so this says too
   * much rather than too little. A field the source will not count — a long
   * text, which SOQL cannot filter on — is counted as many times as the
   * object has rows read. One thing it cannot count: a text holding two
   * numbers or more, counted as one. An object whose fields cannot be read is
   * left out.
   */
  private async phoneNumbersPastTheFiction(
    state: ExecutionState,
    written: ReadonlyArray<{ node: ForgeGraphNode; read: number }>,
  ): Promise<number> {
    let numbers = 0;
    for (const { node, read } of written) {
      if (read === 0 || this.isAborted) continue;
      const object = node.objectApiName;
      const left = new Set(state.config.fieldExclusions[object] ?? []);
      const fields = await this.deps
        .describeFields(state.sourceOrgId, object)
        .catch((): FieldInfo[] => []);
      const kept = fields.filter((field) => field.createable && !left.has(field.name));
      for (const field of contactPointFieldsOf(kept)) {
        if (field.kind !== 'phone') continue;
        const held = await this.countOf(
          state,
          object,
          `${assertSoqlIdentifier(field.name)} != null`,
        );
        numbers += Math.min(held ?? read, read);
      }
    }
    return Math.max(0, numbers - FICTIONAL_NUMBERS);
  }

  /**
   * What a count says the run will write of `node`, and what it reads of it:
   * see `countBeforeWrite`. The rows the run it retries wrote are taken off
   * what it writes, as are those of an object held back whole for a record
   * type closed to the user the run writes as; it reads them all the same.
   */
  private async countToWrite(
    state: ExecutionState,
    node: ForgeGraphNode,
  ): Promise<{
    read: number;
    counted: ForgeCountedObject;
    leftOut?: ForgeRowsLeftOut;
    /** The table holds more rows than the cap on each object lets the run read. */
    capped?: true;
    /** The table holds more rows than the run reads of it, by the cap or the ceiling. */
    partial?: true;
  }> {
    const object = node.objectApiName;
    const streamed = this.streamsNode(node, state);
    const resumed = streamed ? state.config.stream?.resumeAfter.get(object) : undefined;
    // Archived activities counted as they are read: see `readsArchived`.
    const filter = this.filterOf(state, object);
    const options = this.readOptionsOf(state, object);
    const countRecords = this.deps.countRecords;
    const count = async (extra?: string): Promise<number | undefined> => {
      if (!countRecords) return undefined;
      const terms = [
        ...(filter ? [`(${filter})`] : []),
        ...(extra ? [extra] : []),
        ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
      ];
      const where = terms.length > 0 ? ` WHERE ${terms.join(' AND ')}` : '';
      const soql = `SELECT COUNT() FROM ${assertSoqlIdentifier(object)}${where}`;
      try {
        return await (options
          ? countRecords(state.sourceOrgId, soql, options)
          : countRecords(state.sourceOrgId, soql));
      } catch {
        return undefined;
      }
    };
    const bound = this.readBound(state, node);
    const left = bound === undefined ? undefined : Math.max(0, bound - (resumed?.read ?? 0));
    const table = await count();
    const total = table ?? node.recordCount;
    const read = left === undefined ? total : Math.min(total, left);
    // The cap, not the ceiling, is what stops the read short of the table.
    const cap = capOnEachObject(state.config);
    const capLeft = cap === undefined ? undefined : Math.max(0, cap - (resumed?.read ?? 0));
    const capped = capLeft !== undefined && left === capLeft && total > capLeft;
    // Held back whole before its first page: nothing of it is written.
    // A clone of the whole org writes the rows of its open types: the gate
    // counts the others out (`heldAtTheGate`).
    const types = streamed ? await this.recordTypesOfTable(state, node) : undefined;
    if (types && types.closed.length > 0 && !this.typesHeldRowByRow(state, types)) {
      return {
        read,
        counted: { rows: 0 },
        ...(read > 0 ? { leftOut: heldForTheirTypes(types.closed, read) } : {}),
      };
    }
    const writtenBefore = Math.min(read, await this.writtenBeforeOf(state, node, resumed));
    // The standard price book is matched to the target's, never written (see
    // `readNode`): counted out, and said. Counted in, a whole org's dry run
    // said two price books to write, and the run wrote one.
    const linkedToTarget =
      object === PRICEBOOK_OBJECT
        ? Math.min(read - writtenBefore, await this.standardBookOfTheTable(state, count))
        : 0;
    const { rows, leftOut } = await rowsSent(
      object,
      { read, writtenBefore, linkedToTarget, by: state.leftToThePlatform },
      count,
    );
    const takenUp = resumed ? { takenUp: true as const } : {};
    const counted = (personAccounts?: number): ForgeCountedObject =>
      personAccounts === undefined ? { rows, ...takenUp } : { rows, personAccounts, ...takenUp };
    const partial = read < total;
    const answer = (personAccounts?: number) => ({
      read,
      counted: counted(personAccounts),
      ...(leftOut ? { leftOut } : {}),
      ...(capped ? { capped: true as const } : {}),
      ...(partial ? { partial: true as const } : {}),
    });
    if (object !== ACCOUNT && object !== CONTACT) return answer();
    const fields = await this.deps
      .describeFields(state.sourceOrgId, object)
      .catch((): FieldInfo[] => []);
    if (!fields.some((field) => field.name === 'IsPersonAccount')) return answer();
    const persons = await count('IsPersonAccount = true');
    const ofPersons = persons === undefined ? undefined : Math.min(persons, rows);
    if (object !== CONTACT || persons === undefined || table === undefined) {
      return answer(ofPersons);
    }
    // The contacts the platform writes with their person accounts, which the
    // write links to and never sends, as a run read whole leaves them out of
    // its gate (`withoutWhatThePlatformWrites`): counted, the gate of a table
    // of person accounts held --max-total to twice what the run wrote. Of a
    // table the run reads part of, only those it surely reads and writes:
    // the rows it leaves unread, and those the run it retries wrote, may all
    // be persons'. Taken as business accounts, persons' contacts go as any.
    const business = await this.personContactsTakenAsBusinessAtTheGate(state, count);
    if (business === undefined) return answer(ofPersons);
    const byThePlatform = Math.max(0, persons - business - (table - read) - writtenBefore);
    if (byThePlatform === 0) return answer(ofPersons);
    const others = (ofPersons ?? 0) - byThePlatform;
    return {
      read,
      counted: {
        rows: rows - byThePlatform,
        ...(others > 0 ? { personAccounts: others } : {}),
        ...takenUp,
      },
      leftOut: { ...leftOut, byThePlatform },
      ...(capped ? { capped: true as const } : {}),
      ...(partial ? { partial: true as const } : {}),
    };
  }

  /**
   * Whether the table of price books a count says the run reads holds the
   * source's standard price book, which the run matches to the target's and
   * never writes: 1 or 0. Under no filter it does, the run having read its id
   * from the table; under one, the count says. None for a run that matched
   * none, or whose run it retries linked it already.
   *
   * @param count - Counts the rows of the table under the run's filter and a condition of its own.
   */
  private async standardBookOfTheTable(
    state: ExecutionState,
    count: (extra: string) => Promise<number | undefined>,
  ): Promise<number> {
    const id = state.standardPricebookId;
    if (!id || !SALESFORCE_ID.test(id) || state.config.writtenBefore.has(id)) return 0;
    if (!this.filterOf(state, PRICEBOOK_OBJECT)) return 1;
    return Math.min(1, (await count(`Id = '${id}'`)) ?? 0);
  }

  /**
   * Of the contacts of person accounts a count says a run read page by page
   * will write, how many go with an account the target takes as a business
   * one — and so are sent as any contact is — as `takenAsBusinessAccounts`
   * tells them of rows: every one, when an account goes in with the type the
   * target gives and that type is a business account's; those of an account
   * whose record type is mapped to a business account's type, counted.
   * Undefined when none of them is surely the platform's, and every one is
   * counted: the target has no person accounts, may not have any, or takes
   * every account as a business one; or the count failed.
   *
   * @param count - Counts the rows of the contacts' table under the run's
   *   filter and a condition of its own.
   */
  private async personContactsTakenAsBusinessAtTheGate(
    state: ExecutionState,
    count: (extra: string) => Promise<number | undefined>,
  ): Promise<number | undefined> {
    if ((await this.personAccountsInTarget(state)) !== true) return undefined;
    const personTypes = await this.personRecordTypesInTarget(state);
    if (!personTypes) return 0;
    const { config } = state;
    const accountFields = await this.deps
      .describeFields(state.sourceOrgId, ACCOUNT)
      .catch((): FieldInfo[] => []);
    const recordTypeWritten =
      accountFields.some((field) => field.name === 'RecordTypeId' && field.createable) &&
      !(config.fieldExclusions[ACCOUNT] ?? []).includes('RecordTypeId') &&
      config.fieldMappings[ACCOUNT]?.['RecordTypeId'] === undefined;
    if (!recordTypeWritten) {
      const given = givenRecordTypeId(
        (await this.objectInfoOf(state.targetOrgId, ACCOUNT))?.recordTypes,
      );
      return given !== undefined && !personTypes.has(given.slice(0, 15)) ? undefined : 0;
    }
    const toBusiness = (config.recordTypeMappings ?? [])
      .filter((m) => !personTypes.has(m.targetId.slice(0, 15)))
      .map((m) => m.sourceId);
    if (toBusiness.length === 0) return 0;
    // An id no statement can name leaves every one counted.
    if (!toBusiness.every((id) => SALESFORCE_ID.test(id))) return undefined;
    return count(
      `IsPersonAccount = true AND Account.RecordTypeId IN (${toBusiness.map((id) => `'${id}'`).join(', ')})`,
    );
  }

  /**
   * Of the ids `rows` carry in a lookup that the write sends (`carried`), at
   * an object no clone creates — a user, a queue — or outside the run, those
   * the target holds no record of: each id asked once a run, of the object it
   * is of, through the reads the run counts its calls by. An owner mapped to a
   * user of the target, and an id the run has a counterpart for, are not asked
   * about.
   *
   * A run of whole tables carries such ids as read (`referenceFallback:
   * 'keep'`), which two sandboxes of one production share. Between two orgs
   * that do not share their users — two scratch orgs, a Developer Edition and
   * a sandbox — run for real, the target refused every row with
   * INVALID_CROSS_REFERENCE_KEY on its owner, and between two unrelated orgs
   * every contact of a table copied alone with
   * INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY on its account. An id the
   * target could not be asked about, a query refused, is carried as before.
   */
  private async idsTheTargetLacks(
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
    rows: readonly Record<string, unknown>[],
    carried: (field: string) => boolean,
    objectApiName?: string,
  ): Promise<ReadonlySet<string>> {
    const sent = fieldInfos.filter((field) => field.isReference && carried(field.name));
    return (await this.whatTheTargetHolds(state, sent, rows, objectApiName)).lacking;
  }

  /** What the target answers of the ids `rows` carry in `lookups`: see `idsTheTargetLacks`. */
  private whatTheTargetHolds(
    state: ExecutionState,
    lookups: readonly TargetHeldLookup[],
    rows: readonly Record<string, unknown>[],
    objectApiName?: string,
  ): Promise<TargetHoldsAnswer> {
    return whatTheTargetHolds({
      ...(objectApiName === undefined ? {} : { objectApiName }),
      keyPrefixes: state.sourceKeyPrefixes,
      objectOf: (id, candidates) => this.objectOfSourceId(state, id, candidates),
      lookups,
      rows,
      ownerMappings: state.config.ownerMappings,
      outsideTheRun: (name) => this.isOutsideTheRun(state, name),
      readOf: (name) => this.readOf(state, name),
      mapped: (sourceId) => state.remapper.get(sourceId) !== undefined,
      known: state.targetHolds,
      refused: state.targetReadsRefused,
      // Asked of every call, so that no user the run keeps an answer for was
      // asked without its `IsActive`: see `inactiveOwnersToLeaveOut`.
      inactive: state.inactiveUsers,
      query: rowsHeldBy(this.deps, state.targetOrgId),
      neverCopied: (name) => neverCopiedIn(state, name),
    });
  }

  /**
   * The owners `rows` name that the target holds inactive, when the user the
   * run writes as may not give a record an inactive owner (Update Records
   * with Inactive Owners): what the write sends a row without, the platform
   * giving it that user (`cleanNodeRecords`). None when the insert does not
   * carry the owner, when no row names one the target holds inactive — the
   * permission is then never read — or when that user may: the owner goes as
   * read, as faithful a copy as the target takes.
   *
   * A sandbox made from a production holds the production's users, its
   * inactive ones inactive: carried, such an owner had the target refuse the
   * row (INACTIVE_OWNER_OR_USER), and every record under it for want of its
   * parent. What the target holds inactive is read with what it holds
   * (`idsTheTargetLacks`, called before this on the same rows); the
   * permission once a run, the first time it matters, which is after the
   * write gate and after the permission sets a run that mutes the target's
   * automation assigns. An owner mapped to a user of the target goes mapped.
   *
   * @param ownerCarried - Whether the insert sends the owner: createable in
   *   both orgs, neither excluded nor written under another name.
   */
  private async inactiveOwnersToLeaveOut(
    state: ExecutionState,
    rows: readonly Record<string, unknown>[],
    ownerCarried: boolean,
  ): Promise<ReadonlySet<string> | undefined> {
    if (!ownerCarried || state.inactiveUsers.size === 0) return undefined;
    const owners = inactiveOwnersOf(rows, state.inactiveUsers, state.config.ownerMappings);
    if (owners.size === 0) return undefined;
    if (await state.writesInactiveOwners()) return undefined;
    return owners;
  }

  /**
   * Whether the run neither writes nor links to records of an object, which
   * the target has: one the user left out, one no node holds, one the target
   * takes no insert of. Not one that failed in the run, whose lookups are
   * emptied whatever they name (`cleanNodeRecords`).
   */
  private isOutsideTheRun(state: ExecutionState, objectApiName: string): boolean {
    return (
      !state.writtenObjects.has(objectApiName) &&
      !state.failedObjects.has(objectApiName) &&
      !state.notInTarget.has(objectApiName)
    );
  }

  /** The ids the run read of an object it writes, once it has read all it will of it. */
  private readOf(state: ExecutionState, name: string): Pick<ReadIds, 'has'> | undefined {
    // The emails that wait for their task are read after it: see `emailsInTwoPasses`.
    const ended = state.turnsEnded.has(name) && (name !== EMAIL_MESSAGE || state.taskTurnOver);
    return state.writtenObjects.has(name) &&
      !state.failedObjects.has(name) &&
      (ended || state.readsEverythingFirst)
      ? state.idsRead
      : undefined;
  }

  /**
   * Count, for the run's reports, the cleaned rows of `objectApiName` written
   * without a lookup at an object outside the run, per lookup with the object
   * it names: see `lookupsOutsideTheRunReports`.
   */
  private noteLookupsOutsideTheRun(
    state: ExecutionState,
    objectApiName: string,
    fieldInfos: readonly FieldInfo[],
    cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsOutsideTheRun' | 'source'>>,
  ): void {
    const rows = countLookupsOutsideTheRun(new Map(), cleaned);
    if (rows.size === 0) return;
    const lookups =
      state.lookupsOutsideTheRun.get(objectApiName) ?? new Map<string, LookupOutsideTheRun>();
    for (const [field, count] of rows) {
      const named = fieldInfos.find((info) => info.name === field)?.referenceTo;
      const ids = cleaned.flatMap(({ lookupsOutsideTheRun, source }) =>
        lookupsOutsideTheRun?.includes(field) ? [String(source[field])] : [],
      );
      const entry = lookups.get(field);
      const objects = objectsTheTargetLacks(named, ids, state.sourceKeyPrefixes, entry?.parent);
      lookups.set(field, { parent: objects ?? field, rows: (entry?.rows ?? 0) + count });
    }
    state.lookupsOutsideTheRun.set(objectApiName, lookups);
  }

  /**
   * Count, for the run's reports, the cleaned rows of `objectApiName` written
   * without a lookup at a record the run holds back or leaves aside, per
   * lookup with the object it names: the one it can name, or, of one that
   * can name several, the one the key prefix of the first id it named is of.
   * See `lookupsHeldBackReports`.
   */
  private async noteLookupsHeldBack(
    state: ExecutionState,
    objectApiName: string,
    fieldInfos: readonly FieldInfo[],
    cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsHeldBack' | 'source'>>,
  ): Promise<void> {
    const rows = countLookupsHeldBack(new Map(), cleaned);
    if (rows.size === 0) return;
    const lookups =
      state.lookupsHeldBack.get(objectApiName) ?? new Map<string, LookupOutsideTheRun>();
    for (const [field, count] of rows) {
      const entry = lookups.get(field) ?? {
        parent: await this.parentNamed(state, fieldInfos, field, cleaned),
        rows: 0,
      };
      entry.rows += count;
      lookups.set(field, entry);
    }
    state.lookupsHeldBack.set(objectApiName, lookups);
  }

  /** The object a lookup of `cleaned` held back names: see `noteLookupsHeldBack`. */
  private async parentNamed(
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
    field: string,
    cleaned: ReadonlyArray<Pick<CleanedRecord, 'lookupsHeldBack' | 'source'>>,
  ): Promise<string> {
    const targets = fieldInfos.find((info) => info.name === field)?.referenceTo ?? [];
    if (targets.length === 1) return targets[0];
    const named = cleaned.find((row) => row.lookupsHeldBack?.includes(field))?.source[field];
    const written = targets.filter((target) => state.writtenObjects.has(target));
    if (typeof named === 'string' && written.length > 0) {
      const objectOf = await this.sourceKeyPrefixes(state, new Set(written));
      const object = objectOf.get(named.slice(0, 3));
      if (object) return object;
    }
    return targets[0] ?? field;
  }

  /**
   * The rows of a run of whole tables that cannot be written for want of their
   * parent, by index: through a lookup they may not leave empty, at an object
   * outside the run, each names a record the target holds none of
   * (`idsTheTargetLacks`). One that names a user beside other objects is
   * `rowsOfNobodyThere`'s.
   *
   * Such a run carries the lookup as read, which two sandboxes of one
   * production share; between any other two orgs the target refuses the row
   * for the id it names nothing by. Held back before anything is written for
   * them, the rows are said and counted as failed, as the rows held back for
   * a parent the run did not write are (`rowsWithoutTheirParent`), in a
   * simulation as in a real run. A record-scoped run reads such a parent by
   * id instead (`readParentsOutsideTheGraph`), and a run that copies orphan
   * parents copies it: neither asks.
   *
   * @param carried - Whether the insert sends a lookup: what is asked about.
   */
  private async rowsWhoseParentTheTargetLacks(
    node: ForgeGraphNode,
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
    records: readonly Record<string, unknown>[],
    carried: (field: string) => boolean,
  ): Promise<Map<number, ParentNotWritten>> {
    const held = new Map<number, ParentNotWritten>();
    const { config } = state;
    if (config.referenceFallback !== 'keep' || config.expandOrphanParents) return held;
    const lookups = fieldInfos.filter((field) => {
      const targets = field.referenceTo ?? [];
      return (
        field.isReference &&
        carried(field.name) &&
        targets.some((o) => !neverCopiedIn(state, o) && this.isOutsideTheRun(state, o)) &&
        isRequiredLookup(node.objectApiName, field.name, field.nillable)
      );
    });
    if (lookups.length === 0 || records.length === 0) return held;
    const lacking = await this.idsTheTargetLacks(state, lookups, records, () => true);
    if (lacking.size === 0) return held;
    records.forEach((record, index) => {
      for (const field of lookups) {
        const id = record[field.name];
        if (typeof id !== 'string' || !lacking.has(id) || state.remapper.get(id)) continue;
        const parentObject =
          objectsTheTargetLacks(field.referenceTo, [id], state.sourceKeyPrefixes) ?? field.name;
        if (neverCopiedIn(state, parentObject)) continue;
        held.set(index, { field: field.name, parentObject, notInTarget: true });
        return;
      }
    });
    return held;
  }

  /**
   * Of a clone of the whole org, the rows of `records` sent with a record
   * type of `closed`, each with it: the record type as the row will be sent,
   * a decision that sends it to the object's default and the record type
   * mapping applied, as `recordTypesHeldBack` reads them.
   */
  private rowsOfClosedTypes(
    state: ExecutionState,
    node: ForgeGraphNode,
    records: readonly Record<string, unknown>[],
    closed: readonly UnavailableRecordTypeUse[],
  ): Map<Record<string, unknown>, ParentNotWritten> {
    const { config } = state;
    const byId = new Map(closed.map((use) => [use.recordTypeId, use]));
    let sent: Record<string, unknown>[] = records.map((r) => ({
      RecordTypeId:
        config.recordTypeDecisions.get(String(r['RecordTypeId']))?.to === null
          ? undefined
          : r['RecordTypeId'],
    }));
    if (state.recordTypeMapper && config.recordTypeMappings) {
      sent = state.recordTypeMapper.apply(sent, config.recordTypeMappings);
    }
    const out = new Map<Record<string, unknown>, ParentNotWritten>();
    records.forEach((row, index) => {
      const type = sent[index]?.['RecordTypeId'];
      const use = typeof type === 'string' ? byId.get(type) : undefined;
      if (use) {
        out.set(row, {
          field: 'RecordTypeId',
          parentObject: use.developerName,
          recordType: { ...use, objectApiName: node.objectApiName },
        });
      }
    });
    return out;
  }

  /**
   * Of a clone of the whole org, the rows of `records` that cannot be written
   * for what a lookup they may not leave empty names, at one object the run
   * writes and has had its turn: by index, those `held` back — the record it
   * names was held back by the run (`heldInTheOrg`), or is in the source and
   * did not go in — counted as failed, as the rows held back for want of
   * their parent are; and those left `aside`, whose record the source does
   * not hold, or holds outside the filter its object is read through, or
   * hangs from one so left aside, which no copy of the run writes.
   *
   * Run for real on a whole org, 34 prices of the sample catalog, which named
   * a price book and a product the source did not hold even among its deleted
   * records, were counted by the dry run, sent and refused, `REQUIRED_FIELD_
   * MISSING: Required fields are missing: [Pricebook2Id, Product2Id]`. Which
   * of the ids the run has no record for are in the source is read by id,
   * once a run each (`SELECT Id … WHERE Id IN …`) — under its object's
   * filter first, when it has one, then, of those not under it, whether the
   * source holds them at all —; a read the source refuses leaves them held
   * back, as rows whose parent did not go in. A row the gate found left aside
   * (`heldAtTheGate`) is left aside as the gate said.
   *
   * @param carried - Whether the insert sends a lookup: what is asked about.
   */
  private async rowsHeldInTheWholeOrg(
    node: ForgeGraphNode,
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
    records: readonly Record<string, unknown>[],
    carried: (field: string) => boolean,
  ): Promise<{ held: Map<number, ParentNotWritten>; aside: Map<number, ParentNotWritten> }> {
    const held = new Map<number, ParentNotWritten>();
    const aside = new Map<number, ParentNotWritten>();
    if (state.config.stream?.everything !== true || records.length === 0) return { held, aside };
    const lookups = requiredLookupsInTheRun(state, node.objectApiName, fieldInfos, carried);
    /** Of a sample, the rows held back for a record outside its plan. */
    const changed = new Set<number>();
    /** Per parent object, the ids no record of the run's stands for, and the rows that name them. */
    const unknown = new Map<string, Map<string, Array<{ index: number; field: string }>>>();
    records.forEach((record, index) => {
      const own = state.heldInTheOrg.get(String(record['Id']));
      if (own !== undefined && own !== 'held') {
        aside.set(index, own);
        return;
      }
      if (state.sample?.withoutStandard.has(idKey(String(record['Id'])))) {
        held.set(index, {
          field: PRICEBOOK_ENTRY_PRODUCT_FIELD,
          parentObject: PRICEBOOK_ENTRY_OBJECT,
          reason: STANDARD_CHANGED_SINCE_THE_SAMPLE,
        });
        changed.add(index);
        return;
      }
      for (const { field, parent } of lookups) {
        const id = record[field];
        if (typeof id !== 'string' || id === '' || state.remapper.get(id)) continue;
        // Of a sample, its plan says it at once: a record outside it means the
        // row changed since the plan was drawn, and goes neither orphan nor
        // with another; one gone from the source since leaves it aside.
        const sample = state.sample;
        if (sample?.drawn.has(parent)) {
          if (!this.inThePlan(sample, parent, id)) {
            held.set(index, {
              field,
              parentObject: parent,
              reason: changedSinceTheSample(field, parent),
            });
            changed.add(index);
          } else if (sample.gone.get(parent)?.has(idKey(id))) {
            aside.set(index, {
              field,
              parentObject: parent,
              reason: goneSinceTheSample(field, parent),
            });
          } else {
            held.set(index, { field, parentObject: parent });
          }
          return;
        }
        const known = state.heldInTheOrg.get(id);
        if (known === 'held') {
          held.set(index, { field, parentObject: parent });
          return;
        }
        if (known) {
          const reason =
            known === NOT_IN_THE_SOURCE
              ? notInTheSource(field, parent)
              : known === OUTSIDE_THE_FILTER
                ? outsideTheFilter(field, parent)
                : leftAsideUnder(field, parent);
          aside.set(index, { field, parentObject: parent, reason });
          return;
        }
        const ids =
          unknown.get(parent) ?? new Map<string, Array<{ index: number; field: string }>>();
        ids.set(id, [...(ids.get(id) ?? []), { index, field }]);
        unknown.set(parent, ids);
      }
    });
    for (const [parent, ids] of unknown) {
      // Of a parent read through a filter, the run wrote the records under it
      // alone: those it holds outside it are read apart from those it does
      // not hold, each said with its own reason. Read the filter's way only,
      // a row naming the south of regions filtered on the north was held
      // back as failed, its parent in the source and never written.
      const named = [...ids.keys()];
      const filter = state.config.objectSoqlFilters?.[parent];
      const under =
        filter === undefined ? undefined : await this.idsInTheSource(state, parent, named, filter);
      const rest = under ? named.filter((id) => !under.has(id.slice(0, 15))) : named;
      const inSource =
        rest.length > 0 ? await this.idsInTheSource(state, parent, rest) : new Set<string>();
      /** Why the rows naming `id` are left aside: none when they are held back. */
      const asideFor = (id: string): ParentNotWritten | undefined => {
        const key = id.slice(0, 15);
        if (under?.has(key) === true || inSource === undefined) return undefined;
        if (!inSource.has(key)) return NOT_IN_THE_SOURCE;
        return under ? OUTSIDE_THE_FILTER : undefined;
      };
      for (const [id, rows] of ids) {
        const why = asideFor(id);
        if (why) state.heldInTheOrg.set(id, why);
        for (const { index, field } of rows) {
          if (held.has(index) || aside.has(index)) continue;
          if (!why) held.set(index, { field, parentObject: parent });
          else
            aside.set(index, {
              field,
              parentObject: parent,
              reason:
                why === NOT_IN_THE_SOURCE
                  ? notInTheSource(field, parent)
                  : outsideTheFilter(field, parent),
            });
        }
      }
    }
    for (const index of held.keys()) aside.delete(index);
    if (changed.size > 0 && state.sample) {
      const object = node.objectApiName;
      state.sample.changed.set(object, (state.sample.changed.get(object) ?? 0) + changed.size);
    }
    return { held, aside };
  }

  /**
   * The ids of `objectApiName` among `ids` that the source holds — under
   * `filter`, when one is given — read by id under their fifteen characters;
   * undefined when the source would not say.
   */
  private async idsInTheSource(
    state: ExecutionState,
    objectApiName: string,
    ids: readonly string[],
    filter?: string,
  ): Promise<Set<string> | undefined> {
    const found = new Set<string>();
    const under = filter === undefined ? '' : `(${filter}) AND `;
    try {
      for (const list of idLists(ids)) {
        const rows = await this.deps.queryRecords(
          state.sourceOrgId,
          `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${under}Id IN (${list})`,
        );
        for (const row of rows) found.add(String(row['Id']).slice(0, 15));
      }
      return found;
    } catch (err) {
      logger.warn(
        `[forge] whether the source holds the ${objectApiName} records named could not be read: ${extractErrorMessage(err)}`,
      );
      return undefined;
    }
  }

  /**
   * The rows of `node`'s count the runs this one takes up or retries wrote:
   * those the journal it goes on in names of the object, and the ids the run
   * retried handed over, told from the object's key prefix in the source. Of
   * an object read after a checkpoint, those past it alone, as its count is.
   *
   * Of an object read through a filter, the ids handed over — the table of
   * the run retried, which the history keeps under the bound — are counted
   * through that filter in the source: what the run retried wrote of the
   * object is not all under it. A parent it read by id for the rows that
   * named it, outside the filter, carries the object's key prefix all the
   * same: counted as one of the filter's rows, it would make the rows left to
   * write fewer than the run then writes, and the gate holds the target's
   * storage to that count. Counted by prefix still when the source cannot be
   * asked.
   */
  private async writtenBeforeOf(
    state: ExecutionState,
    node: ForgeGraphNode,
    resumed: ForgeStreamCheckpoint | undefined,
  ): Promise<number> {
    const { writtenBefore } = state.config;
    const object = node.objectApiName;
    const fromTheJournal = state.store?.earlierRecordsOf(object, resumed !== undefined) ?? 0;
    if (!writtenBefore.handsSomeOver) return fromTheJournal;
    const prefix =
      (await this.objectInfoOf(state.sourceOrgId, object))?.keyPrefix ??
      state.sourceKeyPrefixes.get(object);
    if (!prefix) return fromTheJournal;
    const after = resumed && SALESFORCE_ID.test(resumed.lastId) ? resumed.lastId : undefined;
    const handed = writtenBefore.handedOver(prefix);
    const ids = after === undefined ? handed : handed.filter((id) => compareIds(id, after) > 0);
    const filter = state.config.objectSoqlFilters?.[object];
    const countRecords = this.deps.countRecords;
    if (!filter || ids.length === 0 || !countRecords) return fromTheJournal + ids.length;
    // Archived activities counted as they are read: see `readsArchived`.
    const options = this.readOptionsOf(state, object);
    const under = this.filterOf(state, object) ?? filter;
    try {
      let underTheFilter = 0;
      for (const list of idLists(ids)) {
        const soql = `SELECT COUNT() FROM ${assertSoqlIdentifier(object)} WHERE (${under}) AND Id IN (${list})`;
        underTheFilter += await (options
          ? countRecords(state.sourceOrgId, soql, options)
          : countRecords(state.sourceOrgId, soql));
      }
      return fromTheJournal + underTheFilter;
    } catch {
      return fromTheJournal + ids.length;
    }
  }

  /**
   * Read and write one object of a run read page by page: a page of its rows
   * read, that page written, then the next — so that the run holds a page of
   * rows whatever the table holds. Each page goes through the read and the
   * write a node read whole goes through; the object ends on one line, its
   * failure judged on all its pages as a node read whole is on its rows.
   * Between two pages a cancel stops the run, as between two calls. Each page
   * written is told to `onPage`: where the object stands, and what the page
   * created.
   *
   * Given a `pass`, the object is read a second time, after its turn: the
   * rows the pass reads, those of them it keeps, its own checkpoint and its
   * own line (see {@link StreamPass}). Nothing of the object's turn is judged
   * again: its record types, its cap, its keys.
   */
  private async streamNode(
    node: ForgeGraphNode,
    state: ExecutionState,
    pass?: StreamPass,
  ): Promise<void> {
    const object = node.objectApiName;
    const twoPassEmails = object === EMAIL_MESSAGE && state.emailsInTwoPasses && !pass;
    // The second pass of the emails follows this turn, whatever it reads.
    if (twoPassEmails) state.emailsFirstPassRan = true;
    const resumed = state.config.stream?.resumeAfter.get(checkpointKey(object, pass?.name));
    const cursor: NodeCursor = {
      ended: false,
      taken: 0,
      read: resumed?.read ?? 0,
      ...(resumed ? { resumeAfter: resumed.lastId, lastId: resumed.lastId } : {}),
      lost: lostSince(state, object, resumed),
      carry: emptyPageCarry(),
      ...(pass ? { pass } : {}),
    };
    const bound = pass ? undefined : this.readBound(state, node);
    // Read whole by the run it resumes: nothing left to read of it.
    if (resumed?.done && !pass) state.sample?.readToTheEnd.set(object, cursor.read);
    if (resumed?.done || (bound !== undefined && cursor.read >= bound)) return;
    // A record type closed to the user the run writes as holds the object
    // back whole, as a run that reads it whole holds it once every row is in.
    // Judged page by page, the pages before the one that carried it were
    // written and the rest held back: judged before the first page instead,
    // from the record types the table holds.
    const types = pass ? undefined : await this.recordTypesOfTable(state, node);
    if (types && types.closed.length > 0 && !this.typesHeldRowByRow(state, types)) {
      const rows = bound === undefined ? types.rows : Math.min(types.rows, bound - cursor.read);
      this.holdBackTableForRecordTypes(node, state, types, rows);
      return;
    }
    const expected = pass
      ? pass.expected
      : (state.counted.get(object) ?? tableRowsToRead(node, bound));
    cursor.carry.rowsLeft = pass
      ? () => Math.max(0, expected - cursor.carry.rows)
      : () => Math.max(0, expected - (cursor.read - (resumed?.read ?? 0)));
    const stoppedLabel = pass?.stopped ?? `Stopped ${node.objectApiName}`;
    state.cursors.set(object, cursor);
    try {
      // What an upsert matches every page by, judged on all of them first.
      const keys = pass ? undefined : await this.keysOfTheTable(state, node, cursor);
      if (keys) cursor.carry.tableKeys = keys;
      for (;;) {
        if (this.isAborted || this.target.gone) {
          // Stopped between two pages: the object ends on a line that says
          // what it wrote, and what it never read to send — or, its count all
          // read, as an object written whole ends, before the run stops.
          if (cursor.carry.pages > 0 && cursor.carry.rowsLeft() > 0) {
            this.stopStreamedNode(node, state, cursor.carry, 0, stoppedLabel);
          } else if (cursor.carry.pages > 0 && !(pass && cursor.carry.rows === 0)) {
            this.endStreamedNode(
              node,
              state,
              cursor.carry,
              this.endOfAStreamedNode(state, object, pass),
            );
          }
          if (!this.isAborted) this.target.stopIfGone();
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        if (!(await this.readNode(node, state, false, true))) break;
        // A pass writes the rows its read kept, as the emails that waited.
        const kept = pass ? (state.preread.get(object)?.records ?? []) : undefined;
        await this.writeNode(node, state, kept, cursor.carry);
        // The page did not all go: where the object stands stays before it.
        if (this.target.gone) continue;
        // The contacts the platform wrote with the person accounts of the page.
        if (object === ACCOUNT) await this.mapContactsOfPersonAccounts(state);
        await this.tellPage(state, node, cursor);
        if (cursor.ended) break;
      }
    } finally {
      state.cursors.delete(object);
      await cursor.pages?.return(undefined);
    }
    const readToItsEnd = cursor.ended && !cursor.failed && !cursor.cutShort;
    if (readToItsEnd && !pass) state.sample?.readToTheEnd.set(object, cursor.read);
    // Read to its end: a run that resumes this one reads nothing more of it.
    if (state.store && readToItsEnd && cursor.lastId) {
      state.store.checkpoint(
        object,
        { lastId: cursor.lastId, read: cursor.read, ...cursor.lost(), done: true },
        pass?.name,
      );
    }
    // A pass that kept none of the rows it read has nothing to add to the
    // object's line: the line of its turn ends it (`streamEmailsAfterTheirTask`).
    if (cursor.carry.pages > 0 && !cursor.failed && !(pass && cursor.carry.rows === 0)) {
      this.endStreamedNode(node, state, cursor.carry, this.endOfAStreamedNode(state, object, pass));
    }
    this.releaseRows(state, object);
  }

  /**
   * How the line that ends an object read page by page is said: as any
   * object's, but for the emails of a run that writes them in two passes,
   * whose first pass ends on a step that says how many of them wait for their
   * task, and whose second ends the object on the line of both (see
   * `endOfTheEmails`).
   */
  private endOfAStreamedNode(
    state: ExecutionState,
    objectApiName: string,
    pass?: StreamPass,
  ): StreamedNodeEnd {
    if (pass) return { ...pass.end, again: true };
    if (objectApiName !== EMAIL_MESSAGE || !state.emailsInTwoPasses) return {};
    const waiting = state.emailsLeftForTheirTask;
    return {
      say: this.endOfTheEmails(state, false),
      ...(waiting > 0 ? { note: `, ${waitingForTheirTask(waiting)}` } : {}),
    };
  }

  /**
   * The record types the table of a node read page by page holds that the
   * user the run writes as cannot use, and those the target has none of
   * (`typesTheTargetLacks`), with the rows of each, counted once a run under
   * the run's filter and after the checkpoint of the run it resumes (`SELECT
   * RecordTypeId, COUNT(Id) … GROUP BY RecordTypeId`), as the rows will be
   * sent: a decision that sends a type to the object's default leaves it
   * out, the record type mapping translates it.
   *
   * Counted only when the target has a record type closed to the user, or
   * the source one the target may have none of (`mayLackRecordTypes`), and
   * `RecordTypeId` is written at all; none then. Undefined when the count
   * could not be read: the pages are judged one by one, as before. Of a table
   * that holds more rows than the run reads of it, a closed record type the
   * count finds is looked for again in the rows the run reads, their record
   * types read in the order of their ids (`SELECT RecordTypeId … ORDER BY Id
   * LIMIT …`): one only past them holds nothing back. Where that read stops
   * short, the count of the whole table stands.
   */
  private recordTypesOfTable(
    state: ExecutionState,
    node: ForgeGraphNode,
  ): Promise<TableRecordTypes | undefined> {
    const object = node.objectApiName;
    let counted = state.tableRecordTypes.get(object);
    if (!counted) {
      counted = this.countRecordTypesOfTable(state, node);
      state.tableRecordTypes.set(object, counted);
    }
    return counted;
  }

  /** See `recordTypesOfTable`. */
  private async countRecordTypesOfTable(
    state: ExecutionState,
    node: ForgeGraphNode,
  ): Promise<TableRecordTypes | undefined> {
    const { config, sourceOrgId, targetOrgId } = state;
    const object = node.objectApiName;
    const target = await this.targetObjectInfoOf(state, object);
    const none: TableRecordTypes = {
      closed: [],
      rows: 0,
      target,
      closedInSource: [],
      lackingInSource: [],
    };
    if (!target) return none;
    if (
      !target.recordTypes.some((type) => !type.available && !type.master) &&
      !(await this.mayLackRecordTypes(state, object, target))
    ) {
      return none;
    }
    if ((config.fieldExclusions[object] ?? []).includes('RecordTypeId')) return none;
    if (config.fieldMappings[object]?.['RecordTypeId']) return none;
    try {
      const [sourceFields, targetSets] = await Promise.all([
        this.deps.describeFields(sourceOrgId, object),
        describeTargetFieldSets(this.deps.describeFields, targetOrgId, object).catch(
          () => undefined,
        ),
      ]);
      const sent = sourceFields.some((field) => field.name === 'RecordTypeId' && field.createable);
      if (!sent || (targetSets && !targetSets.creatable.has('RecordTypeId'))) return none;
      const resumed = config.stream?.resumeAfter.get(object);
      // Archived activities counted as they are read: see `readsArchived`.
      const filter = this.filterOf(state, object);
      const terms = [
        ...(filter ? [`(${filter})`] : []),
        ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
      ];
      const where = terms.length > 0 ? ` WHERE ${terms.join(' AND ')}` : '';
      const from = `FROM ${assertSoqlIdentifier(object)}${where}`;
      const answered = await this.readWholeOf(
        state,
        object,
        `SELECT RecordTypeId, COUNT(Id) n ${from} GROUP BY RecordTypeId`,
      );
      const rows = answered.reduce(
        (sum, row) => sum + (typeof row['n'] === 'number' && row['n'] > 0 ? row['n'] : 0),
        0,
      );
      const counted = parseRecordTypeCounts(answered);
      const usesOf = async (asSent: ReadonlyMap<string, number>) => [
        ...unavailableRecordTypeUses(object, asSent, target.recordTypes),
        ...(await this.typesTheTargetLacks(state, object, asSent, target)),
      ];
      const closed = await usesOf(this.recordTypesAsSent(state, counted));
      const closedInSource = (uses: readonly UnavailableRecordTypeUse[]): string[] => {
        const ids = new Set(uses.map((use) => use.recordTypeId));
        return [...counted.keys()].filter((type) =>
          [...this.recordTypesAsSent(state, [[type, 1]]).keys()].some((sent) => ids.has(sent)),
        );
      };
      const typesOf = (uses: UnavailableRecordTypeUse[], rows: number): TableRecordTypes => ({
        closed: uses,
        rows,
        target,
        closedInSource: closedInSource(uses),
        lackingInSource: closedInSource(uses.filter((use) => use.unmapped)),
      });
      // The table holds more rows than the run reads, and a closed record type
      // among them: judged on the rows the run reads, in the order of their
      // ids, as it reads them (`inIdOrder`). Judged on the whole table, a
      // closed type only past the most rows the run reads held back the rows
      // it reads, none of that type.
      const bound = this.readBound(state, node);
      const left = bound === undefined ? undefined : Math.max(0, bound - (resumed?.read ?? 0));
      if (closed.length > 0 && left !== undefined && rows > left) {
        const read = await this.recordTypesOfTheRowsRead(state, object, from, left);
        if (read) {
          return typesOf(await usesOf(this.recordTypesAsSent(state, read.counts)), read.rows);
        }
      }
      return typesOf(closed, rows);
    } catch {
      return undefined;
    }
  }

  /**
   * Each record type as the rows of it will be sent, with its rows: a
   * decision that sends a type to the object's default leaves it out, the
   * record type mapping translates it. See `recordTypesOfTable`.
   */
  private recordTypesAsSent(
    state: ExecutionState,
    counts: Iterable<[string, number]>,
  ): Map<string, number> {
    const { config } = state;
    const asSent = new Map<string, number>();
    for (const [sourceType, count] of counts) {
      if (config.recordTypeDecisions.get(sourceType)?.to === null) continue;
      let sentType: unknown = sourceType;
      if (state.recordTypeMapper && config.recordTypeMappings) {
        sentType = state.recordTypeMapper.apply(
          [{ RecordTypeId: sourceType }],
          config.recordTypeMappings,
        )[0]?.['RecordTypeId'];
      }
      if (typeof sentType !== 'string') continue;
      asSent.set(sentType, (asSent.get(sentType) ?? 0) + count);
    }
    return asSent;
  }

  /**
   * Of the record types `asSent` carries — each id as the write sends it,
   * with its rows — those no record type of the object in the target
   * carries (`recordTypesTheTargetLacks`), named by the source's describe.
   * Told only of a run that read both orgs' record types to map them, which
   * sends every one it could not map as the source holds it: one that could
   * not read them says why already, and sends them so.
   */
  private async typesTheTargetLacks(
    state: ExecutionState,
    objectApiName: string,
    asSent: ReadonlyMap<string, number>,
    target: TargetObjectInfo | null,
  ): Promise<UnavailableRecordTypeUse[]> {
    if (!state.recordTypeMapper || !state.config.recordTypeMappings) return [];
    if (!target || target.recordTypes.length === 0) return [];
    const lacking = recordTypesTheTargetLacks(objectApiName, asSent, target.recordTypes, []);
    if (lacking.length === 0) return [];
    const sourceTypes = await this.sourceRecordTypesOf(state, objectApiName);
    state.gaps?.knowRecordTypes(objectApiName, 'source', sourceTypes);
    return recordTypesTheTargetLacks(objectApiName, asSent, target.recordTypes, sourceTypes);
  }

  /**
   * Whether the source has a record type of `objectApiName` the target may
   * have none of, as the write would send it: of a run that maps record
   * types, one of the source's describe whose id the mapping leaves to no
   * record type of the target's. Read from the describes alone, which the
   * run holds already, before a count of the table's rows is asked for it.
   */
  private async mayLackRecordTypes(
    state: ExecutionState,
    objectApiName: string,
    target: TargetObjectInfo,
  ): Promise<boolean> {
    if (!state.recordTypeMapper || !state.config.recordTypeMappings) return false;
    if (target.recordTypes.length === 0) return false;
    const source = await this.objectInfoOf(state.sourceOrgId, objectApiName);
    const types = (source?.recordTypes ?? []).filter((type) => !type.master);
    if (types.length === 0) return false;
    const asSent = this.recordTypesAsSent(
      state,
      types.map((type): [string, number] => [type.recordTypeId, 1]),
    );
    return recordTypesTheTargetLacks(objectApiName, asSent, target.recordTypes, []).length > 0;
  }

  /**
   * The record types of the first `limit` rows of a table read page by page,
   * in the order of their ids, as the run reads them: `from` is the
   * statement's `FROM … WHERE …`, its filter and checkpoint, read as the
   * object's pages are (`readWholeOf`). Undefined when the read stopped short
   * of them, or failed: the table's count stands.
   */
  private async recordTypesOfTheRowsRead(
    state: ExecutionState,
    objectApiName: string,
    from: string,
    limit: number,
  ): Promise<{ counts: Map<string, number>; rows: number } | undefined> {
    let truncated = false;
    try {
      const read = await this.readWholeOf(
        state,
        objectApiName,
        `SELECT RecordTypeId ${from} ORDER BY Id LIMIT ${limit}`,
        () => {
          truncated = true;
        },
      );
      if (truncated) return undefined;
      const counts = new Map<string, number>();
      for (const row of read) {
        const type = row['RecordTypeId'];
        if (typeof type === 'string' && type !== '') counts.set(type, (counts.get(type) ?? 0) + 1);
      }
      return { counts, rows: read.length };
    } catch {
      return undefined;
    }
  }

  /**
   * Whether a clone of the whole org writes the rows of a table holding a
   * record type closed to the user it writes as whose type is open, holding
   * back only the others (`rowsOfClosedTypes`). Run for real, one opportunity
   * of 26 of a closed type held back the 26, and the 7 lines and quotes under
   * the 25 others with them, though the dry run counted those. Any other run
   * holds the object back whole, as before: a clone of records is the copy
   * of a whole, and a part of it written is not what was asked for. So is a
   * table whose every row is of a closed type.
   */
  private typesHeldRowByRow(state: ExecutionState, types: TableRecordTypes): boolean {
    if (state.config.stream?.everything !== true) return false;
    const closed = types.closed.reduce((sum, use) => sum + use.recordCount, 0);
    return types.rows > closed;
  }

  /**
   * Hold back whole, before its first page, an object read page by page whose
   * table holds a record type closed to the user the run writes as: failed,
   * every row of it counted, each record type with its rows and the change to
   * make in the target, as a run that reads the object whole holds it back.
   */
  private holdBackTableForRecordTypes(
    node: ForgeGraphNode,
    state: ExecutionState,
    types: TableRecordTypes,
    rows: number,
  ): void {
    const object = node.objectApiName;
    state.gaps?.knowRecordTypes(object, 'target', types.target?.recordTypes ?? []);
    for (const use of types.closed) state.gaps?.add(recordTypeGapOfUse(use, types.target));
    state.failedObjects.add(object);
    state.failedCount += rows;
    state.errors.push({
      objectApiName: object,
      stage: 'scope',
      failedCount: rows,
      attemptedCount: 0,
      samples: types.closed.map((use) => ({
        recordSummary: `RecordType=${use.developerName} (${use.recordCount} record${use.recordCount === 1 ? '' : 's'})`,
        messages: [recordTypeBlockedMessage(use)],
      })),
    });
    state.onProgress({
      objectName: object,
      status: 'error',
      progress: 100,
      message:
        `${heldBackWhole(object, rows, heldForExclusionsOf(state, object))}: ` +
        types.closed.map(recordTypeBlockedReason).join(' ') +
        ' Objects that cannot be written without it will be skipped.',
    });
  }

  /**
   * The next page of a node read page by page, from the statement its first
   * read opened: the ceiling cuts the page that would pass it, and says the
   * object truncated. None once the statement has no page left.
   *
   * Of a clone of the whole org, a page the org could not give is asked
   * again, from a statement opened anew after the last row the run has
   * (`fromHere`), up to {@link READ_RETRIES} times: at once when the cursor
   * expired — an org
   * keeps one some fifteen minutes unread, and a table of millions written a
   * job at a time leaves it longer than that between two pages — and after a
   * growing wait when the connection dropped or the org was briefly
   * unavailable. The rows a window held of the cursor and had not handed out
   * are read again with the rest; none the run has is read twice. Anything
   * else fails the read, as before.
   */
  private async nextPage(
    state: ExecutionState,
    node: ForgeGraphNode,
    cursor: NodeCursor,
    soql: string,
    fromHere?: (afterId: string) => string | undefined,
  ): Promise<Record<string, unknown>[]> {
    if (cursor.ended) return [];
    // A window of rows at a time when the run sets one — a job's worth, for a
    // run that writes through the Bulk API — else each page as it comes. An
    // object of a sample's plan reads the plan's ids alone.
    const sampled = state.sample?.drawn.has(node.objectApiName) ? state.sample : undefined;
    const open = (statement: string): AsyncGenerator<Record<string, unknown>[]> =>
      sampled
        ? this.pagesOfThePlan(state, sampled, node, cursor, statement)
        : pagesOfStatement(
            this.deps,
            state.sourceOrgId,
            statement,
            state.config.stream?.writeWindow ?? state.config.stream?.pageSize,
            () => state.truncatedObjects.add(node.objectApiName),
            this.readOptionsOf(state, node.objectApiName),
          );
    cursor.pages ??= open(soql);
    const retries = state.config.stream?.everything === true ? READ_RETRIES : 0;
    let next: IteratorResult<Record<string, unknown>[]>;
    for (let attempt = 0; ; attempt++) {
      try {
        next = await cursor.pages.next();
        break;
      } catch (err) {
        const expired = isExpiredCursor(err);
        if ((!expired && !isPassingFailure(err)) || attempt >= retries || this.isAborted) {
          throw err;
        }
        // Nothing handed out yet: the statement as first read.
        const again = cursor.lastId === undefined ? soql : fromHere?.(cursor.lastId);
        if (again === undefined) throw err;
        if (!expired) await sleep(READ_RETRY_DELAY_MS * 2 ** attempt);
        logger.warn(
          `[forge] ${node.objectApiName}: the source ${expired ? 'let its cursor expire' : 'did not answer'} ` +
            `after ${cursor.read} row(s) — reading on from the last one (${attempt + 1}/${retries}): ` +
            extractErrorMessage(err),
        );
        cursor.pages = open(again);
      }
    }
    if (next.done) {
      cursor.ended = true;
      return [];
    }
    cursor.taken++;
    let page = next.value;
    if (cursor.room !== undefined) {
      if (page.length > cursor.room) {
        // The statement asks one row past the bound: one there means the
        // table holds more than the run reads of it.
        page = page.slice(0, cursor.room);
        cursor.ended = true;
        (cursor.cutBy === 'cap' ? state.cappedObjects : state.truncatedObjects).add(
          node.objectApiName,
        );
      }
      cursor.room -= page.length;
    }
    cursor.read += page.length;
    const last = page[page.length - 1]?.['Id'];
    if (typeof last === 'string') cursor.lastId = last;
    return page;
  }

  /**
   * Every row of a statement of a node read whole: through the org's cursor,
   * a page at a time, when the run is given a page size — the diagnostic that
   * shows a paged read against a real org — and to the ceiling; otherwise
   * through `queryRecords`, whose bound is the deps'.
   *
   * A clone of the whole org reads so only what it reads whole — the price
   * catalog, an object mapped by name — bounded by `stream.wholeReadBound`,
   * which its gate held every such node to before anything was written
   * (`WholeOrgBoundary.readWholeOver`). A read that still meets the bound —
   * the table grew between the count and the read — fails the run
   * (`WholeReadPastBoundError`): read to the bound, the catalog would go in
   * part, and every line priced from the rest refused, without the run
   * saying why.
   */
  private async readWhole(
    state: ExecutionState,
    objectApiName: string,
    soql: string,
  ): Promise<Record<string, unknown>[]> {
    // An object of a sample's plan read whole — the catalog the sample does
    // not copy whole — is read by the plan's ids: no bound can cut it.
    const sample = state.sample;
    if (sample?.drawn.has(objectApiName)) {
      const select = /^SELECT (.+?) FROM /.exec(soql)?.[1]?.split(', ') ?? ['Id'];
      return this.rowsOfThePlan(state, sample, objectApiName, select, undefined, true);
    }
    let cut = false;
    const truncated = (): void => {
      cut = true;
      state.truncatedObjects.add(objectApiName);
    };
    const rows = await this.readWholeRows(state, objectApiName, soql, truncated);
    if (cut && state.config.stream?.everything === true) {
      throw new WholeReadPastBoundError(objectApiName, state.config.stream.wholeReadBound);
    }
    return rows;
  }

  /** The rows of {@link readWhole}, `truncated` told when a bound cut them short. */
  private async readWholeRows(
    state: ExecutionState,
    objectApiName: string,
    soql: string,
    truncated: () => void,
  ): Promise<Record<string, unknown>[]> {
    const { stream } = state.config;
    const pageSize = stream?.pageSize;
    const options = this.readOptionsOf(state, objectApiName);
    if ((pageSize === undefined && !options) || !this.deps.queryPages) {
      return this.deps.queryRecords(state.sourceOrgId, soql, truncated);
    }
    const most =
      (stream?.everything === true ? stream.wholeReadBound : stream?.ceiling) ??
      FORGE_QUERY_MAX_RECORDS;
    const rows: Record<string, unknown>[] = [];
    const pages = pagesOfStatement(
      this.deps,
      state.sourceOrgId,
      soql,
      pageSize,
      undefined,
      options,
    );
    try {
      for await (const page of pages) {
        rows.push(...page);
        if (rows.length > most) {
          truncated();
          return rows.slice(0, most);
        }
      }
    } finally {
      await pages.return(undefined);
    }
    return rows;
  }

  /**
   * The `LIMIT` of a node read page by page, and the rows the ceiling leaves
   * it: one row past the ceiling is asked, to know whether the table holds
   * more. Undefined for no bound.
   */
  private pagedLimit(state: ExecutionState, cursor: NodeCursor): number | undefined {
    const cap = capOnEachObject(state.config);
    const capped = cap === undefined ? undefined : cap - cursor.read;
    const ceiling = state.config.stream?.ceiling;
    const room = ceiling === undefined ? undefined : ceiling - cursor.read;
    if (room === undefined && capped === undefined) return undefined;
    // The nearer bound cuts the read: past the ceiling a truncation, past the
    // cap a cap, each said apart. `buildNodeQuery` asks for one row more.
    const ceilingCuts = room !== undefined && (capped === undefined || room < capped);
    cursor.room = Math.max(0, (ceilingCuts ? room : capped) ?? 0);
    cursor.cutBy = ceilingCuts ? 'ceiling' : 'cap';
    return Math.max(1, cursor.room);
  }

  /** Tell `onPage` where a node read page by page stands, and what its page created. */
  private async tellPage(
    state: ExecutionState,
    node: ForgeGraphNode,
    cursor: NodeCursor,
  ): Promise<void> {
    // Past rows a call that threw never sent, a run that takes this one up
    // would leave them out: it reads from before them, and writes none twice.
    if (state.store && cursor.lastId !== undefined && !cursor.cutShort) {
      state.shortOfRows.settle();
      state.store.checkpoint(
        node.objectApiName,
        { lastId: cursor.lastId, read: cursor.read, ...cursor.lost() },
        cursor.pass?.name,
      );
    }
    const onPage = state.config.stream?.onPage;
    if (!onPage) return;
    const rows = state.preread.get(node.objectApiName)?.records ?? [];
    const created = state.simulated
      ? []
      : rows.flatMap((row) => {
          const id = row['Id'];
          if (typeof id !== 'string' || !state.remapper.isCreated(id)) return [];
          const targetId = state.remapper.get(id);
          return targetId ? [{ sourceId: id, targetId }] : [];
        });
    await onPage({
      objectApiName: node.objectApiName,
      // Where a pass stands is no checkpoint of the object's read.
      ...(cursor.lastId !== undefined && !cursor.pass && !cursor.cutShort
        ? { checkpoint: { lastId: cursor.lastId, read: cursor.read, ...cursor.lost() } }
        : {}),
      created,
    });
  }

  /**
   * End an object read page by page on one line, as the write of a node read
   * whole ends it, and judge its failure on every page: one whose rows mostly
   * failed, held back whole, or of which nothing was sent for want of what it
   * needs, is failed, and what cannot be written without it is skipped. Its
   * pages' reports of the rows the target refused, and of the rows it held,
   * go as one, as a node read whole has them.
   */
  private endStreamedNode(
    node: ForgeGraphNode,
    state: ExecutionState,
    carry: PageCarry,
    end: StreamedNodeEnd = {},
  ): void {
    const { config } = state;
    const onProgress = end.say ?? state.onProgress;
    const object = node.objectApiName;
    this.mergePageReports(state, object, carry);
    this.saySentOnTheirOwn(state, carry.sentOnTheirOwn, carry.onTheirOwnWhy);
    // The rows held back for an exclusion were said by the object's turn.
    const excluded = end.again ? [] : heldForExclusionsOf(state, object);
    const heldOfNode = end.again ? undefined : state.heldForExclusions.get(object);
    const held = [...heldOfCarry(carry), ...excluded];
    const heldCount = heldBackCount(held);
    const fail = (message: string): void => {
      state.failedObjects.add(object);
      onProgress({ objectName: object, status: 'error', progress: 100, message });
    };
    if (carry.heldWhole !== undefined) {
      fail(
        `${heldBackWhole(object, carry.heldWholeRows, excluded)}: ${carry.heldWhole}` +
          ' Objects that cannot be written without it will be skipped.',
      );
      return;
    }
    if (carry.rows === 0 && heldOfNode && heldOfNode.size > 0) {
      fail(nothingWrittenMessage(object, heldOfNode));
      return;
    }
    const settled = settledOfCarry(carry);
    if (
      carry.personContactsUnlinked > 0 &&
      carry.withTheirAccount === 0 &&
      carry.sent === 0 &&
      carry.writtenBefore === 0 &&
      carry.withoutParent === 0
    ) {
      fail(
        `${heldBackWhole(object, carry.personContactsUnlinked, excluded)}: every record is a ` +
          "person account's contact, which the platform writes with its account, and the run " +
          'has none of them in the target. Objects that cannot be written without it will be ' +
          'skipped.',
      );
      return;
    }
    // Every row held back, none of the relations left to the platform: see `PrivateContacts`.
    const leftNone =
      object !== ACCOUNT_CONTACT_RELATION || !state.privateContacts.leftAnyToThePlatform();
    if (
      settled === 0 &&
      carry.failed === 0 &&
      carry.sent === 0 &&
      carry.withoutParent > 0 &&
      leftNone
    ) {
      fail(
        `${heldBackWhole(object, carry.withoutParent, excluded)}: ${everyRecordOfThePagesHeldBack(carry.held.keys())} ` +
          'Objects that cannot be written without it will be skipped.',
      );
      return;
    }
    const total = settled + carry.failed;
    const failureRate = total > 0 ? carry.failed / total : 0;
    const onlyAlreadyExists = carry.failed > 0 && carry.alreadyExists === carry.failed;
    const failedNode =
      carry.failed > 0 && !onlyAlreadyExists && (settled === 0 || failureRate > 0.5);
    // The picklist values and the currencies not written as read.
    const picklists =
      picklistChangesNote(carry.picklists.list()) +
      currencyReplacementsNote(carry.currencies.list()) +
      lookupsNotCarriedNote(carry.lookupsNotCarried) +
      ownersInactiveNote(carry.ownersInactive) +
      lookupsOutsideTheRunNote(carry.lookupsOutsideTheRun) +
      lookupsHeldBackNote(carry.lookupsHeldBack) +
      pricesSwappedNote(state, object);
    const withoutFields =
      writtenWithoutFieldsNote(carry.writtenWithoutFields) +
      listPricesNote(state.pricesWritten, object);
    // Its rows sent in smaller calls after a limit of the target's automation.
    const sentSmaller = sentSmallerNote(state, object);
    const readById = readAsParentsNote(state, object);
    const ownNote = ownSentNote(carry.sentOnTheirOwn);
    if (failedNode) {
      if (settled > 0) state.failedInPart.add(object);
      fail(
        settled === 0
          ? noneWrittenWords(object, carry.failed, heldCount, carry.neverSent) +
              `${ofThemHeldBack(held)}${ownNote}${picklists}${readById}`
          : `${carry.failed + heldCount}/${total + heldCount} ${object} records failed (>50%)` +
              `${ofThemNeverSent(carry.neverSent)}${ofThemHeldBack(held)}${ownNote}${picklists}${withoutFields}${sentSmaller}${readById}` +
              PART_FAILED,
      );
      return;
    }
    const flagsNotKept = flagsNotKeptOfCarry(carry);
    onProgress({
      objectName: object,
      status: 'done',
      progress: 100,
      message:
        `${end.label ?? `${config.dryRun ? 'Simulated' : 'Completed'} ${object}`}: ` +
        `${pagedCounts(config, object, carry, held, outsideTheSampleSaid(state, object))}${end.note ?? ''}` +
        `${ownNote}${flagsNotKept}${picklists}${withoutFields}${sentSmaller}` +
        `${leftToThePlatformNote(state, object)}${readById}`,
    });
  }

  /**
   * End an object read page by page that a cancel stopped, between two pages
   * or before a call of one, on a line of its own: what its pages wrote,
   * linked, held back and failed, and the rows the cancel kept from the
   * target — those of the page it stopped in never sent, and those it never
   * read, as its count says them. Stopped, not done; one whose rows mostly
   * failed stays a failure.
   */
  private stopStreamedNode(
    node: ForgeGraphNode,
    state: ExecutionState,
    carry: PageCarry,
    notSentOfPage: number,
    stopped: string,
  ): void {
    const object = node.objectApiName;
    const notSent = notSentOfPage + carry.rowsLeft();
    countNotSent(state, object, notSent);
    this.mergePageReports(state, object, carry);
    this.saySentOnTheirOwn(state, carry.sentOnTheirOwn, carry.onTheirOwnWhy);
    const held = [...heldOfCarry(carry), ...heldForExclusionsOf(state, object)];
    const settled = settledOfCarry(carry);
    const total = settled + carry.failed;
    const failedNode =
      carry.failed > 0 &&
      carry.alreadyExists !== carry.failed &&
      (settled === 0 || carry.failed / total > 0.5);
    if (failedNode) state.failedObjects.add(object);
    if (failedNode && settled > 0) state.failedInPart.add(object);
    state.onProgress({
      objectName: object,
      status: failedNode ? 'error' : 'stopped',
      progress: 100,
      message:
        `${stopped}: ${pagedCounts(state.config, object, carry, held, outsideTheSampleSaid(state, object))}, ` +
        `${notSent} not sent` +
        `${ownSentNote(carry.sentOnTheirOwn)}${flagsNotKeptOfCarry(carry)}` +
        `${picklistChangesNote(carry.picklists.list())}` +
        `${currencyReplacementsNote(carry.currencies.list())}` +
        `${lookupsNotCarriedNote(carry.lookupsNotCarried)}` +
        `${ownersInactiveNote(carry.ownersInactive)}` +
        `${lookupsOutsideTheRunNote(carry.lookupsOutsideTheRun)}` +
        `${lookupsHeldBackNote(carry.lookupsHeldBack)}${pricesSwappedNote(state, object)}` +
        `${writtenWithoutFieldsNote(carry.writtenWithoutFields)}` +
        `${listPricesNote(state.pricesWritten, object)}${leftToThePlatformNote(state, object)}`,
    });
  }

  /**
   * The reports a page at a time left of an object, as one: the rows held
   * back for want of their parent, the rows the target refused, across its
   * calls, and the rows it already held.
   */
  private mergePageReports(state: ExecutionState, objectApiName: string, carry: PageCarry): void {
    if (carry.withoutParent > 0 && !carry.withoutParentSaid) {
      const report: ExecutionObjectError = {
        objectApiName,
        stage: 'scope',
        failedCount: carry.withoutParent,
        attemptedCount: 0,
        samples: samplesOfParentsNotWritten(carry.withoutParentGroups, state.failedObjects),
      };
      // Where a node read whole has it: before what the target refused of it.
      const at = state.errors.findIndex(
        (error) => error.objectApiName === objectApiName && error.stage === 'insert',
      );
      if (at === -1) state.errors.push(report);
      else state.errors.splice(at, 0, report);
      carry.withoutParentSaid = true;
    }
    const refused = state.errors.filter(
      (error) => error.objectApiName === objectApiName && error.stage === 'insert',
    );
    if (refused.length > 0) {
      const [first] = refused;
      const merged: ExecutionObjectError = {
        ...first,
        failedCount: refused.reduce((sum, error) => sum + error.failedCount, 0),
        // Every row the object's calls sent, those of pages the target took
        // whole included, as a node written whole counts them.
        attemptedCount: carry.succeeded + carry.updated + carry.linked + carry.failed,
        samples: refused.flatMap((error) => error.samples).slice(0, PAGED_SAMPLES_KEPT),
        ...carry.neverSent,
      };
      const at = state.errors.indexOf(first);
      const rest = state.errors.filter((error) => !refused.includes(error));
      rest.splice(at, 0, merged);
      state.errors.splice(0, state.errors.length, ...rest);
    }
    const existing = state.existingRecords.filter((entry) => entry.objectApiName === objectApiName);
    if (existing.length > 1) {
      const toCreated = existing.reduce((sum, entry) => sum + (entry.linkedToCreated ?? 0), 0);
      const merged: ExistingRecordReport = {
        objectApiName,
        linked: existing.reduce((sum, entry) => sum + entry.linked, 0),
        ...(toCreated > 0 ? { linkedToCreated: toCreated } : {}),
        unidentified: existing.reduce((sum, entry) => sum + entry.unidentified, 0),
      };
      const at = state.existingRecords.indexOf(existing[0]);
      const rest = state.existingRecords.filter((entry) => !existing.includes(entry));
      rest.splice(at, 0, merged);
      state.existingRecords.splice(0, state.existingRecords.length, ...rest);
    }
  }

  /**
   * Put records of an object with a status lifecycle — an order, a contract —
   * whose status is past Draft in at the target's Draft status, and keep the
   * status each had, by payload index.
   *
   * Run between two sandboxes, an activated order was refused — "for a new or
   * cloned order, choose Draft" — and its items, its actions and its item
   * group after it, for want of the order. An order takes its products only
   * as a draft, so the status goes back once every node is written. Frozen
   * and Autopilot learnt the rule first; the target's own categories say
   * which statuses are drafts. A run that cannot read them, or cannot write
   * the status back, or writes nothing, leaves the records as they are — and
   * so are those of `statusAsSent`, by index, left (`fitToTheRecordsHeld`).
   */
  private async startAsDrafts(
    state: ExecutionState,
    objectApiName: string,
    records: Record<string, unknown>[],
    statusAsSent?: ReadonlySet<number>,
  ): Promise<Map<number, string>> {
    const drafts = new Map<number, string>();
    if (state.config.dryRun) return drafts;
    const known = await this.lifecycleOf(state, objectApiName);
    if (!known) return drafts;
    records.forEach((record, index) => {
      const draft = draftStartOf(record['Status'], known);
      if (!draft || statusAsSent?.has(index)) return;
      drafts.set(index, String(record['Status']));
      record['Status'] = draft;
    });
    return drafts;
  }

  /**
   * The target's statuses of an object with a status lifecycle, and their
   * categories, read once a run — or nothing when the run gives no record of
   * it a status back: the object has no lifecycle, the target will not say
   * which statuses are drafts, or the run cannot write a status back.
   */
  private async lifecycleOf(
    state: ExecutionState,
    objectApiName: string,
  ): Promise<StatusCategories | undefined> {
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    if (!lifecycle || !this.deps.updateRecords) return undefined;
    let categories = state.lifecycles.get(objectApiName);
    if (!categories) {
      categories = statusCategories(
        (soql) => this.deps.queryRecords(state.targetOrgId, soql),
        lifecycle,
      );
      state.lifecycles.set(objectApiName, categories);
    }
    return categories;
  }

  /**
   * Note, of the rows read of an object whose status needs the rows of a node
   * the run adds, the ones past Draft: those `startAsDrafts` writes as drafts
   * and `restoreStatuses` gives their status back, and the only ones the
   * node's rows are read for. A dry run notes them as a real one does, to say
   * what it would write. A run that excludes objects by name notes them for
   * any object whose status needs rows under it, and what status each had:
   * the exclusions can leave it none (`reportDraftsExclusionsLeave`).
   */
  private async notePastDraft(
    state: ExecutionState,
    objectApiName: string,
    records: readonly Record<string, unknown>[],
  ): Promise<void> {
    const needed =
      [...state.statusChildren.values()].some(({ parent }) => parent === objectApiName) ||
      (state.config.excludedObjects.size > 0 && STATUS_NEEDS_CHILDREN[objectApiName] !== undefined);
    if (!needed) return;
    const known = await this.lifecycleOf(state, objectApiName);
    if (!known) return;
    const ids = state.pastDraft.get(objectApiName) ?? new Map<string, string>();
    for (const record of records) {
      const id = record['Id'];
      if (typeof id === 'string' && draftStartOf(record['Status'], known)) {
        ids.set(id, String(record['Status']));
      }
    }
    state.pastDraft.set(objectApiName, ids);
  }

  /**
   * Give the records born a draft the status they had in the source, now that
   * every node — and so every item they take — is written. One the target
   * will not take back is reported with its reason, and stays a draft.
   */
  private async restoreStatuses(state: ExecutionState): Promise<void> {
    const update = this.deps.updateRecords;
    if (!update) return;
    const { store } = state;
    const restorer = new StatusRestorer({
      update,
      targetOrgId: state.targetOrgId,
      splitting: state.splitting,
      lockedSends: state.batchWriter.lockedSends,
      stopped: () => this.isAborted,
      targetGone: () => this.target.gone,
      onGiven: (object, id, status) => {
        store?.gaveStatus(object, id);
        state.shortOfRows.gaveStatus(object, id, status);
      },
      whereLeft: {
        org: this.ownRecords(state).org,
        leftAs: async (object) => (await this.lifecycleOf(state, object))?.draft,
      },
      ...(store
        ? {
            onLeftAsSet: (object, id) => store.keptStatus(object, id),
            sending: (object, statuses) => store.sendingStatuses(object, statuses),
            onAnswerLost: (object, id) => store.noteHeldAs(object, id, 'unknown'),
          }
        : {}),
    });
    if (store) {
      if (state.statusesGiven || store.statusesOwed().size === 0) return;
      // Taken off: a run that stops from here on owes none of them.
      state.statusesGiven = true;
      await giveBackTheJournals(state, this.statusOrg(state), store, restorer);
    } else {
      // Taken off the list: a run that stops from here on owes none of them.
      const owed = state.deferredStatuses.splice(0, state.deferredStatuses.length);
      for (const [objectApiName, entries] of statusesByObject(owed)) {
        await restorer.give(objectApiName, entries);
      }
    }
    await restorer.finish(state.onProgress, state.errors);
    state.errors.push(...state.shortOfRows.reports());
  }

  /**
   * Say which records past Draft stay drafts because the user excluded what
   * their status needs under them — an order's items, or what every one of
   * its items cannot be written without — and take them off the statuses
   * owed: the platform activates no order without a product on it, and asked,
   * it refuses each.
   *
   * Prices excluded leave an order's items without the price they cannot be
   * written without, and so the order without an item: asked to activate it,
   * the target refuses, one order at a time, and a dry run, which asks it
   * nothing, said nothing of it. Said here from what the run read, for a dry
   * run as for a real one; a real run names only the records it wrote, by
   * their id in the target.
   */
  private reportDraftsExclusionsLeave(state: ExecutionState): void {
    const excluded = state.config.excludedObjects;
    if (excluded.size === 0) return;
    /** The target ids of the records left drafts, taken off the statuses owed. */
    const leftDrafts = new Set<string>();
    for (const [parent, child] of Object.entries(STATUS_NEEDS_CHILDREN)) {
      const pastDraft = state.pastDraft.get(parent);
      if (!pastDraft || pastDraft.size === 0) continue;
      const read = state.statusChildrenRead.get(parent);
      const left: ExecutionErrorSample[] = [];
      for (const [id, status] of pastDraft) {
        const target = state.remapper.get(id);
        if (!state.config.dryRun && !target) continue;
        let why: string | undefined;
        if (excluded.has(child.object)) {
          why = `${child.object} is excluded from this run`;
        } else if (read && !read.kept.has(id)) {
          const held = read.held.get(id);
          if (held) {
            why =
              `none of its ${child.object} records can be written without ${held.excluded}` +
              (held.target ? heldForWhat(held.target) : ', which is excluded from this run');
          }
        }
        if (!why) continue;
        if (target) leftDrafts.add(target);
        // The draft in the target, as a refused restore names it; the record
        // read, in a simulation, whose ids of its own never leave it.
        const named = target !== undefined && !state.simulated?.has(target) ? target : id;
        left.push({
          recordSummary: `${parent} ${named} Status=${status}`,
          messages: [
            `Left a draft: the platform gives ${parent} this status only with ${child.object} ` +
              `records under it, and ${why}.`,
          ],
        });
      }
      if (left.length === 0) continue;
      state.errors.push({
        objectApiName: parent,
        stage: 'insert',
        failedCount: left.length,
        attemptedCount: left.length,
        samples: left.slice(0, 3),
        leftDraftAsAsked: true,
      });
    }
    if (leftDrafts.size === 0) return;
    for (const id of leftDrafts) state.leftDrafts.add(id);
    const owed = state.deferredStatuses.splice(0, state.deferredStatuses.length);
    state.deferredStatuses.push(...owed.filter(({ id }) => !leftDrafts.has(id)));
  }

  /**
   * Say, of a run that stopped before its end, which records it wrote as
   * drafts and never gave their status back.
   *
   * The statuses go back once every node is written, and a cancel, or a
   * failure that ends the run, can come first: during a later node, or during
   * the file copy. A stopped run writes nothing more, so the records stay the
   * drafts the target holds — reported here as a refused restore is, with the
   * status each had in the source, which its errors did not say and which was
   * kept nowhere else.
   */
  private reportDraftsLeft(state: ExecutionState): void {
    state.errors.push(...state.articles.leftAtAStop(state));
    if (state.store && state.statusesGiven) return;
    state.statusesGiven = true;
    state.errors.push(...draftsLeftAtAStop(state));
  }

  /**
   * Skip a node, and say so, when a parent its rows cannot be written without
   * failed in this run. Returns whether it was skipped.
   *
   * Only such a parent takes a node down. Any failed parent used to: the
   * quote synced to an opportunity, held back for its record type in a real
   * org, took the opportunity down with it and every line behind it, when the
   * opportunity could have gone in with that one lookup left empty. It now
   * does, and the second pass reports the lookup it could not fill in.
   *
   * And only a parent of which nothing went in. One failed by its rate, more
   * than half its rows refused, used to take the node down whole: run for
   * real on a whole org, 34 orphan prices refused of 44 skipped the four
   * order lines whose two prices had been written. What hangs from such a
   * parent is judged row by row instead, by the record each row names
   * (`rowsWithoutTheirParent`): a row whose parent is in the target goes.
   *
   * The node is named among the run's errors, with the parents it could not
   * do without. Said on its line alone, it was in none of the run's reports:
   * its history entry and its audit entry left the object out, and a run
   * that lost a whole object read as one that never met it. The rows read of
   * it before the skip were read to be cloned, and are counted as failed, as
   * the rows held back one by one for want of their parent are
   * (`rowsWithoutTheirParent`). Skipped before its read, it counts none: the
   * run never learned how many rows it held, and the graph's count is
   * discovery's, of the whole table. A node read with no row left to write
   * lost nothing, and is only skipped. The line ends the node, and counts
   * with those the rows an exclusion held back as they were read, as its
   * audit entry adds them up: counted apart, the line of a node the write
   * pass skipped said fewer failed than the entry, and those rows were on no
   * line.
   *
   * @param fieldInfos - The node's source fields, once read: a lookup they say
   *   may not be left empty makes its object one the rows cannot do without,
   *   whatever the graph says. Before, the graph's edges decide — and when
   *   they would skip the node, its fields are asked first: an edge cannot say
   *   whether its lookup names one object or several, and one that names
   *   several leaves the rows to decide (`requiredParentsOf`).
   * @param rowsRead - The node's rows, when the run read them before the skip:
   *   a run that reads every node before it writes one.
   */
  private async skipForFailedParent(
    node: ForgeGraphNode,
    state: ExecutionState,
    fieldInfos?: readonly FieldInfo[],
    rowsRead?: readonly Record<string, unknown>[],
  ): Promise<boolean> {
    const failedParents = (fields: readonly FieldInfo[]): string[] =>
      requiredParentsOf(node.objectApiName, state.graph, fields).filter(
        (parent) => state.failedObjects.has(parent) && !state.failedInPart.has(parent),
      );
    let failed = failedParents(fieldInfos ?? []);
    if (failed.length === 0) return false;
    if (!fieldInfos) {
      try {
        // The describe `readNode` starts with, asked a step earlier.
        failed = failedParents(
          await this.deps.describeFields(state.sourceOrgId, node.objectApiName),
        );
        if (failed.length === 0) return false;
      } catch {
        // Not described, the node is skipped on the graph's word, as it was
        // before its fields were asked.
      }
    }
    state.skippedCount++;
    state.failedObjects.add(node.objectApiName);
    state.notWritten.note(rowsRead ?? []);
    if (failed.some((parent) => state.cutShort.has(parent))) state.cutShort.add(node.objectApiName);
    // A row the run this one retries wrote is in the target: nothing lost.
    // Skipped before its read, an object a run read page by page counted for
    // its gate lost what that count said.
    const lost =
      rowsRead?.filter((row) => !wasWrittenBefore(state.config, row)).length ??
      state.counted.get(node.objectApiName);
    if (lost !== 0) {
      state.failedCount += lost ?? 0;
      state.errors.push({
        objectApiName: node.objectApiName,
        stage: 'scope',
        failedCount: lost ?? 0,
        attemptedCount: 0,
        skipped: true,
        samples: [
          {
            recordSummary: '(node-level skip)',
            messages: [
              ...failed.map(
                (parent) =>
                  `Not written: its records cannot be written without ${parent}, which failed in this run.`,
              ),
              ...(lost === undefined
                ? ['Skipped before its records were read: how many there were is not known.']
                : []),
            ],
          },
        ],
      });
    }
    const excluded = heldForExclusionsOf(state, node.objectApiName);
    const count = (lost ?? 0) + heldBackCount(excluded);
    state.onProgress({
      objectName: node.objectApiName,
      status: 'skipped',
      progress: 100,
      message:
        `Skipped ${node.objectApiName} (parent failed)` +
        (count > 0 ? `: ${count} failed${ofThemHeldBack(excluded)}` : ''),
    });
    return true;
  }

  /**
   * The rows of a node that cannot be written for want of their parent, by
   * index: through a lookup they may not leave empty and that can name
   * several objects, each points at a record of an object this run writes,
   * and the run has nothing in the target for that record — its object
   * failed, or the record did not go in.
   *
   * Such a lookup takes no node down whole. A feed item's parent can be any
   * of 216 objects: run for real, the target refused every quote of an
   * opportunity for its record type, and the clone wrote no feed item at all,
   * the opportunity's own among them, though the opportunity was written. The
   * rows are held back one by one instead, before anything is written for
   * them: sent, each would be refused for want of its parent. A row whose
   * parent belongs to an object the run does not write goes on as every
   * lookup does.
   *
   * The object a parent belongs to is told by its id's key prefix: see
   * `sourceKeyPrefixes`.
   */
  private async rowsWithoutTheirParent(
    node: ForgeGraphNode,
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
    records: readonly Record<string, unknown>[],
    targetFields: readonly FieldInfo[] | undefined,
    carried: (field: string) => boolean,
  ): Promise<Map<number, ParentNotWritten>> {
    // A lookup at one object some of whose records went in holds back the rows
    // that name one that did not: `skipForFailedParent` let the node go for
    // those whose parent is in the target.
    const held: Map<number, ParentNotWritten> = rowsThatNeedOne({
      objectApiName: node.objectApiName,
      fieldInfos,
      targetFields,
      rows: records,
      notWritten: state.notWritten,
      failedInPart: state.failedInPart,
      inTarget: (id) => state.remapper.get(id) !== undefined,
      carried,
      upserts:
        state.config.upsertMode === 'auto' && fieldInfos.some((field) => field.externalId === true),
    });
    const lookups = fieldInfos.filter(
      (f) =>
        f.isReference &&
        (f.referenceTo ?? []).length > 1 &&
        isRequiredLookup(node.objectApiName, f.name, f.nillable),
    );
    const unwritten: Array<{ index: number; field: string; id: string }> = [];
    records.forEach((record, index) => {
      for (const field of lookups) {
        const id = record[field.name];
        if (typeof id === 'string' && id && !state.remapper.get(id)) {
          unwritten.push({ index, field: field.name, id });
        }
      }
    });
    if (unwritten.length === 0) return held;
    const written = new Set(
      state.graph.nodes.filter((n) => n.included).map((n) => n.objectApiName),
    );
    written.delete(node.objectApiName);
    const objectOf = await this.sourceKeyPrefixes(
      state,
      new Set(lookups.flatMap((f) => (f.referenceTo ?? []).filter((o) => written.has(o)))),
    );
    for (const { index, field, id } of unwritten) {
      const parentObject = objectOf.get(id.slice(0, 3));
      if (parentObject && !held.has(index)) held.set(index, { field, parentObject });
    }
    return held;
  }

  /**
   * The object each source key prefix stands for, among `objects`: the prefix
   * the ids of the rows the run read of an object begin with, or, for an
   * object it read nothing of, the one the describe it holds gives, as
   * `describeObject` answers. Kept for the run once told.
   */
  private async sourceKeyPrefixes(
    state: ExecutionState,
    objects: ReadonlySet<string>,
  ): Promise<Map<string, string>> {
    const unread: string[] = [];
    for (const objectApiName of objects) {
      if (state.sourceKeyPrefixes.has(objectApiName)) continue;
      const row = state.preread
        .get(objectApiName)
        ?.records.find((r) => typeof r['Id'] === 'string');
      if (row) state.sourceKeyPrefixes.set(objectApiName, String(row['Id']).slice(0, 3));
      else unread.push(objectApiName);
    }
    for (let i = 0; i < unread.length; i += CONCURRENT_DESCRIBE_LIMIT) {
      const wave = unread.slice(i, i + CONCURRENT_DESCRIBE_LIMIT);
      const described = await Promise.all(
        wave.map((objectApiName) => this.objectInfoOf(state.sourceOrgId, objectApiName)),
      );
      wave.forEach((objectApiName, j) => {
        const prefix = described[j]?.keyPrefix;
        if (prefix) state.sourceKeyPrefixes.set(objectApiName, prefix);
      });
    }
    const objectOf = new Map<string, string>();
    for (const objectApiName of objects) {
      const prefix = state.sourceKeyPrefixes.get(objectApiName);
      if (prefix && !objectOf.has(prefix)) objectOf.set(prefix, objectApiName);
    }
    return objectOf;
  }

  /**
   * The key prefix of each object the run knows one of, once it has asked for
   * those of the objects of the graph that a lookup of these fields names
   * among several: what tells, of an id such a lookup holds, which of them it
   * belongs to (`objectsOfId`). Each object is asked once a run; its rows,
   * once read, tell it too.
   *
   * The objects of the graph only: they are the ones read, and those under
   * which a read looks for rows. Their describes are the ones discovery made.
   */
  private async keyPrefixesNamedBy(
    state: ExecutionState,
    fieldInfos: readonly FieldInfo[],
  ): Promise<ReadonlyMap<string, string>> {
    const inGraph = new Set(state.graph.nodes.map((n) => n.objectApiName));
    const unasked = new Set<string>();
    for (const field of fieldInfos) {
      const targets = field.isReference ? (field.referenceTo ?? []) : [];
      if (targets.length < 2) continue;
      for (const target of targets) {
        if (inGraph.has(target) && !state.keyPrefixesAsked.has(target)) unasked.add(target);
      }
    }
    if (unasked.size > 0) {
      for (const objectApiName of unasked) state.keyPrefixesAsked.add(objectApiName);
      await this.sourceKeyPrefixes(state, unasked);
    }
    return state.sourceKeyPrefixes;
  }

  /**
   * The objects the user excluded by name that a lookup of these fields may
   * not leave empty and that can name several objects can name, by the key
   * prefix of their ids: what tells that such a lookup names a record of one
   * (`holdBackWhatExclusionsCost`). Each object's prefix is asked once a run.
   */
  private async excludedByKeyPrefix(
    state: ExecutionState,
    objectApiName: string,
    fieldInfos: readonly FieldInfo[],
  ): Promise<ReadonlyMap<string, string>> {
    const excluded = state.config.excludedObjects;
    if (excluded.size === 0) return new Map();
    const named = new Set<string>();
    for (const field of fieldInfos) {
      const targets = field.isReference ? (field.referenceTo ?? []) : [];
      if (targets.length < 2 || !isRequiredLookup(objectApiName, field.name, field.nillable)) {
        continue;
      }
      for (const target of targets) if (excluded.has(target)) named.add(target);
    }
    const unasked = new Set([...named].filter((object) => !state.keyPrefixesAsked.has(object)));
    if (unasked.size > 0) {
      for (const object of unasked) state.keyPrefixesAsked.add(object);
      await this.sourceKeyPrefixes(state, unasked);
    }
    const byPrefix = new Map<string, string>();
    for (const object of named) {
      const prefix = state.sourceKeyPrefixes.get(object);
      if (prefix && !byPrefix.has(prefix)) byPrefix.set(prefix, object);
    }
    return byPrefix;
  }

  /**
   * The object among `candidates` a source id belongs to, told by its key
   * prefix as `sourceKeyPrefixes` tells it; nothing when none of them has it.
   *
   * The prefixes the run knows already are asked first, then those of the
   * objects of the graph — rows read of them, or the describe the run holds —
   * and only then the others, a few at a time, stopping at the one that has
   * it: a feed item's parent can be any of 216 objects, and the describe of
   * an object outside the graph is a request of its own.
   */
  private async objectOfSourceId(
    state: ExecutionState,
    id: string,
    candidates: readonly string[],
  ): Promise<string | undefined> {
    const prefix = id.slice(0, 3);
    const known = candidates.find((o) => state.sourceKeyPrefixes.get(o) === prefix);
    if (known) return known;
    const inGraph = new Set(state.graph.nodes.map((n) => n.objectApiName));
    const unknown = candidates.filter((o) => !state.sourceKeyPrefixes.has(o));
    const outside = unknown.filter((o) => !inGraph.has(o));
    const waves = [unknown.filter((o) => inGraph.has(o))];
    for (let i = 0; i < outside.length; i += CONCURRENT_DESCRIBE_LIMIT) {
      waves.push(outside.slice(i, i + CONCURRENT_DESCRIBE_LIMIT));
    }
    for (const wave of waves) {
      const found = (await this.sourceKeyPrefixes(state, new Set(wave))).get(prefix);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * The order a record-scoped run writes its nodes in, once every one of
   * them has been read: required parents first, and the catalog as
   * `catalogWriteEdges` lays it out — its lines being the nodes whose fields,
   * as read, point at a price. What the target alone requires is read from
   * the describe each node's write holds its rows to.
   */
  private async writeOrderOf(state: ExecutionState): Promise<ForgeGraphNode[]> {
    const objects = new Set(state.preread.keys());
    const fields = await Promise.all(
      [...state.preread].map(async ([objectApiName, read]) => {
        if (!targetMayRequireMore(objectApiName, read.fieldInfos, objects)) {
          return [objectApiName, read.fieldInfos] as const;
        }
        const target = await (read.targetSetsPending ??
          settledTargetFieldSets(this.deps.describeFields, state.targetOrgId, objectApiName));
        return [
          objectApiName,
          asTheTargetRequires(
            objectApiName,
            read.fieldInfos,
            target.ok ? target.sets.fields : undefined,
            state.config.fieldMappings[objectApiName],
          ),
        ] as const;
      }),
    );
    const { graph, parentsOutside } = state;
    const nodes = [...graph.nodes, ...parentsOutside.values()];
    return writeOrderByFields({ ...graph, nodes }, new Map(fields));
  }

  /** The order a full-table run reads and writes its nodes in, one after the other: see `singlePassOrder`. */
  private singlePassOrder(state: ExecutionState): Promise<ForgeGraphNode[]> {
    return singlePassOrder(state.graph, {
      source: (name) => this.deps.describeFields(state.sourceOrgId, name),
      target: (name) => this.deps.describeFields(state.targetOrgId, name),
      writes: (name) => state.writtenObjects.has(name),
      renamed: (name) => state.config.fieldMappings[name],
      stopped: () => this.isAborted,
    });
  }

  /**
   * The graph of a run, with the rows its records past Draft cannot be given
   * their status back without, when discovery never reached their object:
   * an activated order's items (`STATUS_NEEDS_CHILDREN`). Returns the graph,
   * and the nodes added with the object whose status each is added for.
   *
   * Discovery stops at a cap, and around an opportunity the default cap of
   * fifty objects reached its orders and not their items. An order past Draft
   * is written as a draft and activated once the rest is written, and the
   * platform activates no order without a product on it: run for real, the
   * two activated orders of such a clone were refused their status back and
   * stayed drafts. The node added is read under the records in scope as any
   * child is, and keeps only the rows of those past Draft
   * (`keepWhatStatusesNeed`): an order that goes in as it is needs none, and
   * the cap is what left its items out. The prices the rows name come with
   * the catalog, after this.
   *
   * An object the graph holds and leaves out stays out, as does one whose
   * describe fails or has no such lookup: the restore then says what it
   * could not give back. So does one the user excluded by name, reached or
   * not: the run says which records it leaves as drafts for it
   * (`reportDraftsExclusionsLeave`).
   *
   * @param leftOut - The objects the user excluded by name.
   */
  private async withWhatStatusesNeed(
    graph: ForgeGraph,
    sourceOrgId: string,
    leftOut: ReadonlySet<string>,
  ): Promise<{ graph: ForgeGraph; added: Map<string, ChildOfAStatus> }> {
    const held = new Set(graph.nodes.map((n) => n.objectApiName));
    const added = new Map<string, ChildOfAStatus>();
    const nodes: ForgeGraphNode[] = [];
    const edges: ForgeGraphEdge[] = [];
    for (const parent of graph.nodes) {
      if (this.isAborted) break;
      const child = STATUS_NEEDS_CHILDREN[parent.objectApiName];
      if (
        !parent.included ||
        !child ||
        held.has(child.object) ||
        added.has(child.object) ||
        leftOut.has(child.object)
      ) {
        continue;
      }
      let fields: FieldInfo[];
      try {
        fields = await this.deps.describeFields(sourceOrgId, child.object);
      } catch {
        continue;
      }
      const lookup = fields.find(
        (f) =>
          f.name === child.lookup &&
          f.isReference &&
          (f.referenceTo ?? []).includes(parent.objectApiName),
      );
      if (!lookup) continue;
      added.set(child.object, { parent: parent.objectApiName, lookup: child.lookup });
      nodes.push(nodeTheRunAdds(child.object, fields, parent.level + 1));
      edges.push({
        sourceObject: parent.objectApiName,
        targetObject: child.object,
        relationshipName: lookup.name,
        type: 'lookup',
        required: isRequiredLookup(child.object, lookup.name, lookup.nillable),
      });
    }
    if (added.size === 0) return { graph, added };
    return {
      graph: { ...graph, nodes: [...graph.nodes, ...nodes], edges: [...graph.edges, ...edges] },
      added,
    };
  }

  /**
   * The graph of a run cloned from a record, with the rows its records are
   * not whole without when discovery never reached their object
   * (`ROWS_A_RECORD_COMES_WITH`): the schedules of an opportunity's products,
   * the relations of an email.
   * The node added is read under the records in scope as any child is, its
   * every row.
   *
   * An object the graph holds and leaves out stays out — unchecked, or empty
   * in the whole source — as does one the user excluded by name, and one
   * whose describe fails or has no such lookup: an org without product
   * schedules turned on has no such object.
   *
   * @param leftOut - The objects the user excluded by name.
   */
  private async withWhatItsRecordsComeWith(
    graph: ForgeGraph,
    sourceOrgId: string,
    leftOut: ReadonlySet<string>,
  ): Promise<ForgeGraph> {
    const held = new Set(graph.nodes.map((n) => n.objectApiName));
    const nodes: ForgeGraphNode[] = [];
    const edges: ForgeGraphEdge[] = [];
    for (const parent of graph.nodes) {
      if (this.isAborted) break;
      const child = ROWS_A_RECORD_COMES_WITH[parent.objectApiName];
      if (!parent.included || !child || held.has(child.object) || leftOut.has(child.object)) {
        continue;
      }
      let fields: FieldInfo[];
      try {
        fields = await this.deps.describeFields(sourceOrgId, child.object);
      } catch {
        continue;
      }
      const lookup = fields.find(
        (f) =>
          f.name === child.lookup &&
          f.isReference &&
          (f.referenceTo ?? []).includes(parent.objectApiName),
      );
      if (!lookup) continue;
      held.add(child.object);
      nodes.push(nodeTheRunAdds(child.object, fields, parent.level + 1));
      edges.push({
        sourceObject: parent.objectApiName,
        targetObject: child.object,
        relationshipName: lookup.name,
        type: 'lookup',
        required: isRequiredLookup(child.object, lookup.name, lookup.nillable),
      });
    }
    if (nodes.length === 0) return graph;
    return { ...graph, nodes: [...graph.nodes, ...nodes], edges: [...graph.edges, ...edges] };
  }

  /**
   * The graph of a run, with the objects of the catalog its records cannot go
   * without when discovery never reached them: the price a line names, and
   * the product, book and selling model of that price, as
   * `followsToItsParent` follows the lookups of the objects the run reads.
   * The selling model options come after, with `withSellingModelOptions`.
   *
   * Discovery stops at a cap — fifty objects by default, the Forge page's and
   * the clone command's — and around an opportunity it reached the most that
   * cap allows before it reached the catalog. Run for real at that cap, a
   * clone of an opportunity read its three line items and not one of their
   * prices: a real run would have sent each line without the price the
   * platform refuses a line without. The catalog is read by what the records
   * name, so what the run adds of it is those rows, the prices its lines use
   * and what they name — as Frozen fetches the ones its dossier's lines name.
   *
   * Only a lookup that names one object brings it: one that can name several
   * says nothing of which, and a feed item's parent can be a product. An
   * object the graph holds and leaves out stays out, and one whose describe
   * fails brings nothing: its own read says why. One the user excluded by
   * name stays out too, and brings nothing past it: the rows that cannot be
   * written without it are held back, and said (`holdBackWhatExclusionsCost`).
   *
   * @param leftOut - The objects the user excluded by name.
   */
  private async withTheCatalogItNeeds(
    graph: ForgeGraph,
    sourceOrgId: string,
    leftOut: ReadonlySet<string>,
  ): Promise<ForgeGraph> {
    const beyond = catalogBeyond(graph, leftOut);
    if (beyond.size === 0) return graph;
    const pairs = new Set(graph.edges.map((e) => `${e.sourceObject}|${e.targetObject}`));
    /** The objects added, and the level of each: one past the record that named it. */
    const added = new Map<string, number>();
    const fieldsOf = new Map<string, FieldInfo[]>();
    const edges: ForgeGraphEdge[] = [];
    type Named = Pick<ForgeGraphNode, 'objectApiName' | 'level'>;
    let frontier: Named[] = graph.nodes.filter((n) => n.included);
    while (frontier.length > 0 && !this.isAborted) {
      const next: Named[] = [];
      for (let i = 0; i < frontier.length && !this.isAborted; i += CONCURRENT_DESCRIBE_LIMIT) {
        const wave = frontier.slice(i, i + CONCURRENT_DESCRIBE_LIMIT);
        const settled = await Promise.allSettled(
          wave.map(({ objectApiName }) => this.deps.describeFields(sourceOrgId, objectApiName)),
        );
        settled.forEach((described, j) => {
          if (described.status !== 'fulfilled') return;
          const { objectApiName: child, level } = wave[j];
          fieldsOf.set(child, described.value);
          for (const field of described.value) {
            const targets = field.referenceTo ?? [];
            if (!field.isReference || targets.length !== 1) continue;
            const [parent] = targets;
            if (parent === child || !(beyond.has(parent) || added.has(parent))) continue;
            if (!followsToItsParent(child, field)) continue;
            if (beyond.delete(parent)) {
              added.set(parent, level + 1);
              next.push({ objectApiName: parent, level: level + 1 });
            }
            if (pairs.has(`${parent}|${child}`)) continue;
            pairs.add(`${parent}|${child}`);
            edges.push({
              sourceObject: parent,
              targetObject: child,
              relationshipName: field.name,
              type: 'lookup',
              required: isRequiredLookup(child, field.name, field.nillable),
            });
          }
        });
      }
      frontier = next;
    }
    if (added.size === 0) return graph;
    return {
      ...graph,
      nodes: [
        ...graph.nodes,
        ...[...added].map(([objectApiName, level]) =>
          nodeTheRunAdds(objectApiName, fieldsOf.get(objectApiName) ?? [], level),
        ),
      ],
      edges: [...graph.edges, ...edges],
    };
  }

  /**
   * The graph of a run, with the selling model options its prices need when
   * it carries prices, products and selling models and discovery left the
   * options out.
   *
   * They sit two levels past the line items that name the prices: out of
   * reach of the depth a clone of an opportunity is usually asked for, and
   * past the cap on any graph that walks further. Without them the platform
   * refused every price sold under a selling model, and every line item
   * behind the prices went with them. Added only when the source can describe
   * them — an org that sells by selling models has them — and never over a
   * node the user left out, nor when the user excluded them by name: the
   * prices sold under a model are then held back, and said.
   *
   * @param leftOut - The objects the user excluded by name.
   */
  private async withSellingModelOptions(
    graph: ForgeGraph,
    sourceOrgId: string,
    leftOut: ReadonlySet<string>,
  ): Promise<ForgeGraph> {
    const included = (name: string): ForgeGraphNode | undefined =>
      graph.nodes.find((n) => n.included && n.objectApiName === name);
    const product = included(PRODUCT_OBJECT);
    const model = included(SELLING_MODEL_OBJECT);
    if (!included(PRICEBOOK_ENTRY_OBJECT) || !product || !model) return graph;
    if (leftOut.has(SELLING_MODEL_OPTION_OBJECT)) return graph;
    if (graph.nodes.some((n) => n.objectApiName === SELLING_MODEL_OPTION_OBJECT)) return graph;
    let fields: FieldInfo[];
    try {
      fields = await this.deps.describeFields(sourceOrgId, SELLING_MODEL_OPTION_OBJECT);
    } catch {
      return graph;
    }
    const option = nodeTheRunAdds(
      SELLING_MODEL_OPTION_OBJECT,
      fields,
      Math.max(product.level, model.level) + 1,
    );
    const joins = (parent: string, field: string): ForgeGraphEdge => ({
      sourceObject: parent,
      targetObject: SELLING_MODEL_OPTION_OBJECT,
      relationshipName: field,
      type: 'lookup',
      required: true,
    });
    return {
      ...graph,
      nodes: [...graph.nodes, option],
      edges: [
        ...graph.edges,
        joins(PRODUCT_OBJECT, 'Product2Id'),
        joins(SELLING_MODEL_OBJECT, 'ProductSellingModelId'),
      ],
    };
  }

  /** What a run has done so far: the summary a finished run returns. */
  private summaryOf(state: ExecutionState): ExecutionSummary {
    const requestsNow = this.deps.requestsSent?.();
    // A simulation's ids are its own, and never leave it: its table keeps
    // what it found in the target — reference data matched by name, the
    // standard price book — and none of what it would have written.
    const { simulated } = state;
    // Past the bound, the ids stay in the journal and the summary counts them.
    const bound = state.config.stream?.summaryBound;
    if (state.store && bound !== undefined && state.remapper.count > bound) {
      return this.summaryOfTheJournal(state, requestsNow);
    }
    const remapTable = state.remapper.toJSON();
    if (simulated) {
      for (const [sourceId, targetId] of Object.entries(remapTable)) {
        if (simulated.has(targetId)) delete remapTable[sourceId];
      }
    }
    const kept = (sourceId: string): boolean => sourceId in remapTable;
    const withTheirRecord = withTheirRecordOf(state);
    const mayHaveBeenWritten = [...state.mayHaveBeenWritten].map(([objectApiName, sourceIds]) => ({
      objectApiName,
      sourceIds: [...sourceIds],
    }));
    return {
      successCount: state.successCount,
      updatedCount: state.updatedCount,
      linkedCount: state.linkedCount,
      // A simulation's too: the rows repeating a unique value of a row it
      // counted inserted, linked as the run links them (`simulateWrite`).
      ...(state.linkedToCreatedCount > 0
        ? { linkedToCreatedCount: state.linkedToCreatedCount }
        : {}),
      wouldInsertCount: state.wouldInsertCount,
      ...(state.wouldUpsertCount ? { wouldUpsertCount: state.wouldUpsertCount } : {}),
      failedCount: state.failedCount,
      skippedCount: state.skippedCount,
      remapCount: Object.keys(remapTable).length,
      // What the platform writes itself is said once, at the end, whichever
      // reads of its object found it; so are the rows held back for an
      // object the user excluded, read twice as a node of the catalog is, and
      // the rows written without a lookup at a record outside the run, page
      // after page, and with the user the run writes as for owner, the target
      // holding theirs inactive, and the objects a limit of the target's
      // automation refused a call of, node after node.
      errors: [
        ...refusedEarlierReports(state.config.stream?.resumeAfter),
        ...state.errors,
        ...heldForExclusionsReports(state),
        ...leftToThePlatformReports(state),
        ...lookupsOutsideTheRunReports(state),
        ...lookupsHeldBackReports(state),
        ...inactiveOwnersReports(state),
        ...smallerCallsReports(state.splitting),
        ...(state.own?.said().valuesSetSince ?? []).map(valueSetByOthersNote),
      ],
      truncatedObjects: [...state.truncatedObjects],
      ...cappedObjectsOf(state),
      ...(state.fieldExclusionsUnmatched.length > 0
        ? { fieldExclusionsUnmatched: [...state.fieldExclusionsUnmatched] }
        : {}),
      ...parentsBroughtOf(state),
      // BA reconciliation: dump the full source→target ID map so callers
      // can audit, export to CSV, or persist as part of a checkpoint.
      // toJSON returns a plain object (Record) so it serializes cleanly
      // through the bridge envelope.
      remapTable,
      existingRecords: [...state.existingRecords],
      existingSourceIds: state.remapper.existingSourceIds().filter(kept),
      updatedSourceIds: state.remapper.updatedSourceIds().filter(kept),
      ...(withTheirRecord.length > 0 && !simulated
        ? { withTheirRecordSourceIds: withTheirRecord }
        : {}),
      ...(state.writtenByThePlatform.size > 0
        ? {
            writtenByThePlatform: [...state.writtenByThePlatform].map(([objectApiName, rows]) => ({
              objectApiName,
              rows,
            })),
          }
        : {}),
      ...(state.leftEmptyByFilter.size > 0 && !simulated
        ? {
            lookupsLeftEmptyByFilter: [...state.leftEmptyByFilter].flatMap(
              ([objectApiName, fields]) =>
                [...fields].map(([field, { records, ids }]) => ({
                  objectApiName,
                  field,
                  records,
                  recordIds: [...ids],
                })),
            ),
          }
        : {}),
      remapByObject: simulated ? [] : state.remapper.countsByObject(),
      ...(state.notSent.size > 0
        ? {
            notSentByObject: [...state.notSent].map(([objectApiName, notSent]) => ({
              objectApiName,
              notSent,
            })),
          }
        : {}),
      createdByObject: simulated ? [] : state.remapper.createdByObject(),
      ...unattributedOf(state.store),
      readByObject: [...state.readByObject].map(([objectApiName, read]) => ({
        objectApiName,
        read,
        ...this.originOf(state, objectApiName, read),
      })),
      failedReads: [...state.failedReads],
      ...(state.files ? { files: structuredClone(state.files) } : {}),
      ...(state.fileContentFieldsLeftOut.size > 0
        ? {
            fileContentFieldsLeftOut: [...state.fileContentFieldsLeftOut].map(
              ([objectApiName, fields]) => ({ objectApiName, fields: [...fields].sort() }),
            ),
          }
        : {}),
      ...(state.encryptedFieldsLeftOut.size > 0
        ? {
            encryptedFieldsLeftOut: [...state.encryptedFieldsLeftOut].map(
              ([objectApiName, fields]) => ({
                objectApiName,
                fields: [...fields].sort(),
                ...encryptedUnreadOf(state.maskedSourceFields),
              }),
            ),
          }
        : {}),
      ...state.fieldsNotWritten.summary(),
      ...(state.picklistChanges.size > 0
        ? { picklistValuesChanged: state.picklistChanges.list() }
        : {}),
      ...(state.currencyChanges.size > 0
        ? { currenciesReplaced: state.currencyChanges.list() }
        : {}),
      ...orderPricesSaid(state.pricesWritten),
      ...(state.recordTypesGiven.size > 0
        ? {
            recordTypesGiven: [...state.recordTypesGiven].map(([objectApiName, tally]) =>
              recordTypeGivenOfTally(objectApiName, tally),
            ),
          }
        : {}),
      ...(state.writtenWithoutFields.size > 0
        ? {
            writtenWithoutFields: [...state.writtenWithoutFields].map(
              ([objectApiName, { rows, fields }]) => ({
                objectApiName,
                rows,
                fields: fields.map((field) => ({ ...field })),
              }),
            ),
          }
        : {}),
      ...state.batchWriter.summary(),
      ...state.articles.summary(),
      contactPoints: state.contactPoints
        ? state.contactPoints.report()
        : { neutralized: false, fields: [], values: 0 },
      // What it anonymized as it wrote, the detector's choices included: the
      // graph alone names none of a parent read from outside it, and the
      // verification of the values left its copies unread and uncounted.
      ...(state.anonymize ? state.anonymizedAsWritten.report() : {}),
      ...state.names?.report(),
      ...state.keysAsRead.report(),
      ...ownersOrNothing(ownersReportOf(state, state.ownersSent, state.sameOwners !== undefined)),
      ...windowSaid(state.writtenBetween, state.config.stream?.store, state.theirs.kept),
      ...requestsOfTheRun(state, requestsNow),
      ...(simulated ? { dryRun: true as const } : {}),
      ...(state.gaps ? { gaps: state.gaps.list(state.config.decisions.ignoredGaps) } : {}),
      ...(state.decisionsApplied.size > 0
        ? { decisionsApplied: state.decisionsApplied.list() }
        : {}),
      ...(mayHaveBeenWritten.length > 0 ? { mayHaveBeenWritten } : {}),
      ...(state.cutShort.size > 0 ? { cutShort: [...state.cutShort] } : {}),
      ...sampleResultOrNothing(this.sampleResultOf(state)),
      ...(state.roots ? { roots: rootsResultOf(state, state.roots, withTheirRecord) } : {}),
      ...(state.roots && state.readRequests !== undefined
        ? { reads: { source: state.readRequests } }
        : {}),
    };
  }

  /**
   * Of a clone from records, how an object's rows read came in: its roots,
   * the rows reached from above under a record of the clone, and the others,
   * read because a row of the clone names them; and the objects its rows were
   * read under. Nothing for any other run.
   */
  private originOf(
    state: ExecutionState,
    objectApiName: string,
    read: number,
  ): Pick<ForgeReadRecords, 'origin' | 'readUnder'> {
    const roots = state.roots;
    if (!roots) return {};
    const isRootObject = objectApiName === state.config.rootObjectApiName;
    let rootRows = 0;
    if (isRootObject) for (const id of roots.ids) if (state.idsRead.has(id)) rootRows++;
    rootRows = Math.min(rootRows, read);
    let reached = 0;
    for (const id of state.scopeCache?.reachedOf(objectApiName) ?? []) {
      if (!(isRootObject && roots.ids.has(id))) reached++;
    }
    const under = Math.min(reached, read - rootRows);
    const readUnder = state.readUnder.get(objectApiName);
    return {
      origin: { roots: rootRows, under, named: read - rootRows - under },
      ...(readUnder && readUnder.size > 0 ? { readUnder: [...readUnder] } : {}),
    };
  }

  /**
   * The summary of a run whose ids are in its journal: every count of
   * `summaryOf`, and none of the ids — the table, the records created, linked
   * and written over — which the journal holds, but those its disk refused,
   * which nothing else names. See `stream.summaryBound`.
   */
  private summaryOfTheJournal(
    state: ExecutionState,
    requestsNow: number | undefined,
  ): ExecutionSummary {
    const summary = this.summaryOf({
      ...state,
      config: {
        ...state.config,
        stream: state.config.stream && { ...state.config.stream, summaryBound: undefined },
      },
      remapper: IdRemapper.of(state.store?.unkept() ?? []),
      // Nor the ids its journal marks: counted below.
      store: undefined,
      withTheirRecord: new Set<string>(),
      linkedToCreatedCount: 0,
    });
    const withTheirRecord = state.store?.withTheirRecordCount ?? 0;
    // The rows linked to a record the run created, in any part, read from
    // its journal in place of what the lines counted, on the rule they count
    // them by.
    const linkedToCreated = state.store?.linkedToCreatedCount() ?? 0;
    return {
      ...summary,
      remapCount: state.remapper.count,
      ...(withTheirRecord > 0 ? { withTheirRecordCount: withTheirRecord } : {}),
      ...(linkedToCreated > 0 ? { linkedToCreatedCount: linkedToCreated } : {}),
      ...unattributedCountOf(state.store),
      remapByObject: state.remapper.countsByObject(),
      ...requestsOfTheRun(state, requestsNow),
      // Of its roots, a bounded few, the copies are named, read in the journal.
      ...(state.roots
        ? { roots: rootsResultOf(state, state.roots, withTheirRecordOf(state)) }
        : {}),
      remapInJournal: true,
    };
  }

  /**
   * Choose the files of the records read and measure them against the
   * target, before anything is written.
   *
   * A file over the run's cap, or kept outside Salesforce, is left out and
   * listed. The rest are checked against the file storage the target has
   * left: a real run that would not fit stops here with nothing written, and
   * a dry run says so and lists what it would copy. A real run whose files
   * could not all be looked up stops here too.
   *
   * @returns The files the write pass is to copy; none on a dry run.
   */
  private async prepareFiles(state: ExecutionState): Promise<FileToCopy[]> {
    const { config, onProgress } = state;
    const files = config.files;
    const deps = this.fileCopyDeps();
    if (!files || !deps) return [];
    const selected = await selectFiles({
      scope: state.fileScope,
      sourceOrgId: state.sourceOrgId,
      maxFileBytes: files.maxFileBytes,
      queryRecords: deps.queryRecords,
    });
    // Written, the records would reach the target without the files a
    // failed lookup hid, and the run would read as complete.
    const unread = lookupFailure(selected);
    if (unread && !config.dryRun) {
      throw new ForgeFilesRefusedError(`${unread} Nothing was written.`, 'FILES_UNREAD');
    }
    state.errors.push(...selected.errors);
    // Taking up a run that stopped: what it copied is not copied again, only
    // linked to the records it lacks, and is neither planned nor measured.
    const takenUp = await this.filesCopiedBefore(state, selected.files, deps);
    const copyOf = (sourceId: string): string | undefined => state.remapper.get(sourceId);
    const { reads, calls } = await readsBesideFiles(
      takenUp,
      (sourceId) => (takesFiles(state, sourceId) ? copyOf(sourceId) : undefined),
      this.stamps,
    );
    state.fileRequests = fileRequestsOf(takenUp, copyOf) + reads;
    state.fileCalls = calls;
    const selection = {
      ...selected,
      files: takenUp.filter((file) => file.into?.unchanged !== true),
    };

    let remaining: number | undefined;
    if (selection.files.length > 0) {
      try {
        remaining = await remainingStorageBytes(deps, state.targetOrgId);
      } catch (err) {
        const reason =
          `The file storage the target has left could not be read (${extractErrorMessage(err)}), ` +
          'so the files could not be checked against it.';
        if (!config.dryRun) {
          throw new ForgeFilesRefusedError(`${reason} Nothing was written.`, 'FILE_STORAGE_UNREAD');
        }
        state.errors.push(filesRunError(reason));
      }
    }
    state.files = plannedFilesReport(selection, files.maxFileBytes, remaining);
    // Only a dry run comes this far past a lookup that failed. Its report
    // says so beside the files it found, which are then not all there are:
    // without it, a dry run whose every lookup failed said of its files that
    // there was none to copy.
    if (unread) state.files.lookupFailure = unread;

    const needed = bytesOf(selection.files);
    const shortfall = remaining === undefined ? null : storageShortfall(needed, remaining);
    if (shortfall && remaining !== undefined && !config.dryRun) {
      throw new ForgeFilesRefusedError(
        `${shortfall} Nothing was written.`,
        'FILE_STORAGE_EXCEEDED',
        {
          neededBytes: needed,
          remainingBytes: remaining,
        },
      );
    }
    if (shortfall) state.errors.push(filesRunError(shortfall));

    if (config.dryRun) {
      state.files.wouldCopy = selection.files.map(({ objectApiName, sourceId, name, bytes }) => ({
        objectApiName,
        sourceId,
        name,
        bytes,
      }));
      for (const entry of state.files.objects) {
        onProgress({
          objectName: entry.objectApiName,
          status: 'done',
          progress: 100,
          message: dryRunLine(entry),
        });
      }
      return [];
    }
    return takenUp;
  }

  /**
   * The files to copy, of a run that takes up another where it stopped, or
   * retries it: those an earlier part, or the run retried, copied set apart,
   * each as a copy to link to the records it lacks
   * (`takeUpFilesCopiedBefore`). The others, and every file of any other run,
   * as they were.
   */
  private async filesCopiedBefore(
    state: ExecutionState,
    files: FileToCopy[],
    deps: FileCopyDeps,
  ): Promise<FileToCopy[]> {
    const { store, config } = state;
    if (config.writtenBefore.size === 0 && (!store || config.dryRun)) return files;
    const taken = await takeUpFilesCopiedBefore({
      files,
      targetOrgId: state.targetOrgId,
      copiedBefore: (sourceId) => {
        const mapping = store?.mapping(sourceId);
        return mapping?.earlier && mapping.kind === 'created' && mapping.objectApiName
          ? { objectApiName: mapping.objectApiName, targetId: mapping.targetId }
          : copiedByTheRunRetried(config.writtenBefore, sourceId);
      },
      queryRecords: deps.queryRecords,
    });
    state.errors.push(...taken.errors);
    return taken.files;
  }

  /**
   * The ids a copy of files reads, and adds to. A file hangs on the records
   * of the run, whichever part wrote them (`takesFiles`): a part that takes
   * up a run stopped before its files copies them onto the records that run
   * wrote.
   */
  private remapperOfFiles(state: ExecutionState): FileCopyInput['remapper'] {
    const { remapper } = state;
    return {
      isCreated: (sourceId) => takesFiles(state, sourceId),
      get: (sourceId) => remapper.get(sourceId),
      add: (sourceId, targetId, objectApiName) => remapper.add(sourceId, targetId, objectApiName),
      persist: () => remapper.persist(),
    };
  }

  /** A file whose insert was never answered: the target may hold it, as it may the rows of such a call. */
  private noteAnswerLost(
    state: ExecutionState,
    { objectApiName, body, sourceId }: FileToCopy,
  ): void {
    const lost = state.mayHaveBeenWritten.get(body.objectApiName) ?? [];
    state.mayHaveBeenWritten.set(body.objectApiName, [...lost, sourceId]);
    state.cutShort.add(objectApiName);
  }

  /** Write the files chosen before the write pass, after the records they hang on. */
  private async writeFiles(state: ExecutionState, files: FileToCopy[]): Promise<void> {
    const deps = this.fileCopyDeps();
    if (!deps || !state.files) return;
    state.failedCount += await copyFiles({
      files,
      sourceOrgId: state.sourceOrgId,
      targetOrgId: state.targetOrgId,
      remapper: this.remapperOfFiles(state),
      deps,
      report: state.files,
      errors: state.errors,
      waitIfPaused: () => this.waitIfPaused().then(() => this.target.stopIfGone()),
      onProgress: state.onProgress,
      onAnswerLost: (file) => this.noteAnswerLost(state, file),
      // Each file's insert kept before it goes, as the run's records are.
      ...(state.store ? { calls: insertCallsIn(state.store) } : {}),
    });
  }

  /**
   * The files of a clone of the whole org, once every record is written: its
   * last pass, read page by page, as its records are. Found from the files,
   * not from the records — a clone of the whole org holds no record by now,
   * and asked by the records, the links of a million of them were a million
   * ids in `IN` lists:
   *
   * - every latest version of a Salesforce File kept in Salesforce, within
   *   the largest file copied, in the order of its id, a page at a time; the
   *   links of its documents read 200 documents at a time, and each document
   *   copied onto the records of the run it is linked to — published on the
   *   first, linked to the others — as a run read whole copies it
   *   (`copyFiles`), its insert kept in the journal before it goes;
   * - then every attachment within that size, in the order of its id, under
   *   its parent, when the run created it.
   *
   * Each page is a statement of its own, after the last id of the page before
   * (`filesPageAfter`), not a page of one cursor: the files of a page are
   * downloaded and uploaded one by one before the next is read, which can
   * take longer than the fifteen minutes an org keeps a cursor unread.
   *
   * A file linked to no record the run created — a library's, a user's, one
   * on a record the target held — is not copied, and not listed: a clone of
   * the whole org may pass millions of them. Nor is one past the largest
   * file copied, which the gate counted (`WholeOrgBoundary.files`).
   *
   * Each kind keeps where it stands in the journal, as a pass of its own
   * (`ContentDocument/files`, `Attachment/files`): a run taken up reads on
   * after the last page copied, and links a file an earlier part copied to
   * the records it lacks rather than copy it again (`filesCopiedBefore`).
   *
   * A page, or the links of its documents, that the source would not give
   * even asked again ends that kind's pass there, and is said (stage
   * `query`): the checkpoint stays before the page, so that a run taken up
   * reads it again, and the run goes on to the next kind, then gives the
   * records their statuses back and returns what it wrote. Every record is
   * written by now: a file the source would not list is no reason to leave
   * them drafts, nor to fail the run that wrote them.
   */
  private async copyFilesOfTheOrg(state: ExecutionState, maxFileBytes: number): Promise<void> {
    const deps = this.fileCopyDeps();
    if (!deps) return;
    state.files ??= { maxFileBytes, objects: [], links: 0, leftOut: [] };
    const report = state.files;
    const refusedAccess = new Map<string, string>();
    let copiedBefore = 0;
    let reachedBefore = 0;
    const tell = (objectApiName: string, message: string): void =>
      state.onProgress({ objectName: objectApiName, status: 'running', progress: 50, message });
    const pageSize = state.config.stream?.pageSize ?? FILES_PAGE;
    for (const kind of WHOLE_ORG_FILES) {
      const { counted } = kind;
      const resumed = state.config.stream?.resumeAfter.get(checkpointKey(counted, FILES_PASS));
      if (resumed?.done) continue;
      const columns =
        kind.object === 'ContentVersion'
          ? 'Id, ContentDocumentId, Title, PathOnClient, ContentSize, SharingPrivacy'
          : 'Id, ParentId, Name, ContentType, BodyLength, IsPrivate';
      const statement =
        `SELECT ${columns} FROM ${kind.object} WHERE ` +
        [kind.where, `${kind.size} <= ${maxFileBytes}`].filter(Boolean).join(' AND ');
      const lost = lostSince(state, counted, resumed);
      let read = resumed?.read ?? 0;
      let lastId = resumed && SALESFORCE_ID.test(resumed.lastId) ? resumed.lastId : undefined;
      for (let ended = false; !ended;) {
        if (this.isAborted) {
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        const page = await this.filesPageAfter(state, counted, statement, lastId, pageSize);
        if (!page) break;
        ended = page.length < pageSize;
        let linksRead = true;
        for (let at = 0; at < page.length; at += FILE_LINKS_AT_ONCE) {
          const chunk = page.slice(at, at + FILE_LINKS_AT_ONCE);
          const files =
            kind.object === 'ContentVersion'
              ? await this.documentsOnTheRunsRecords(state, chunk)
              : attachmentsOnTheRunsRecords(state, chunk);
          if (!files) {
            linksRead = false;
            break;
          }
          if (files.length === 0) continue;
          const takenUp = await this.filesCopiedBefore(state, files, deps);
          for (const file of takenUp) {
            if (file.into?.unchanged) continue;
            const entry = entryOfFiles(report, file.objectApiName);
            entry.planned++;
            entry.plannedBytes += file.bytes;
          }
          copiedBefore += takenUp.filter((file) => file.into?.unchanged).length;
          state.failedCount += await copyFiles({
            files: takenUp,
            sourceOrgId: state.sourceOrgId,
            targetOrgId: state.targetOrgId,
            remapper: this.remapperOfFiles(state),
            deps,
            refusedAccess,
            report,
            errors: state.errors,
            waitIfPaused: () => this.waitIfPaused().then(() => this.target.stopIfGone()),
            // Its end said here: told per call, every 200 files would end
            // the object again.
            onProgress: (event) => event.file && state.onProgress(event),
            reachedBefore,
            onAnswerLost: (file) => this.noteAnswerLost(state, file),
            ...(state.store ? { calls: insertCallsIn(state.store) } : {}),
          });
          reachedBefore += takenUp.filter((file) => !file.into?.unchanged).length;
          const entry = entryOfFiles(report, counted);
          tell(counted, `Copying files: ${entry.copied} of ${entry.planned} copied so far`);
        }
        // Links left unread: the page is not passed, so that a run taken up
        // reads it again — what this one copied of it then linked, not copied
        // twice (`filesCopiedBefore`).
        if (!linksRead) break;
        this.target.stopIfUnreached();
        read += page.length;
        const last = page[page.length - 1]?.['Id'];
        if (typeof last === 'string') lastId = last;
        // Nor past the files of a record never sent, which none of this run's holds.
        if (lastId !== undefined && state.cutShort.size === 0) {
          state.store?.checkpoint(
            counted,
            { lastId, read, ...lost(), ...(ended ? { done: true as const } : {}) },
            FILES_PASS,
          );
        }
      }
    }
    for (const entry of report.objects) {
      const noun = entry.objectApiName === 'Attachment' ? 'attachment' : 'file';
      state.onProgress({
        objectName: entry.objectApiName,
        status: entry.failed > 0 && entry.copied === 0 ? 'error' : 'done',
        progress: 100,
        message:
          `Copied ${entry.copied} ${noun}${entry.copied === 1 ? '' : 's'} of ${entry.planned}` +
          (entry.failed > 0 ? `, ${entry.failed} failed` : ''),
      });
    }
    if (copiedBefore > 0) {
      logger.info(
        `[forge] ${copiedBefore} file(s) copied by the run this one takes up: linked to the records they lacked`,
      );
    }
  }

  /**
   * The page of `statement` after `lastId` — from its start without one — in
   * the order of the id, `pageSize` rows at most: a statement of its own,
   * read at once, so that no cursor waits while the files of the page before
   * are copied (see `copyFilesOfTheOrg`). Undefined when the source would
   * not give it even asked again (`readOnPassingFailure`): said in the run's
   * errors under `counted`, stage `query`.
   */
  private async filesPageAfter(
    state: ExecutionState,
    counted: ForgeFileObject,
    statement: string,
    lastId: string | undefined,
    pageSize: number,
  ): Promise<Record<string, unknown>[] | undefined> {
    const soql =
      statement + (lastId ? ` AND Id > '${lastId}'` : '') + ` ORDER BY Id LIMIT ${pageSize}`;
    try {
      return await this.readOnPassingFailure(counted, () =>
        this.deps.queryRecords(state.sourceOrgId, soql),
      );
    } catch (err) {
      state.errors.push({
        objectApiName: counted,
        stage: 'query',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: lastId ? `(files after ${lastId})` : '(files)',
            messages: [
              `Not read, so not copied — a run taken up reads them again: ${extractErrorMessage(err)}`,
            ],
          },
        ],
      });
      return undefined;
    }
  }

  /**
   * What `read` answers, asked again up to {@link READ_RETRIES} times when
   * the source could not answer for a reason that may pass — at once when a
   * cursor it read through expired, after a growing wait when the connection
   * dropped or the org was briefly unavailable — as `nextPage` asks a page
   * again. Anything else, or the last failure, is thrown.
   */
  private async readOnPassingFailure<T>(what: string, read: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await read();
      } catch (err) {
        const expired = isExpiredCursor(err);
        if ((!expired && !isPassingFailure(err)) || attempt >= READ_RETRIES || this.isAborted) {
          throw err;
        }
        if (!expired) await sleep(READ_RETRY_DELAY_MS * 2 ** attempt);
        logger.warn(
          `[forge] ${what}: the source ${expired ? 'let its cursor expire' : 'did not answer'} — ` +
            `asking again (${attempt + 1}/${READ_RETRIES}): ${extractErrorMessage(err)}`,
        );
      }
    }
  }

  /**
   * Of a page of the latest versions of Salesforce Files, the documents
   * linked to a record the run created, each as the file to copy onto those
   * records: their links read by the documents' ids, at most
   * `FILE_LINKS_AT_ONCE` at a time, asked again as `readOnPassingFailure`
   * does. A link to a record the run did not create — a user, a library, a
   * record the target held — is left out; a document with none left is not
   * copied. Undefined when the links could not be read: said, and the page
   * left for a run taken up to read again (see `copyFilesOfTheOrg`). Links
   * past the bound of the read — documents shared on that many records — are
   * said too, the documents copied onto the records among those read.
   */
  private async documentsOnTheRunsRecords(
    state: ExecutionState,
    versions: readonly Record<string, unknown>[],
  ): Promise<FileToCopy[] | undefined> {
    const byDocument = new Map<string, Record<string, unknown>>();
    for (const version of versions) {
      const document = version['ContentDocumentId'];
      if (typeof document === 'string' && SALESFORCE_ID.test(document)) {
        byDocument.set(document, version);
      }
    }
    if (byDocument.size === 0) return [];
    const hostsOf = new Map<string, FileHost[]>();
    const say = (message: string): void => {
      state.errors.push({
        objectApiName: 'ContentDocument',
        stage: 'query',
        failedCount: 0,
        attemptedCount: 0,
        samples: [{ recordSummary: `(links of ${byDocument.size} files)`, messages: [message] }],
      });
    };
    let cut = false;
    try {
      const links = await this.readOnPassingFailure('ContentDocumentLink', () =>
        this.deps.queryRecords(
          state.sourceOrgId,
          'SELECT ContentDocumentId, LinkedEntityId, ShareType, Visibility FROM ContentDocumentLink ' +
            `WHERE ContentDocumentId IN (${[...byDocument.keys()].map((id) => `'${id}'`).join(', ')})`,
          () => (cut = true),
        ),
      );
      for (const link of links) {
        const document = link['ContentDocumentId'];
        const host = link['LinkedEntityId'];
        if (typeof document !== 'string' || typeof host !== 'string') continue;
        if (!takesFiles(state, host)) continue;
        const hosts = hostsOf.get(document) ?? [];
        if (hosts.some((known) => known.id === host)) continue;
        const shareType = link['ShareType'];
        const visibility = link['Visibility'];
        hosts.push({
          id: host,
          ...(typeof shareType === 'string' ? { shareType } : {}),
          ...(typeof visibility === 'string' ? { visibility } : {}),
        });
        hostsOf.set(document, hosts);
      }
    } catch (err) {
      say(`Not read, so not copied — a run taken up reads them again: ${extractErrorMessage(err)}`);
      return undefined;
    }
    if (cut) {
      say(
        'More links than the source reads at once: the files were copied onto the records ' +
          'of the run among those read, and may lack a link to the others.',
      );
    }
    const files: FileToCopy[] = [];
    for (const [document, hosts] of hostsOf) {
      const version = byDocument.get(document);
      const versionId = version?.['Id'];
      if (!version || typeof versionId !== 'string') continue;
      const title = version['Title'];
      const name = typeof title === 'string' && title !== '' ? title : document;
      const path = version['PathOnClient'];
      const size = version['ContentSize'];
      files.push({
        objectApiName: 'ContentDocument',
        sourceId: document,
        body: { objectApiName: 'ContentVersion', id: versionId },
        name,
        bytes: typeof size === 'number' && Number.isFinite(size) ? size : 0,
        hosts,
        fields: {
          Title: name,
          PathOnClient: typeof path === 'string' && path !== '' ? path : name,
          // Private to its owner in the source, it stays so in the target.
          ...(version['SharingPrivacy'] === 'P' ? { SharingPrivacy: 'P' } : {}),
        },
      });
    }
    return files;
  }

  /**
   * A node's turn in the first read pass of a two-pass run: it is read, then
   * the nodes that waited for it take their turn.
   *
   * Unless a lookup its rows may not leave empty points at an object whose
   * turn is still to come: then it waits for that turn. The order of the pass
   * puts parents first, but it cannot order the members of a cycle, and read
   * before such a parent, the rows are held to the ids of it the run has met
   * so far rather than to its rows. Run for real, an opportunity's order
   * actions came before its orders: lookups that can name nearly any object
   * had put an opportunity's id and a quote's in scope as orders, the actions
   * were read under those, and none of the eleven that the orders read
   * afterwards hold came with them.
   */
  private async readInTurn(node: ForgeGraphNode, state: ExecutionState): Promise<void> {
    state.turnsAhead.delete(node.objectApiName);
    await this.readNode(node, state, true, false);
    const waits = [...state.waitingFor.values()].some((nodes) => nodes.includes(node));
    if (waits) return;
    await this.readUnderWhatWaited(node.objectApiName, state, 'at its turn');
    await this.endTurn(node.objectApiName, state);
  }

  /**
   * Once `objectApiName` has been read late — after waiting for its turn, or
   * put off — read again under its rows the nodes read before it under it
   * (`parentsStillToReadOf`), and follow down what that adds
   * (`readUnderRowsAdded`). Read at its turn, it is read in the order of the
   * pass, and the nodes whose turn came before are left as they were read.
   *
   * A node that waits leaves the order of the pass, which puts parents first,
   * and what was read under it at its turn went by the ids of it met so far:
   * run between two sandboxes, a product's quote lines were read while the
   * opportunity's lines waited for the opportunity, and two lines of the
   * synced quote, tied to the opportunity's lines, were left out without an
   * error. Holding such a node back until the waiting one is read would keep
   * what it names from the nodes read in between: made to wait, the quote
   * lines named no quote before the opportunity's turn, which found nothing,
   * and the orders were read before the account was known, four of eleven.
   * So the node is read at its turn, as before, and again under the rows that
   * came late: those read while it waited.
   *
   * An object that waited and was put off in turn is read with the nodes put
   * off, and what waited for it read again then.
   *
   * An object put off, nothing having named it at its turn, is read after
   * the first pass, and every node read before under it went by the ids of it
   * met so far. Run between two sandboxes, a product's clone read an
   * opportunity's lines with the opportunity put off: one of its three lines
   * came with the clone. It read its quotes and the account so too, and the
   * email and task on a quote, the account's two pricing conditions and its
   * other opportunity, with that opportunity's line, came with it only once
   * read again under them. Read after the catalog, by what the catalog's rows
   * name — a classification, its attributes and their definitions — an object
   * is shared as the catalog is, and of the nodes read before it only those
   * that cannot be written without it, or were read while it waited, are
   * read again under it: read again under each of those, the feed items,
   * tasks and emails of the same clone brought none.
   */
  private async readUnderWhatWaited(
    objectApiName: string,
    state: ExecutionState,
    readLate: ReadLate,
  ): Promise<void> {
    const cache = state.scopeCache;
    const again = state.readAgainUnder.get(objectApiName);
    if (!cache || !again || !cache.isRead(objectApiName)) return;
    state.readAgainUnder.delete(objectApiName);
    for (const { node, fieldInfos, whileWaiting } of again) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      if (state.failedObjects.has(node.objectApiName)) continue;
      if (readLate === 'at its turn' && !whileWaiting) continue;
      if (
        readLate === 'after the catalog' &&
        !whileWaiting &&
        !requiredSingleParents(node.objectApiName, fieldInfos).includes(objectApiName)
      ) {
        continue;
      }
      if (await this.readAgainUnderRowsOf(state, node, [...fieldInfos], objectApiName)) {
        await this.readUnderRowsAdded(node.objectApiName, state, 1);
      }
    }
  }

  /**
   * Read `node` again under the rows of `parent` in scope, as a node read
   * after it would have been, and add what the run did not hold. Returns
   * whether that added a row.
   */
  private async readAgainUnderRowsOf(
    state: ExecutionState,
    node: ForgeGraphNode,
    fields: FieldInfo[],
    parent: string,
  ): Promise<boolean> {
    const query = buildNodeQuery({
      node,
      fieldInfos: fields,
      extraWhere: this.filterOf(state, node.objectApiName),
      fieldsLeftOut: state.config.fieldExclusions[node.objectApiName],
      ...scopeOfTheRun(state, CATALOG_OBJECTS),
      under: new Set([parent]),
    });
    if (query.kind !== 'query') return false;
    noteReadUnder(state, node.objectApiName, new Set([parent]));
    const fresh = await this.readMore(
      state,
      node,
      fields,
      query.statements,
      `under the ${parent} records read after it`,
      async (rows) => rows.filter((row) => isHeldOnceRead(row, query.heldOnceRead)),
    );
    return fresh.length > 0;
  }

  /**
   * Rows of `objectApiName` a read again has just added: the nodes read under
   * it before, which never saw them, are read again under its rows, and what
   * each adds is followed down the same way, `level` being how far below the
   * object read late these rows are — to {@link READ_AGAIN_DEPTH} at most.
   *
   * Read again under the quotes a product's clone read late, an opportunity
   * synced to one came with it; the opportunity's lines had been read under
   * the opportunities read before it, and its line came only once they were
   * read again under it. Only the nodes already read are asked: one whose
   * turn is still to come, or that waits, or was put off, reads under these
   * rows at its own read.
   */
  private async readUnderRowsAdded(
    objectApiName: string,
    state: ExecutionState,
    level: number,
  ): Promise<void> {
    const cache = state.scopeCache;
    if (!cache || level >= READ_AGAIN_DEPTH) return;
    const { config } = state;
    const under = new Set(
      followedEdges(state.graph)
        .filter((e) => e.sourceObject === objectApiName && e.targetObject !== objectApiName)
        .map((e) => e.targetObject),
    );
    for (const node of state.graph.nodes) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      const child = node.objectApiName;
      if (
        !node.included ||
        !under.has(child) ||
        !cache.isRead(child) ||
        child === config.rootObjectApiName ||
        CATALOG_OBJECTS.has(child) ||
        config.referenceDataObjects.has(child) ||
        state.failedObjects.has(child) ||
        state.notCreatable.has(child)
      ) {
        continue;
      }
      const again = await this.fieldsReadAgain(state, node);
      if (!again || !(await this.readAgainUnderRowsOf(state, node, again.fields, objectApiName))) {
        continue;
      }
      // Said as a read of the object says them, now that it has rows to write.
      if (again.described) this.withoutFileContent(state, child, again.described, true);
      await this.readUnderRowsAdded(child, state, level + 1);
    }
  }

  /**
   * Read by id the records `rows` of `objectApiName` cannot be written without
   * that the run has not read: each named by a lookup of theirs that may not
   * be left empty and names one object (`requiredParentsOf`), whose read is
   * over and did not take it. Read now, before anything is written, such a
   * record goes to the target in its object's turn, ahead of the rows that
   * need it — or is linked to the record the target holds, as any row of its
   * object is — and what is read under it follows as for any row read late
   * (`readUnderRowsAdded`), three levels below it at most. What it cannot be
   * written without is read in turn (`readMore`).
   *
   * Run between two sandboxes, a clone of a case read its two accounts, then
   * the insurance policy the case names, whose named insured — a lookup the
   * policy may not leave empty — was neither: the account's read was over,
   * the policy was refused for want of it, and its three coverages were held
   * back behind it.
   *
   * Only the records that would otherwise cost their rows: an optional lookup
   * at a record outside the clone is left empty, as before, and a record the
   * target already holds for the run, one the platform writes itself, or one
   * held back for an object the user excluded is not asked for. Nor are the
   * root's object, read by the root's id alone, and the catalog, read by what
   * the records name once they are all read (`readCatalogAgain`); nor an
   * object mapped by name, one that failed, or one the target cannot take.
   * Each record is asked once a run, and the cap on each object holds.
   */
  private async readWhatTheyCannotBeWrittenWithout(
    state: ExecutionState,
    objectApiName: string,
    fieldInfos: readonly FieldInfo[],
    rows: readonly Record<string, unknown>[],
  ): Promise<void> {
    const cache = state.scopeCache;
    if (!cache || rows.length === 0) return;
    const { config } = state;
    const leftOut = new Set(config.fieldExclusions[objectApiName] ?? []);
    const alone = bringsItsParentAlone(state, objectApiName, fieldInfos, CATALOG_OBJECTS);
    const toAsk = new Map<string, Set<string>>();
    for (const field of fieldInfos) {
      const targets = field.referenceTo ?? [];
      if (
        !field.isReference ||
        targets.length !== 1 ||
        leftOut.has(field.name) ||
        !isSettableField(field) ||
        !isRequiredLookup(objectApiName, field.name, field.nillable)
      ) {
        continue;
      }
      const [parent] = targets;
      if (
        parent === objectApiName ||
        parent === config.rootObjectApiName ||
        CATALOG_OBJECTS.has(parent) ||
        config.referenceDataObjects.has(parent) ||
        !state.readObjects.has(parent) ||
        state.failedObjects.has(parent) ||
        state.notCreatable.has(parent) ||
        !cache.isRead(parent)
      ) {
        continue;
      }
      const taken = cache.scopeOf(parent);
      const asked = state.askedForRowsThatNeedThem.get(parent);
      const heldBack = state.heldForExclusions.get(parent);
      for (const row of rows) {
        const id = row[field.name];
        if (
          typeof id !== 'string' ||
          id === '' ||
          taken?.has(id) ||
          asked?.has(id) ||
          heldBack?.has(id) ||
          state.remapper.get(id) ||
          state.leftToThePlatform.has(id) ||
          alone(row, field.name)
        ) {
          continue;
        }
        toAsk.set(parent, (toAsk.get(parent) ?? new Set<string>()).add(id));
      }
    }
    for (const [parent, ids] of toAsk) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      const node = state.graph.nodes.find((n) => n.included && n.objectApiName === parent);
      if (!node) continue;
      const asked = state.askedForRowsThatNeedThem.get(parent) ?? new Set<string>();
      for (const id of ids) asked.add(id);
      state.askedForRowsThatNeedThem.set(parent, asked);
      const again = await this.fieldsReadAgain(state, node);
      if (!again) continue;
      const fresh = await this.readMore(
        state,
        node,
        again.fields,
        new ScopedSoqlBuilder().buildById({
          objectApiName: parent,
          selectFields: columnsToRead(parent, again.fields, config.fieldExclusions[parent]),
          ids,
          extraWhere: this.filterOf(state, parent),
        }),
        `which the ${objectApiName} records read after it cannot be written without`,
      );
      if (fresh.length === 0) continue;
      // Said as a read of the object says them, now that it has rows to write.
      if (again.described) this.withoutFileContent(state, parent, again.described, true);
      await this.readUnderRowsAdded(parent, state, 0);
    }
  }

  /**
   * Read by id, once every node has been read, the records the rows read
   * cannot be written without that no node of the graph holds — each named by
   * a lookup of theirs that may not be left empty and names one object — and
   * the records those cannot be written without in turn,
   * {@link PARENT_LEVELS_OUTSIDE_THE_GRAPH} levels up at most. Returns whether
   * any row wanted one.
   *
   * Run between two sandboxes, a direct clone of a case read the case's
   * invoice junction, a child of the case whose master-detail names an
   * invoice: discovery walks nothing of an object at the depth asked, so the
   * invoice's object was in no node, and the junction was refused,
   * `REQUIRED_FIELD_MISSING: Required fields are missing: [Invoice__c]`.
   * Walking such a parent in discovery made it a node like any other, and a
   * node is a scope for the children the graph already holds: the graph grew
   * to a hundred objects, a product added brought every coverage of the
   * products in the org, and the clone wrote some thirty-four thousand
   * records into a client sandbox.
   *
   * Read here, after every node, by the ids the rows name and by nothing
   * else, such a record is the scope of no read and brings nothing under it:
   * the nodes of the graph read what they read without it. It is written in a
   * turn of its own, ahead of the rows that need it, or linked to the record
   * the target holds, as any row is matched, on the user's choices for its
   * object. Its optional lookups are never followed: one at a record outside
   * the clone is left empty. A record of an object of the graph that such a
   * record needs and no read of the graph took is read the same way, and
   * written in that object's turn.
   *
   * An object the target refuses inserts of, or does not have, is not read:
   * the rows that need one of its records are held back and said, as the rows
   * an exclusion holds back are — but for a row whose object in the target
   * does not carry the lookup, which goes in without it, as before.
   *
   * Not asked: a record the target already holds for the run, one the
   * platform writes itself, one held back already, or one a row the run it
   * retries wrote needs; nor a record of the root's object, read by the root's
   * id alone, of the catalog, read by what the records name, of an object
   * mapped by name, excluded by the user, or that no copy writes
   * (`isNeverCopied`). A run that keeps the source's ids for the records it
   * does not write (`referenceFallback: 'keep'`) reads none: those ids name
   * the target's own records. Each record is asked once a run, the cap on each
   * object holds, and so does the user's filter on it.
   */
  private async readParentsOutsideTheGraph(state: ExecutionState): Promise<boolean> {
    const { config } = state;
    if (!state.scopeCache || config.referenceFallback !== 'nullify') return false;
    const nodesOfGraph = new Map(state.graph.nodes.map((n) => [n.objectApiName, n]));
    /** Per object outside the graph, why the target takes none of its records; null when it takes them. */
    const refusals = new Map<string, TargetRefusal | null>();
    /** Per object, the target's field sets, once asked whether it carries a lookup; null when they could not be read. */
    const targetSets = new Map<string, TargetFieldSets | null>();
    let wantedAny = false;
    let rows: RowsOfAnObject[] = [...state.preread]
      .filter(([objectApiName]) => !state.failedObjects.has(objectApiName))
      .map(([objectApiName, read]) => ({
        objectApiName,
        fieldInfos: read.fieldInfos,
        records: read.records,
      }));
    for (let level = 0; level < PARENT_LEVELS_OUTSIDE_THE_GRAPH && rows.length > 0; level++) {
      const wanted = this.parentsWanted(state, rows, level > 0, nodesOfGraph);
      if (wanted.size > 0) wantedAny = true;
      // What the target cannot take first: a row held back for one of those
      // wants nothing more read for it.
      const readable: Array<[string, ParentsWanted]> = [];
      for (const [parent, want] of wanted) {
        if (this.isAborted) {
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        const refusal = await this.refusalOf(state, parent, nodesOfGraph.get(parent), refusals);
        if (refusal) await this.holdBackForARefusedParent(state, parent, refusal, want, targetSets);
        else readable.push([parent, want]);
      }
      const added: RowsOfAnObject[] = [];
      for (const [parent, want] of readable) {
        if (this.isAborted) {
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        const still = stillWanted(state, want);
        if (still.ids.size === 0) continue;
        const fresh = await this.readParentsById(state, parent, nodesOfGraph.get(parent), still);
        if (fresh) added.push(fresh);
      }
      rows = added;
    }
    return wantedAny;
  }

  /**
   * What `rows` want, by object, of the records no read took that they cannot
   * be written without: see `readParentsOutsideTheGraph`.
   *
   * @param ofParents - Whether the rows are records read by id for the rows
   *   that need them, which want what no read of the graph took of one of its
   *   objects too. The graph's own rows want only what no node holds: a record
   *   of an object read before them was read with them
   *   (`readWhatTheyCannotBeWrittenWithout`), and an object the graph holds
   *   and leaves out stays out.
   */
  private parentsWanted(
    state: ExecutionState,
    rows: readonly RowsOfAnObject[],
    ofParents: boolean,
    nodesOfGraph: ReadonlyMap<string, ForgeGraphNode>,
  ): Map<string, ParentsWanted> {
    const { config } = state;
    const wanted = new Map<string, ParentsWanted>();
    /** Per object, the ids of the rows the run holds of it to write. */
    const inHand = new Map<string, Set<string>>();
    const held = (parent: string): Set<string> => {
      let ids = inHand.get(parent);
      if (!ids) {
        ids = new Set(
          (state.preread.get(parent)?.records ?? []).flatMap((r) =>
            typeof r['Id'] === 'string' ? [r['Id']] : [],
          ),
        );
        inHand.set(parent, ids);
      }
      return ids;
    };
    for (const { objectApiName, fieldInfos, records } of rows) {
      const leftOut = new Set(config.fieldExclusions[objectApiName] ?? []);
      const alone = bringsItsParentAlone(state, objectApiName, fieldInfos, CATALOG_OBJECTS);
      for (const field of fieldInfos) {
        const targets = field.referenceTo ?? [];
        if (
          !field.isReference ||
          targets.length !== 1 ||
          leftOut.has(field.name) ||
          !isSettableField(field) ||
          !isRequiredLookup(objectApiName, field.name, field.nillable)
        ) {
          continue;
        }
        const [parent] = targets;
        if (
          parent === objectApiName ||
          parent === config.rootObjectApiName ||
          CATALOG_OBJECTS.has(parent) ||
          config.referenceDataObjects.has(parent) ||
          config.excludedObjects.has(parent) ||
          neverCopiedIn(state, parent)
        ) {
          continue;
        }
        const node = nodesOfGraph.get(parent);
        const ofTheGraph =
          node && (!ofParents || !node.included || state.failedObjects.has(parent));
        const asked = state.askedForRowsThatNeedThem.get(parent);
        const heldBack = state.heldForExclusions.get(parent);
        for (const row of records) {
          const id = row[field.name];
          if (
            typeof id !== 'string' ||
            id === '' ||
            wasWrittenBefore(config, row) ||
            state.remapper.get(id) ||
            state.leftToThePlatform.has(id) ||
            asked?.has(id) ||
            heldBack?.has(id) ||
            held(parent).has(id) ||
            (ofTheGraph && !alone(row, field.name))
          ) {
            continue;
          }
          let want = wanted.get(parent);
          if (!want) {
            want = { ids: new Set<string>(), neededBy: new Set<string>(), rows: [] };
            wanted.set(parent, want);
          }
          want.ids.add(id);
          want.neededBy.add(objectApiName);
          want.rows.push({ objectApiName, row, field: field.name });
        }
      }
    }
    return wanted;
  }

  /**
   * Why the target takes no record of `parent`, or nothing when it takes them:
   * for an object of the graph, as the check before the node loop found; for
   * one outside it, from the target's describe, asked once a run. A check that
   * fails for another reason is said, and the records are read all the same,
   * as a node's are.
   */
  private async refusalOf(
    state: ExecutionState,
    parent: string,
    node: ForgeGraphNode | undefined,
    refusals: Map<string, TargetRefusal | null>,
  ): Promise<TargetRefusal | undefined> {
    if (node) {
      if (state.notInTarget.has(parent)) return 'not-in-target';
      return state.notCreatable.has(parent) ? 'not-creatable' : undefined;
    }
    const known = refusals.get(parent);
    if (known !== undefined) return known ?? undefined;
    let refusal: TargetRefusal | undefined;
    const isObjectCreatable = this.deps.isObjectCreatable;
    if (isObjectCreatable) {
      try {
        if (!(await isObjectCreatable(state.targetOrgId, parent))) refusal = 'not-creatable';
      } catch (err) {
        if (isNotFound(err)) {
          refusal = 'not-in-target';
        } else {
          state.errors.push({
            objectApiName: parent,
            stage: 'scope',
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: '(target describe failed)',
                messages: [
                  `isObjectCreatable check failed: ${err instanceof Error ? err.message : String(err)}`,
                ],
              },
            ],
          });
        }
      }
    }
    refusals.set(parent, refusal ?? null);
    return refusal;
  }

  /**
   * Hold back the rows that want a record of `parent`, an object the target
   * refuses inserts of or does not have: counted as failed and said, as the
   * rows an exclusion holds back are, before anything is written — and what
   * cannot be written without them after them (`holdBackWhatHeldRowsCost`).
   * Not a row whose object in the target does not carry the lookup, which
   * goes in without it, as before (`carriesTheLookup`).
   */
  private async holdBackForARefusedParent(
    state: ExecutionState,
    parent: string,
    refusal: TargetRefusal,
    wanted: ParentsWanted,
    targetSets: Map<string, TargetFieldSets | null>,
  ): Promise<void> {
    type Held = Map<string, { row: Record<string, unknown>; why: HeldForExclusion }>;
    /** Per object, the rows held back, by source id: a row wanting two such records once. */
    const byObject = new Map<string, Held>();
    for (const { objectApiName, row, field } of wanted.rows) {
      const id = row['Id'];
      if (typeof id !== 'string' || byObject.get(objectApiName)?.has(id)) continue;
      if (!(await this.carriesTheLookup(state, objectApiName, field, targetSets))) continue;
      const held: Held = byObject.get(objectApiName) ?? new Map();
      held.set(id, { row, why: { field, excluded: parent, target: refusal } });
      byObject.set(objectApiName, held);
    }
    for (const [objectApiName, held] of byObject) {
      const read = state.preread.get(objectApiName);
      if (!read) continue;
      const kept = read.records.filter(
        (row) => typeof row['Id'] !== 'string' || !held.has(row['Id']),
      );
      this.holdBackRowsRead(
        state,
        objectApiName,
        read,
        kept,
        [...held].map(([id, { row, why }]) => ({ id, row, why })),
      );
    }
  }

  /**
   * Whether the target's `objectApiName` takes `field` at insert — or the user
   * renamed it, the field map answering for it: a row sent without the record
   * it names is then refused. A target whose describe fails is taken to.
   * Where the target does not carry the lookup, the row goes in without it.
   */
  private async carriesTheLookup(
    state: ExecutionState,
    objectApiName: string,
    field: string,
    targetSets: Map<string, TargetFieldSets | null>,
  ): Promise<boolean> {
    if (state.config.fieldMappings[objectApiName]?.[field]) return true;
    let sets = targetSets.get(objectApiName);
    if (sets === undefined) {
      try {
        sets = await describeTargetFieldSets(
          this.deps.describeFields,
          state.targetOrgId,
          objectApiName,
        );
      } catch {
        sets = null;
      }
      targetSets.set(objectApiName, sets);
    }
    return sets === null || sets.creatable.has(field);
  }

  /**
   * Read by id the records of `parent` that rows cannot be written without —
   * of an object no node holds, or of one whose records no read of the graph
   * took — and add them to what the write pass writes, to what the run says
   * it read and, on a dry run, to what it would insert: into no scope, so
   * nothing is read under them. Returns the rows added, for what they cannot
   * be written without in turn; nothing when none was.
   *
   * @param node - The object's node, when the graph holds it.
   */
  private async readParentsById(
    state: ExecutionState,
    parent: string,
    node: ForgeGraphNode | undefined,
    wanted: ParentsWanted,
  ): Promise<RowsOfAnObject | undefined> {
    const { config } = state;
    const neededBy = [...wanted.neededBy].sort().join(', ');
    // The cap on each object counts what the run holds of it already.
    const cap = config.maxRecordsPerObject ? Math.floor(config.maxRecordsPerObject) : 0;
    const room = cap > 0 ? cap - (state.readByObject.get(parent) ?? 0) : 0;
    // The rows that need these parents go without them: said with the object.
    if (cap > 0 && room <= 0) {
      if (wanted.ids.size > 0) state.cappedObjects.add(parent);
      return undefined;
    }
    const before = state.preread.get(parent);
    let fields: FieldInfo[];
    let described: FieldInfo[] | undefined;
    if (before) {
      fields = [...before.fieldInfos];
    } else {
      try {
        described = await this.deps.describeFields(state.sourceOrgId, parent);
        if (described.length === 0) throw new Error(describesNoField(parent, 'source org'));
      } catch (err) {
        state.errors.push({
          objectApiName: parent,
          stage: 'query',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: `(describe, for the ${neededBy} records that cannot be written without its records)`,
              messages: [extractErrorMessage(err)],
            },
          ],
        });
        return undefined;
      }
      // Never read, so never written: see `withoutFileContent`.
      fields = described.filter((f) => !isFileContentField(f));
    }
    const asked = state.askedForRowsThatNeedThem.get(parent) ?? new Set<string>();
    for (const id of wanted.ids) asked.add(id);
    state.askedForRowsThatNeedThem.set(parent, asked);
    const statements = new ScopedSoqlBuilder().buildById({
      objectApiName: parent,
      selectFields: columnsToRead(parent, fields, config.fieldExclusions[parent]),
      ids: wanted.ids,
      extraWhere: this.filterOf(state, parent),
    });
    this.holdTheRootsReading(state, parent, statements.length);
    let read: Record<string, unknown>[];
    try {
      read = await queryNodeRecords(
        room > 0
          ? cappedQuery(statements, room, { byIdCount: statements.length })
          : { kind: 'query', statements, byIdCount: statements.length },
        (soql) => this.readWholeOf(state, parent, soql, () => state.truncatedObjects.add(parent)),
        undefined,
        () => state.cappedObjects.add(parent),
      );
    } catch (err) {
      if (err instanceof ForgeAbortedError) throw err;
      state.errors.push({
        objectApiName: parent,
        stage: 'query',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: `(read by id, for the ${neededBy} records that cannot be written without them)`,
            messages: [extractErrorMessage(err)],
          },
        ],
      });
      return undefined;
    }
    noteIdsRead(state, read);
    const inHand = new Set(
      (before?.records ?? []).flatMap((r) => (typeof r['Id'] === 'string' ? [r['Id']] : [])),
    );
    const fresh = read.filter((r) => typeof r['Id'] !== 'string' || !inHand.has(r['Id']));
    const levelOf = (object: string): number =>
      (
        state.graph.nodes.find((n) => n.objectApiName === object) ??
        state.parentsOutside.get(object)
      )?.level ?? 0;
    const theNode =
      node ??
      state.parentsOutside.get(parent) ??
      nodeTheRunAdds(parent, fields, 1 + Math.max(0, ...[...wanted.neededBy].map(levelOf)));
    // What an exclusion of the user's holds back and what the platform writes
    // itself, as at any read: the rows that need those are held back after
    // them (`holdBackWhatHeldRowsCost`).
    const heldBefore = new Set(state.heldForExclusions.get(parent)?.keys() ?? []);
    this.holdBackWhatExclusionsCost(
      state,
      theNode,
      fields,
      fresh,
      undefined,
      await this.excludedByKeyPrefix(state, parent, fields),
    );
    const heldNow = [...(state.heldForExclusions.get(parent) ?? [])].filter(
      ([id]) => !heldBefore.has(id),
    );
    this.leaveToThePlatform(state, parent, fresh, fields);
    if (fresh.length === 0 && heldNow.length === 0) return undefined;
    const createableSet =
      before?.createableSet ?? new Set(fields.filter((f) => f.createable).map((f) => f.name));
    if (fresh.length > 0) {
      state.preread.set(
        parent,
        before
          ? { ...before, records: [...before.records, ...fresh] }
          : { fieldInfos: fields, createableSet, records: fresh, targetSetsPending: null },
      );
      // Said as a read of the object says them, now that it has rows to write.
      if (described) this.withoutFileContent(state, parent, described, true);
      if (!node) {
        state.parentsOutside.set(parent, theNode);
        state.writtenObjects.add(parent);
      } else if (!before) {
        // Left out of scope by its read, the object was counted as skipped.
        state.skippedCount--;
      }
      const firstId = fresh.find((r) => typeof r['Id'] === 'string')?.['Id'];
      if (typeof firstId === 'string' && !state.sourceKeyPrefixes.has(parent)) {
        state.sourceKeyPrefixes.set(parent, firstId.slice(0, 3));
      }
      const said = state.readAsParents.get(parent) ?? { count: 0, neededBy: new Set<string>() };
      said.count += fresh.length;
      for (const object of wanted.neededBy) said.neededBy.add(object);
      state.readAsParents.set(parent, said);
    } else if (!node) {
      // Every record read held back: said as a node whose every row is, at its read.
      const heldOfParent = state.heldForExclusions.get(parent);
      if (heldOfParent) {
        state.onProgress({
          objectName: parent,
          status: 'error',
          progress: 100,
          message: nothingWrittenMessage(parent, heldOfParent, false),
        });
      }
    }
    // The rows held back were read to be cloned, and are counted with them.
    state.readByObject.set(
      parent,
      (state.readByObject.get(parent) ?? 0) + fresh.length + heldNow.length,
    );
    this.holdTheRootsRows(state, parent);
    if (config.dryRun) {
      const withTheirAccount =
        fresh.length > 0
          ? await this.writtenWithTheirAccountOnADryRun(state, parent, fresh, createableSet)
          : 0;
      const more = before ? 'more ' : '';
      state.onProgress({
        objectName: parent,
        status: 'running',
        progress: 0,
        message:
          `[dry-run] ${parent}: ${fresh.length - withTheirAccount} ${more}record(s) ` +
          (await wouldBeWrittenAtTheRead(state, this.deps, parent, fields, createableSet, fresh)) +
          (withTheirAccount > 0
            ? `, ${withTheirAccount} ${more}would be written by the platform with ${writtenWithWords(parent)}`
            : '') +
          `, which the ${neededBy} records cannot be written without: read by id, ` +
          'nothing read under them' +
          failedHeldBack(heldForExclusionsWhy(heldNow.map(([, why]) => why)), before !== undefined),
      });
    }
    return fresh.length > 0
      ? { objectApiName: parent, fieldInfos: fields, records: fresh }
      : undefined;
  }

  /**
   * The turn of `objectApiName` in the first read pass is over: the nodes that
   * waited for it take theirs. Put off rather than read, it is read after the
   * pass, and what they read before it is read again under its rows then
   * (`readUnderWhatWaited`).
   */
  private async endTurn(objectApiName: string, state: ExecutionState): Promise<void> {
    state.turnsAhead.delete(objectApiName);
    const waiting = state.waitingFor.get(objectApiName);
    if (!waiting) return;
    state.waitingFor.delete(objectApiName);
    for (const node of waiting) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      await this.readInTurn(node, state);
    }
  }

  /**
   * Read one node from the source org: describe its fields, resolve its
   * scope, query its rows, and seed the scope cache with what they point at.
   *
   * Returns true when the node has rows the write stage should carry. The
   * branches that finish here — out of scope, refused by the target,
   * reference data resolved by name — return false having already reported
   * themselves; a node put off, or read to be read again, returns false as
   * well. A simulation's rows go to the write stage as a real run's do.
   *
   * `prefetchTargetDescribe` starts the target-org describe alongside the
   * source query, which saves a round-trip when the write follows straight
   * away. A two-phase run leaves it off: every node would describe at once,
   * against an org that has not been asked for a single row yet.
   */
  private async readNode(
    node: ForgeGraphNode,
    state: ExecutionState,
    allowDefer: boolean,
    prefetchTargetDescribe: boolean,
  ): Promise<boolean> {
    const { config, sourceOrgId, targetOrgId, onProgress, remapper } = state;
    // Read again, a node of the catalog read at its turn holds the rows this
    // read takes: see `readAtItsTurn`.
    state.readAtItsTurn.delete(node.objectApiName);
    // A node read page by page: this read takes its next page. See `streamNode`.
    const cursor = state.cursors.get(node.objectApiName);
    try {
      // Step 1: Scanning — describe fields to build SOQL and filter sets.
      // Said, and described, once for a node read page by page.
      if (!cursor || cursor.taken === 0) {
        onProgress({
          objectName: node.objectApiName,
          status: 'scanning',
          progress: 0,
          message: `Querying ${node.objectApiName} records...`,
        });
      }

      const described =
        cursor?.described ?? (await this.deps.describeFields(sourceOrgId, node.objectApiName));
      if (cursor) cursor.described = described;
      // Never read, so never written: see `withoutFileContent`. Said once the
      // rows are in, of an object with rows to write.
      const fieldInfos = described.filter((f) => !isFileContentField(f));
      const createableSet = new Set(fieldInfos.filter((f) => f.createable).map((f) => f.name));
      // A lookup the rows may not leave empty, at an object that failed: none
      // of them could be written, so none is read.
      if (await this.skipForFailedParent(node, state, fieldInfos)) return false;

      // A lookup the rows may not leave empty, at an object whose turn is
      // still to come: the node waits for that turn. See `readInTurn`. Not
      // the root, read by its id whatever it points at: every scope starts
      // from it, and the parents it names are read by what it names.
      if (allowDefer && node.objectApiName !== config.rootObjectApiName) {
        const parent = requiredParentAhead(node.objectApiName, fieldInfos, state.turnsAhead);
        if (parent) {
          state.waitingFor.set(parent, [...(state.waitingFor.get(parent) ?? []), node]);
          return false;
        }
      }

      const queryInput: NodeQueryInput = {
        node,
        fieldInfos,
        extraWhere: withTheWhereOfAPass(this.filterOf(state, node.objectApiName), cursor?.pass),
        fieldsLeftOut: config.fieldExclusions[node.objectApiName],
        maxRecordsPerObject: cursor
          ? state.sample?.drawn.has(node.objectApiName)
            ? undefined
            : this.pagedLimit(state, cursor)
          : config.maxRecordsPerObject,
        ...(cursor
          ? { inIdOrder: cursor.resumeAfter !== undefined ? { afterId: cursor.resumeAfter } : {} }
          : {}),
        ...scopeOfTheRun(state, CATALOG_OBJECTS),
        // The root's object is read after the first pass only as the catalog
        // object it is, for the second time: see below.
        rootReadAgain: !allowDefer && node.objectApiName === config.rootObjectApiName,
      };
      const query = buildNodeQuery(queryInput);
      if (allowDefer && this.waitsForWhatPointsAtIt(node, query, state)) {
        state.catalogNodes.push({ node, fieldInfos });
        return false;
      }
      if (query.kind === 'skip') {
        if (allowDefer && query.reason === UNSCOPED_NO_PARENT_REASON) {
          state.deferredNodes.push(node);
          return false;
        }
        // Every row named of it left out, only rows held back naming them
        // (`leaveOutWhatOnlyRowsHeldBackName`): held back with them, not
        // skipped. A row a record read afterwards names is still read.
        const heldOfNode = state.heldForExclusions.get(node.objectApiName);
        if (heldOfNode && heldOfNode.size > 0) {
          state.readByObject.set(node.objectApiName, heldOfNode.size);
          onProgress({
            objectName: node.objectApiName,
            status: 'error',
            progress: 100,
            message: nothingWrittenMessage(node.objectApiName, heldOfNode, false),
          });
          return false;
        }
        // Nothing the run read points at it or sits above it, so the clone
        // holds no record of it: skipped, with nothing wrong. Listed among the
        // errors as well, as 0 of 0, such objects were all six errors of a
        // real dry run.
        state.skippedCount++;
        onProgress({
          objectName: node.objectApiName,
          status: 'skipped',
          progress: 100,
          message: `Skipped ${node.objectApiName} (out of scope: ${query.reason})`,
        });
        return false;
      }
      // One row of an object the target refuses says whether the clone holds
      // any: no more is read, and what is read goes into no scope.
      if (state.notCreatable.has(node.objectApiName)) {
        const probe = buildNodeQuery({ ...queryInput, maxRecordsPerObject: 1 });
        const held =
          probe.kind === 'query'
            ? await queryNodeRecords(probe, (soql) => this.deps.queryRecords(sourceOrgId, soql))
            : [];
        this.reportNotCreatable(node, state, held.length > 0);
        return false;
      }

      // A clone from records holds its read to the requests it may send the
      // source, before the node's statements go; and says what each object
      // was read under.
      this.holdTheRootsReading(state, node.objectApiName, query.statements.length);
      noteReadUnder(state, node.objectApiName);
      if (state.roots && query.readUnder) {
        const under = state.readUnder.get(node.objectApiName) ?? new Set<string>();
        for (const parent of query.readUnder) under.add(parent);
        state.readUnder.set(node.objectApiName, under);
      }

      // The target describe does not depend on the source rows, so it runs
      // while they are read instead of after: one round-trip less of waiting
      // per node. It is settled into a value here and read below, so a failed
      // describe cannot surface as an unhandled rejection when the query fails
      // first. Only started on the path that writes, a simulation's too.
      const writes = prefetchTargetDescribe && !config.referenceDataObjects.has(node.objectApiName);
      const targetSetsPending = writes
        ? (cursor?.targetSets ??
          settledTargetFieldSets(this.deps.describeFields, targetOrgId, node.objectApiName))
        : null;
      if (cursor) cursor.targetSets = targetSetsPending;

      const reached = state.scopeCache ? new Set<string>() : undefined;
      // A page whose cursor the org could not go on with is read again after
      // the last row the run has: the statement of the rest, as the first
      // read would have asked it from there. See `nextPage`.
      const fromHere = cursor
        ? (afterId: string): string | undefined => {
            const rest = buildNodeQuery({
              ...queryInput,
              maxRecordsPerObject: cursor.room === undefined ? undefined : Math.max(1, cursor.room),
              inIdOrder: { afterId },
            });
            return rest.kind === 'query' && rest.statements.length === 1
              ? rest.statements[0]
              : undefined;
          }
        : undefined;
      const fetched = await queryNodeRecords(
        query,
        (soql) =>
          cursor
            ? this.nextPage(state, node, cursor, soql, fromHere)
            : this.readWhole(state, node.objectApiName, soql),
        reached,
        () => state.cappedObjects.add(node.objectApiName),
      );
      if (!cursor) state.sample?.readToTheEnd.set(node.objectApiName, fetched.length);
      // Its statement has no page left: the object is read.
      if (cursor?.ended && fetched.length === 0 && cursor.taken > 0) return false;
      // A pass writes only the rows it is for; the page's last id is where it
      // stands all the same (`nextPage`).
      let records = cursor?.pass ? fetched.filter(cursor.pass.keep) : fetched;
      const without = await cursor?.pass?.without?.(records);
      if (without) records = records.filter((row) => !without.has(String(row['Id'])));
      noteIdsRead(state, records);
      if (allowDefer && !cursor) {
        await leaveOutRootsNotRead(state, node.objectApiName, records, (soql) =>
          this.deps.queryRecords(sourceOrgId, soql),
        );
      }
      if (config.stream?.everything !== true) {
        sayArchivedActivities(state.errors, node.objectApiName, records, config);
      }
      this.keepWhatStatusesNeed(state, node, records, reached);
      const heldBack = this.holdBackWhatExclusionsCost(
        state,
        node,
        fieldInfos,
        records,
        reached,
        await this.excludedByKeyPrefix(state, node.objectApiName, fieldInfos),
      );
      if (reached) state.scopeCache?.addReached(node.objectApiName, reached);
      // Every id of an object begins with its key prefix, and the rows read
      // tell it without a describe — a dry run keeps none of them for later.
      const firstId = records.find((r) => typeof r['Id'] === 'string')?.['Id'];
      if (typeof firstId === 'string' && !state.sourceKeyPrefixes.has(node.objectApiName)) {
        state.sourceKeyPrefixes.set(node.objectApiName, firstId.slice(0, 3));
      }

      // Reference-data branch: resolve source IDs against target rows by
      // Name/DeveloperName instead of cloning. Adds entries to the IdRemapper
      // so downstream FKs pick up the correct target IDs naturally. A dry run
      // takes it too: it only reads the target, and skipped, the dry run
      // listed as "would be inserted" rows a real run links.
      if (config.referenceDataObjects.has(node.objectApiName)) {
        // Rows of the clone all the same: each is linked, or reported unmatched.
        state.readByObject.set(node.objectApiName, records.length);
        const refResolve = await state.referenceDataMapper.resolve(
          node.objectApiName,
          records,
          targetOrgId,
        );
        // Records the target already held, found by name: linked, never
        // created. Counted as created, they inflated what the run said it wrote.
        for (const m of refResolve.mappings) {
          remapper.addExisting(m.sourceId, m.targetId);
        }
        if (refResolve.unmatched.length > 0) {
          state.errors.push({
            objectApiName: node.objectApiName,
            stage: 'scope',
            failedCount: refResolve.unmatched.length,
            attemptedCount: records.length,
            // Never meant to be written, these rows are neither written nor
            // failed, where the rows the run holds back, said at this stage
            // too, are failures: the audit trail tells the two apart by it.
            referenceData: true,
            samples: referenceDataUnmatchedSamples(node.objectApiName, refResolve.unmatched),
          });
        }
        // Still seed the scope cache so FK propagation works.
        if (state.scopeCache) {
          seedOwnIds(state.scopeCache, node.objectApiName, records);
        }
        state.linkedCount += refResolve.mappings.length;
        onProgress({
          objectName: node.objectApiName,
          status: 'done',
          progress: 100,
          message: `Mapped ${node.objectApiName} via reference-data lookup: ${refResolve.mappings.length} resolved, ${refResolve.unmatched.length} unmatched`,
        });
        return false;
      }

      // What the platform writes itself is left out as soon as it is read,
      // and said: see `writtenByThePlatform`. The direct account-contact
      // relation waits for the write, as it is found in the target by the ids
      // the write makes. A tracked change needs nothing of the target, and
      // kept until the write it put what hangs from it in scope: a comment on
      // it, which cannot go in without it. Such a row is left out with it, as
      // it is read: a run of whole tables reads every comment, and one scope
      // reaches through the record the feed item is on.
      this.leaveToThePlatform(state, node.objectApiName, records, fieldInfos);

      // The standard price book is matched, never cloned: every org has
      // exactly one, it cannot be created, and the two were registered with
      // each other before anything was read. Left in, it was inserted like
      // any other book — a second "Standard Price Book" in the target on
      // every run, and a remapper entry that overwrote the match, so the
      // standard entries went to the copy and the platform refused them.
      if (node.objectApiName === PRICEBOOK_OBJECT && state.standardPricebookId) {
        const standardId = state.standardPricebookId;
        const kept = records.filter((r) => r['Id'] !== standardId);
        if (kept.length !== records.length) {
          records.length = 0;
          records.push(...kept);
        }
      }

      // A node of the catalog reached from above is read at its turn for what
      // it brings — the objects read after it are read under the rows it
      // reached — and read again with the rest of the catalog, for the rows
      // the records read since name. Read only here, a product naming the
      // opportunity's account as its supplier made the clone's products the
      // account's alone, none of those its lines sold, and every price went
      // to the target without its product. Until that read its scope stays
      // open: a lookup a row may not leave empty holds nothing back at it, as
      // at any catalog object still to be read.
      //
      // The root's object as well, read again by the ids named since, the
      // root's among them. Left as it was, a clone rooted at a price book read
      // no other book: a quote of the book's opportunity priced from another
      // one went to the target without its book, and the price its line used
      // was sent without one, which the platform refuses. Between two
      // sandboxes, the quotes and orders a book's clone read named two other
      // books, and it read one book.
      const scopeCache = state.scopeCache;
      if (allowDefer && scopeCache && CATALOG_OBJECTS.has(node.objectApiName)) {
        seedScopeCache(scopeCache, node.objectApiName, records, fieldInfos, {
          settle: false,
          keyPrefixes: await this.keyPrefixesNamedBy(state, fieldInfos),
        });
        state.catalogNodes.push({ node, fieldInfos });
        state.readAtItsTurn.set(node.objectApiName, { records, fieldInfos });
        return false;
      }

      // Every row read waits for a record of an object the user excluded:
      // nothing of the object is written, and what cannot be written without
      // it is skipped, as behind a parent that failed.
      const heldOfNode = state.heldForExclusions.get(node.objectApiName);
      // A page whose every row is held so says nothing of the object's other
      // pages: the line that ends the object judges them all.
      if (heldBack > 0 && records.length === 0 && heldOfNode && !cursor) {
        state.failedObjects.add(node.objectApiName);
        state.readByObject.set(node.objectApiName, heldOfNode.size);
        onProgress({
          objectName: node.objectApiName,
          status: 'error',
          progress: 100,
          message: nothingWrittenMessage(node.objectApiName, heldOfNode),
        });
        return false;
      }

      // A price book entry is usually read by id — the line items that point
      // at it put it in scope — so the standard entry of the same product is
      // never among the rows, and the platform will not take the custom price
      // without it. Ask for them by name, for exactly the products in hand.
      if (isPricebookEntry(node.objectApiName) && state.standardPricebookId) {
        await this.addStandardPricebookEntries(node, state, records, fieldInfos);
        // A sample writes its plan's prices alone: the standard ones its
        // custom prices need are in it already.
        const sample = state.sample;
        if (sample?.drawn.has(node.objectApiName)) {
          const planned = records.filter((row) =>
            this.inThePlan(sample, node.objectApiName, String(row['Id'])),
          );
          records.length = 0;
          records.push(...planned);
          // A price of a book of its own whose standard price is the plan's
          // no more — gone, the source holding another made since — would go
          // without one, which the platform refuses: held back as it is
          // written, never sent (`rowsHeldInTheWholeOrg`).
          const standardId = state.standardPricebookId;
          const pairs = new Set(
            records
              .filter((row) => row[PRICEBOOK_ENTRY_BOOK_FIELD] === standardId)
              .map((row) => standardPairOf(row, state.sellingModels)),
          );
          for (const row of records) {
            if (row[PRICEBOOK_ENTRY_BOOK_FIELD] === standardId) continue;
            if (pairs.has(standardPairOf(row, state.sellingModels))) continue;
            sample.withoutStandard.add(idKey(String(row['Id'])));
          }
        }
        // A run that reads every row first settles them as they are written,
        // once the records of their lines have gone in: see `writeNode`.
        if (!state.readsEverythingFirst) {
          await this.pricesInTheCurrencyWritten(node, state, records, fieldInfos);
        }
        // A book holds one entry per product — per product and selling model
        // when the run keeps them, and per currency in an org with several —
        // and the target enforces that on insert whatever `IsActive` says.
        // The source can still hold two.
        const deduped = await this.keptPrices(state, records);
        if (deduped.length !== records.length) {
          records.length = 0;
          records.push(...deduped);
        }
      }

      if (state.scopeCache) {
        seedScopeCache(state.scopeCache, node.objectApiName, records, fieldInfos, {
          keyPrefixes: await this.keyPrefixesNamedBy(state, fieldInfos),
        });
      }
      await this.notePastDraft(state, node.objectApiName, records);
      // Read before an object it is read under — its turn to come, waiting
      // for another's, or put off: read again under that object's rows once
      // they are read, if they are read late. See `readUnderWhatWaited`. Not
      // the root's object, read by its id alone, nor the catalog, read by
      // what the records name.
      const readBefore =
        node.objectApiName === config.rootObjectApiName || CATALOG_OBJECTS.has(node.objectApiName)
          ? []
          : parentsStillToReadOf(node.objectApiName, fieldInfos, state);
      const waiting = new Set(
        allowDefer ? [...state.waitingFor.values()].flat().map((n) => n.objectApiName) : [],
      );
      for (const parent of readBefore) {
        const again = state.readAgainUnder.get(parent) ?? [];
        state.readAgainUnder.set(parent, [
          ...again,
          { node, fieldInfos, whileWaiting: waiting.has(parent) },
        ]);
      }

      // The records whose files the run copies: the ones it read to clone,
      // never those of an object mapped by name or of the standard book —
      // nor a row the run it retries only linked to, whose files the target
      // had, or not, before it. A row that run, or an earlier part of this
      // one, wrote keeps its files: some may have been refused, or the run
      // stopped before it copied them, and those it copied are known
      // (`filesCopiedBefore`). A clone of the whole org finds its files from
      // the files, once every record is written (`copyFilesOfTheOrg`).
      if (config.files && config.stream?.everything !== true) {
        const { writtenBefore: before } = config;
        const ids = records.flatMap(({ Id: id }) =>
          typeof id === 'string' && !(before.retried(id) && before.linkedOnly(id)) ? [id] : [],
        );
        state.fileScope.set(node.objectApiName, ids);
      }
      this.withoutFileContent(state, node.objectApiName, described, records.length > 0);

      // The rows the run clones of the object, the standard book left out and
      // the standard prices in: what it sets out to write, and on a dry run
      // what it would insert. The graph's count is discovery's, of the whole
      // table, of which a record-scoped clone reads a few rows. The rows held
      // back for an object the user excluded were read to be cloned too, and
      // are counted with them as they are among the failed.
      if (cursor) cursor.carry.rows += records.length;
      // A pass reads again rows the object's turn counted.
      if (!cursor?.pass) {
        state.readByObject.set(
          node.objectApiName,
          (cursor ? cursor.carry.rows : records.length) + (heldOfNode?.size ?? 0),
        );
      }
      // Of a clone from records, the records read so far against the most it
      // may hold before it writes.
      this.holdTheRootsRows(state, node.objectApiName);

      // Held for the write pass: a simulation's too, which takes them through
      // it with a writer that writes nothing.
      state.preread.set(node.objectApiName, {
        fieldInfos,
        createableSet,
        records,
        targetSetsPending,
      });

      if (config.dryRun) {
        // What the read brings, said as a step: the write stage, simulated,
        // ends the object with what a real run would insert of it, and counts
        // it there.
        const withTheirAccount = await this.writtenWithTheirAccountOnADryRun(
          state,
          node.objectApiName,
          records,
          createableSet,
        );
        const inserted = records.length - withTheirAccount;
        onProgress({
          objectName: node.objectApiName,
          status: 'running',
          progress: 0,
          message:
            `[dry-run] ${node.objectApiName}: ${inserted} record(s) ` +
            (await wouldBeWrittenAtTheRead(
              state,
              this.deps,
              node.objectApiName,
              fieldInfos,
              createableSet,
              records,
              cursor?.carry.tableKeys,
            )) +
            (withTheirAccount > 0
              ? `, ${withTheirAccount} would be written by the platform with ${writtenWithWords(node.objectApiName)}`
              : '') +
            notesOf(state, node.objectApiName),
        });
      }
      // What these rows cannot be written without and the run has not read,
      // read before anything is written: see `readWhatTheyCannotBeWrittenWithout`.
      await this.readWhatTheyCannotBeWrittenWithout(state, node.objectApiName, fieldInfos, records);
      return true;
    } catch (err) {
      // An abort is a control-flow signal, not a node failure. Recording it as
      // one and continuing is what let a cancelled run carry on writing. Nor
      // is a whole read a clone of the whole org cut short: the run stops.
      if (
        err instanceof ForgeAbortedError ||
        err instanceof WholeReadPastBoundError ||
        isForgeRunGateError(err)
      ) {
        throw err;
      }
      // Never going to be written, it is read only to know whether the clone
      // holds a record of it: a read that failed leaves that unknown, which
      // is not a failure of its records.
      if (state.notCreatable.has(node.objectApiName)) {
        this.reportNotCreatable(node, state, true);
        return false;
      }
      state.failedObjects.add(node.objectApiName);
      state.failedReads.add(node.objectApiName);
      if (cursor) cursor.failed = true;
      // Never answered, the org may well give it to a run that takes this one up.
      if (whatTheWriteLeft(err) !== 'not-written') noteCutShort(state, node.objectApiName);
      // What failed is what the read was to bring. A run of whole tables
      // meant to read the table discovery counted, up to the cap on each
      // object. A record-scoped one meant to read the rows its scope names,
      // and a read that failed never learned how many: counted from the
      // graph, it was every row of the table — thousands of records the clone
      // never meant to read, on its results, the command's summary and the
      // audit trail. It counts no row, and the object's failure is what says
      // how the run ended (`failedReads`).
      // Read page by page, the pages before were read: what failed is the rest.
      const meantToRead = config.isScoped
        ? 0
        : Math.max(0, tableRowsToRead(node, config.maxRecordsPerObject) - (cursor?.read ?? 0));
      state.failedCount += meantToRead;
      state.errors.push({
        objectApiName: node.objectApiName,
        stage: 'query',
        failedCount: meantToRead,
        attemptedCount: meantToRead,
        samples: [
          { recordSummary: '(stage failed before insert)', messages: [extractErrorMessage(err)] },
        ],
      });
      onProgress({
        objectName: node.objectApiName,
        status: 'error',
        progress: 100,
        message: `Error on ${node.objectApiName}: ${extractErrorMessage(err)}`,
      });
      return false;
    }
  }

  /**
   * Take out of `records` the rows that cannot be written without a record of
   * an object the user excluded by name: one a lookup they may not leave empty
   * names — a line's price, a price's product, the record a feed item is
   * posted on — or, for a price sold under a selling model the run carries,
   * its product's option for that model, when the options are excluded. So
   * are the rows such a lookup of theirs names a row held back of: a line
   * whose price is. Their ids go out of `reached`, so nothing is read under
   * them, and they put nothing in scope. Returns how many of `records` it
   * took out.
   *
   * Excluded, the object is not read, and a row sent without the record the
   * platform refuses it without is a refusal a dry run never hears: it counted
   * each such line among what it would insert. Held back, the rows are said,
   * once however many times their object is read, and counted as failed.
   *
   * A lookup that can name several objects names an excluded one by the key
   * prefix of the id it holds (`excludedPrefixes`): a feed item on a quote the
   * user had left out was sent, and refused for want of it, while Review said
   * it would not be written. A row whose parent the target already has — the
   * standard price book, matched — goes on. Of an object whose rows the status of records above
   * them needs, which rows are kept and which held back is noted by the
   * records they name: see `reportDraftsExclusionsLeave`.
   *
   * @param excludedPrefixes - The excluded objects a lookup of these rows
   *   that can name several may name, by the key prefix of their ids; see
   *   `excludedByKeyPrefix`.
   */
  private holdBackWhatExclusionsCost(
    state: ExecutionState,
    node: ForgeGraphNode,
    fieldInfos: readonly FieldInfo[],
    records: Record<string, unknown>[],
    reached: Set<string> | undefined,
    excludedPrefixes: ReadonlyMap<string, string>,
  ): number {
    const excluded = state.config.excludedObjects;
    if (excluded.size === 0) return 0;
    const object = node.objectApiName;
    const required = fieldInfos.filter(
      (f) => f.isReference && isRequiredLookup(object, f.name, f.nillable),
    );
    const lookups = required.filter((f) => {
      const targets = f.referenceTo ?? [];
      return targets.length === 1 && targets[0] !== object && excluded.has(targets[0]);
    });
    const polymorphic = required.filter((f) => {
      const targets = f.referenceTo ?? [];
      return targets.length > 1 && targets.some((target) => excluded.has(target));
    });
    const needsOption =
      object === PRICEBOOK_ENTRY_OBJECT &&
      state.sellingModels &&
      excluded.has(SELLING_MODEL_OPTION_OBJECT);
    const status = statusParentOf(object);
    const namesHeldRows = required.length > 0 && state.heldForExclusions.size > 0;
    if (
      lookups.length === 0 &&
      polymorphic.length === 0 &&
      !namesHeldRows &&
      !needsOption &&
      !status
    ) {
      return 0;
    }

    const whyHeld = (row: Record<string, unknown>): HeldForExclusion | undefined => {
      for (const field of lookups) {
        const value = row[field.name];
        if (typeof value === 'string' && value !== '' && !state.remapper.get(value)) {
          return { field: field.name, excluded: (field.referenceTo ?? [])[0] };
        }
      }
      for (const field of polymorphic) {
        const value = row[field.name];
        if (typeof value !== 'string' || value === '' || state.remapper.get(value)) continue;
        const owner = excludedPrefixes.get(value.slice(0, 3));
        if (owner !== undefined && (field.referenceTo ?? []).includes(owner)) {
          return { field: field.name, excluded: owner };
        }
      }
      const through = namesHeldRows ? heldRowNamedBy(state, row, required) : undefined;
      if (through) return through;
      const model = row[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD];
      if (needsOption && typeof model === 'string' && model !== '') {
        return {
          field: PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
          excluded: SELLING_MODEL_OPTION_OBJECT,
        };
      }
      return undefined;
    };
    const held = state.heldForExclusions.get(object) ?? new Map<string, HeldForExclusion>();
    const above = status
      ? (state.statusChildrenRead.get(status.parent) ?? {
          kept: new Set<string>(),
          held: new Map<string, HeldForExclusion>(),
        })
      : undefined;
    const kept: Record<string, unknown>[] = [];
    for (const row of records) {
      const why = whyHeld(row);
      const parent = status ? row[status.lookup] : undefined;
      if (!why) {
        kept.push(row);
        if (above && typeof parent === 'string') above.kept.add(parent);
        continue;
      }
      if (above && typeof parent === 'string' && !above.held.has(parent)) {
        above.held.set(parent, why);
      }
      const id = row['Id'];
      if (typeof id !== 'string') continue;
      reached?.delete(id);
      if (held.has(id)) continue;
      held.set(id, why);
      state.shortOfRows.heldBack(object, row);
      state.failedCount++;
    }
    if (above && status) state.statusChildrenRead.set(status.parent, above);
    if (held.size > 0) state.heldForExclusions.set(object, held);
    const heldBack = records.length - kept.length;
    if (heldBack > 0) {
      records.length = 0;
      records.push(...kept);
    }
    return heldBack;
  }

  /**
   * Hold back, before each node of the catalog is read and once every node
   * has been read, the rows read before a row they cannot be written without
   * was held back for an object the user excluded: a lookup they may not
   * leave empty names it. Round after round, until no row read names one held
   * back.
   *
   * The catalog is read last, and the lines that price from it before it.
   * With the selling model options excluded, a line whose price was held back
   * had been read and kept: a dry run counted it among what it would insert,
   * and a real run sent it for the platform to refuse — or, every price held
   * back, skipped it unsaid behind them. Held back here, the rows are said as
   * the rows an exclusion holds back at their read are, and a dry run takes
   * them off what it would insert. A record whose status needs rows of them
   * under it and is left none is noted, for `reportDraftsExclusionsLeave`.
   */
  private holdBackWhatHeldRowsCost(state: ExecutionState): void {
    const { config } = state;
    if (state.heldForExclusions.size === 0) return;
    for (let found = true; found && !this.isAborted;) {
      found = false;
      for (const [objectApiName, read] of [...state.preread]) {
        const required = read.fieldInfos.filter(
          (f) => f.isReference && isRequiredLookup(objectApiName, f.name, f.nillable),
        );
        if (required.length === 0) continue;
        const kept: Record<string, unknown>[] = [];
        const heldNow: Array<{ id: string; row: Record<string, unknown>; why: HeldForExclusion }> =
          [];
        for (const row of read.records) {
          const id = row['Id'];
          const why =
            typeof id === 'string' && !wasWrittenBefore(config, row)
              ? heldRowNamedBy(state, row, required)
              : undefined;
          if (typeof id === 'string' && why) heldNow.push({ id, row, why });
          else kept.push(row);
        }
        if (heldNow.length === 0) continue;
        found = true;
        this.holdBackRowsRead(state, objectApiName, read, kept, heldNow);
      }
    }
  }

  /**
   * Hold back, once every node has been read, the rows of the catalog that
   * only rows held back for an object the user excluded name
   * (`namedOnlyByRowsHeldBack`): read for those rows, they are needed by
   * nothing the run writes. Returns whether it held any back — what hangs
   * from them is then to be held back in turn (`holdBackWhatHeldRowsCost`).
   *
   * Read before those rows were held back — a line whose price was held back
   * with the catalog's book, after the products were read — a product that
   * only such lines sold went to the target for nothing. Most are never read
   * (`leaveOutWhatOnlyRowsHeldBackName`); these are the others.
   */
  private holdBackWhatOnlyRowsHeldBackName(state: ExecutionState): boolean {
    if (!state.scopeCache || state.namedByRowsHeldBack.size === 0) return false;
    const needed = idsTheClonesRowsName(state);
    let found = false;
    for (const [objectApiName, read] of [...state.preread]) {
      if (!CATALOG_OBJECTS.has(objectApiName)) continue;
      const kept: Record<string, unknown>[] = [];
      const heldNow: Array<{ id: string; row: Record<string, unknown>; why: HeldForExclusion }> =
        [];
      for (const row of read.records) {
        const id = row['Id'];
        const why =
          typeof id === 'string'
            ? namedOnlyByRowsHeldBack(state, objectApiName, id, needed)
            : undefined;
        if (typeof id === 'string' && why) heldNow.push({ id, row, why });
        else kept.push(row);
      }
      if (heldNow.length === 0) continue;
      found = true;
      this.holdBackRowsRead(state, objectApiName, read, kept, heldNow);
    }
    return found;
  }

  /**
   * Take out of the rows of the catalog node about to be read the ids that
   * only rows held back for an object the user excluded name
   * (`namedOnlyByRowsHeldBack`): not read, nothing under them or named by
   * them is either, and they are said with the rows held back.
   *
   * With the selling model options excluded, every price sold under a model
   * is held back with the catalog, and the lines that use them after it, but
   * the products those lines named were in scope: run between two sandboxes,
   * a clone of an opportunity read its thirty-three products, the selling
   * model and the classification behind them, and a real run would have
   * written thirty-one of those products, the model and the classification
   * for no record it wrote. A row a record read afterwards names is read
   * then, and no longer held back (`readMore`).
   */
  private leaveOutWhatOnlyRowsHeldBackName(state: ExecutionState, objectApiName: string): void {
    const cache = state.scopeCache;
    const named = cache?.get(objectApiName);
    if (!cache || !named || named.size === 0 || state.namedByRowsHeldBack.size === 0) return;
    const needed = idsTheClonesRowsName(state);
    const held = state.heldForExclusions.get(objectApiName) ?? new Map<string, HeldForExclusion>();
    const leftOut: string[] = [];
    for (const id of named) {
      const why = namedOnlyByRowsHeldBack(state, objectApiName, id, needed);
      if (!why) continue;
      leftOut.push(id);
      if (held.has(id)) continue;
      held.set(id, why);
      state.failedCount++;
    }
    if (leftOut.length === 0) return;
    state.heldForExclusions.set(objectApiName, held);
    cache.forget(objectApiName, leftOut);
  }

  /**
   * Hold back `heldNow` of the rows read of an object, keeping `kept` for the
   * write pass: counted as failed and said as the rows an exclusion holds back
   * at their read are, their files left out, and what they named noted —
   * a row of the catalog only they name is not written either.
   */
  private holdBackRowsRead(
    state: ExecutionState,
    objectApiName: string,
    read: PrereadNode,
    kept: Record<string, unknown>[],
    heldNow: ReadonlyArray<{ id: string; row: Record<string, unknown>; why: HeldForExclusion }>,
  ): void {
    const { config, onProgress } = state;
    const held = state.heldForExclusions.get(objectApiName) ?? new Map<string, HeldForExclusion>();
    for (const { id, why } of heldNow) held.set(id, why);
    state.heldForExclusions.set(objectApiName, held);
    state.failedCount += heldNow.length;
    const lookups = read.fieldInfos.filter((f) => f.isReference);
    for (const { row, why } of heldNow) {
      state.shortOfRows.heldBack(objectApiName, row);
      for (const field of lookups) {
        const value = row[field.name];
        if (typeof value !== 'string' || value === '' || state.namedByRowsHeldBack.has(value)) {
          continue;
        }
        state.namedByRowsHeldBack.set(value, {
          field: field.name,
          excluded: why.excluded,
          namedBy: objectApiName,
        });
      }
    }
    // Their files go with them: the run copies those of the records it writes.
    const ids = new Set(heldNow.map(({ id }) => id));
    const files = state.fileScope.get(objectApiName) ?? [];
    if (files.length > 0) {
      state.fileScope.set(
        objectApiName,
        files.filter((id) => !ids.has(id)),
      );
    }
    this.noteStatusRowsHeld(state, objectApiName, kept, heldNow);
    if (config.dryRun) {
      onProgress({
        objectName: objectApiName,
        status: 'running',
        progress: 0,
        message:
          `[dry-run] ${objectApiName}: ${heldNow.length} fewer would be inserted` +
          failedHeldBack(heldForExclusionsWhy(heldNow.map(({ why }) => why))),
      });
    }
    if (kept.length > 0) {
      state.preread.set(objectApiName, { ...read, records: kept });
      return;
    }
    // Nothing of the object left to write, as when every row it read
    // was held back at its read. The line ends the object: it says the rows
    // held back as they were read too, which a real run said on no line of
    // its own, and counts them with these, as the run's totals and its audit
    // entry do.
    state.preread.delete(objectApiName);
    state.failedObjects.add(objectApiName);
    onProgress({
      objectName: objectApiName,
      status: 'error',
      progress: 100,
      message: nothingWrittenMessage(objectApiName, held),
    });
  }

  /**
   * Note, of the rows of an object whose rows the status of the records above
   * them needs, those just held back: a record above none of the rows still
   * kept is left one held back row's reason. See `reportDraftsExclusionsLeave`.
   */
  private noteStatusRowsHeld(
    state: ExecutionState,
    objectApiName: string,
    kept: readonly Record<string, unknown>[],
    heldNow: ReadonlyArray<{ row: Record<string, unknown>; why: HeldForExclusion }>,
  ): void {
    const status = statusParentOf(objectApiName);
    if (!status) return;
    const above = state.statusChildrenRead.get(status.parent);
    const held = new Map(above?.held ?? []);
    for (const { row, why } of heldNow) {
      const parent = row[status.lookup];
      if (typeof parent === 'string' && !held.has(parent)) held.set(parent, why);
    }
    const stillKept = new Set<string>();
    for (const row of kept) {
      const parent = row[status.lookup];
      if (typeof parent === 'string') stillKept.add(parent);
    }
    state.statusChildrenRead.set(status.parent, { kept: stillKept, held });
  }

  /**
   * Keep, of the rows read of a node the run added for the status of its
   * parent's records, those under a record past Draft: the rows its status
   * cannot be given back without, and the only ones the node was added for.
   * The others are no part of the clone — not read into any scope, not
   * counted — as when discovery stopped before the object. Rows of any other
   * node are left as they are.
   *
   * @param reached - The ids of the rows read from above, taken out with them.
   */
  private keepWhatStatusesNeed(
    state: ExecutionState,
    node: ForgeGraphNode,
    records: Record<string, unknown>[],
    reached: Set<string> | undefined,
  ): void {
    const child = state.statusChildren.get(node.objectApiName);
    if (!child) return;
    const pastDraft = state.pastDraft.get(child.parent);
    const kept: Record<string, unknown>[] = [];
    for (const row of records) {
      const parent = row[child.lookup];
      if (typeof parent === 'string' && pastDraft?.has(parent) === true) kept.push(row);
      else if (typeof row['Id'] === 'string') {
        reached?.delete(row['Id']);
        const { objectApiName } = node;
        // A pass reads again rows the object's turn counted.
        if (!state.cursors.get(objectApiName)?.pass) {
          state.noStatusNeeds.add(objectApiName, row['Id'], !state.scopeCache);
        }
      }
    }
    if (kept.length === records.length) return;
    records.length = 0;
    records.push(...kept);
  }

  /**
   * Take out of `records` the rows the platform writes itself
   * (`writtenByThePlatform`), and those that hang from a row left out through
   * a lookup they may not leave empty, keeping the source id of each by kind:
   * what the object's last word and the summary say was left out. Kept by
   * id, the rows of a node read twice are counted once.
   */
  private leaveToThePlatform(
    state: ExecutionState,
    objectApiName: string,
    records: Record<string, unknown>[],
    fieldInfos: readonly FieldInfo[],
  ): void {
    const kept = state.leftToThePlatform.keep(
      objectApiName,
      records,
      requiredLookupsOf(objectApiName, fieldInfos),
    );
    // One row at a time: an event kept may be another object, its series off it.
    for (const [i, row] of kept.entries()) records[i] = row;
    records.length = kept.length;
  }

  /**
   * The rows of `rows` still to be written once those that hang from a row
   * left to the platform since they were read are left out with it. The rows
   * the run clones of the object are fewer by as many.
   */
  private leaveWhatHangsFromThePlatform(
    state: ExecutionState,
    node: ForgeGraphNode,
    fieldInfos: readonly FieldInfo[],
    rows: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const kept = state.emailTasks.listed(node.objectApiName, rows, state.leftToThePlatform);
    this.leaveToThePlatform(state, node.objectApiName, kept, fieldInfos);
    const read = state.readByObject.get(node.objectApiName);
    if (kept.length < rows.length && read !== undefined) {
      state.readByObject.set(node.objectApiName, read - rows.length + kept.length);
    }
    return kept;
  }

  /**
   * The rows of the email node to write now: an email on a case that names a
   * task the run is still to write waits for it (`waitsForItsTask`), held in
   * the state until the task node has had its turn.
   *
   * A run that reads every node first knows the tasks it writes, and holds
   * back only an email naming one of them. Another reads the tasks after the
   * emails, and holds back every email on a case that names a task, while the
   * task node's turn is still to come. Which of the two a run is, is what it
   * does (`readsEverythingFirst`), not what its options would have it do: a
   * clone of the whole org asks every row before it writes one, and reads
   * page by page all the same, with no task in hand.
   *
   * A run whose emails go in two passes (`emailsInTwoPasses`) holds none of
   * them: it counts them, and reads them again once the tasks are written
   * (`streamEmailsAfterTheirTask`).
   *
   * @param tied - The emails tied to somebody, whose task Salesforce writes
   *   again: they wait for none (`EmailTasks`).
   */
  private holdEmailsForTheirTask(
    state: ExecutionState,
    rows: Record<string, unknown>[],
    tied: ReadonlySet<string>,
  ): Record<string, unknown>[] {
    if (state.taskTurnOver) return rows;
    if (!state.graph.nodes.some((n) => n.included && n.objectApiName === TASK)) return rows;
    const tasks = state.readsEverythingFirst
      ? new Set((state.preread.get(TASK)?.records ?? []).map((task) => String(task['Id'])))
      : undefined;
    const now: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (
        waitsForItsTask(row) &&
        !tied.has(String(row['Id'])) &&
        (tasks === undefined || tasks.has(String(row['ActivityId'])))
      ) {
        if (state.emailsInTwoPasses) state.emailsLeftForTheirTask++;
        else state.emailsAfterTheirTask.push(row);
      } else {
        now.push(row);
      }
    }
    return now;
  }

  /**
   * The task node has had its turn, whatever it wrote: the emails that waited
   * for the task each names go in, with the id that task has in the target in
   * place of the source's. Nothing is written once the run is aborted.
   */
  private async writeEmailsAfterTheirTask(state: ExecutionState): Promise<void> {
    if (state.emailsInTwoPasses) {
      await this.streamEmailsAfterTheirTask(state);
      return;
    }
    state.taskTurnOver = true;
    const emails = state.emailsAfterTheirTask.splice(0, state.emailsAfterTheirTask.length);
    const node = state.graph.nodes.find((n) => n.objectApiName === EMAIL_MESSAGE);
    if (node && emails.length > 0 && !this.isAborted) {
      // The line of their write ends the node, whose own turn wrote nothing
      // when they all waited: see `endOfTheEmails`.
      state.emailsAllWaiting = undefined;
      await this.writeNode(node, state, emails);
      this.target.stopIfGone();
    }
    // Emails that waited and were not written — the run stopped first —
    // leave the line said before them to end the node, with the emails
    // never sent.
    this.endBeforeTheEmailsThatWaited(state, emails.length, this.isAborted);
  }

  /**
   * The second pass of the emails of a run that writes them in two passes,
   * once the task node has had its turn, whatever it wrote: the emails on a
   * case that name a task (`waitsForItsTask`), which the email node's turn
   * left out, read again page by page — `ActivityId != null` in the order of
   * their ids, the others of each page dropped — and written with the id
   * their task has in the target. Held in memory until the task's turn, as a
   * run read whole holds them, a million of them would be.
   *
   * It has a checkpoint of its own (`EmailMessage/afterTask`): a run taken up
   * part way through it reads on from there, and one taken up before it —
   * the email node read to its end, the tasks not — reads it whole, though
   * this part left out none of its emails. Its line ends the email node, on
   * the line of the first pass when that one said some waited (see
   * `endOfTheEmails`). Once only: the run's end asks again, for a task node
   * that never had its turn. Nothing when the email node did not have its
   * turn page by page, or failed, or read every email in this run and left
   * none for its task; nothing is written once the run is aborted.
   */
  private async streamEmailsAfterTheirTask(state: ExecutionState): Promise<void> {
    if (state.taskTurnOver) return;
    state.taskTurnOver = true;
    const expected = state.emailsLeftForTheirTask;
    // Counted as waiting no more: the pass says what becomes of them.
    state.emailsLeftForTheirTask = 0;
    const node = state.graph.nodes.find((n) => n.included && n.objectApiName === EMAIL_MESSAGE);
    // The first pass read every email in this run and left none for its task:
    // nothing to read again. Taken up from an earlier run, it may have left
    // some before its checkpoint, which this run never counted.
    const resumeAfter = state.config.stream?.resumeAfter;
    const resumed =
      resumeAfter?.has(EMAIL_MESSAGE) === true ||
      resumeAfter?.has(checkpointKey(EMAIL_MESSAGE, EMAILS_AFTER_THEIR_TASK)) === true;
    const ready =
      node !== undefined &&
      state.emailsFirstPassRan &&
      (expected > 0 || resumed) &&
      !state.failedObjects.has(EMAIL_MESSAGE) &&
      state.graph.nodes.some((n) => n.included && n.objectApiName === TASK);
    if (!ready || this.isAborted) {
      // Not read again: the line said before them ends the node, with them.
      this.endBeforeTheEmailsThatWaited(state, expected, this.isAborted);
      return;
    }
    const first = state.emailsWrittenFirst !== undefined;
    const ended = state.config.dryRun ? 'Simulated' : 'Completed';
    try {
      await this.streamNode(node, state, {
        name: EMAILS_AFTER_THEIR_TASK,
        where: 'ActivityId != null',
        keep: (row) => waitsForItsTask(row) && state.remapper.get(String(row['Id'])) === undefined,
        // Tied to somebody, they went in with the others: see `EmailTasks`.
        without: (rows) => state.emailTasks.tiedAmong(state, rows, 'untied'),
        expected,
        stopped: `Stopped ${EMAIL_MESSAGE} after their task`,
        end: {
          say: this.endOfTheEmails(state, true),
          label: first ? 'after their task' : `${ended} ${EMAIL_MESSAGE} after their task`,
        },
      });
    } catch (err) {
      // The pass's own line says how it stopped: the first pass's is not said
      // again by the run's end.
      state.emailsWrittenFirst = undefined;
      throw err;
    }
    // The pass wrote no page — a run taken up after it, or one whose emails
    // all went in the first pass — and the first pass's line still waits.
    const said = state.emailsWrittenFirst;
    if (said) {
      state.emailsWrittenFirst = undefined;
      state.onProgress(said);
    }
  }

  /**
   * End the email node on the line it said before the emails that waited for
   * their task, which the run stopped before writing: its first write's, or
   * the one that said every email of it waited. See
   * `endedBeforeTheEmailsThatWaited`.
   *
   * Every email of it waiting, the node's turn wrote nothing and ended on a
   * step, `running`: stopped before the task node's turn, or as the tasks
   * were written, the run left it running, and no line said the emails it
   * never sent. Its turn wrote nothing and failed nothing, and a failure of
   * the run leaves it `done`, as it leaves a first write that went in.
   *
   * The emails never sent are counted as the line says them, whichever
   * stopped the run. With no line said before them — a write of the object
   * the cancel cut short said them on a line of its own, and counted them
   * there — they are not counted twice.
   *
   * @param notSent - The emails that waited for their task.
   * @param cancelled - Whether a cancel stopped the run.
   */
  private endBeforeTheEmailsThatWaited(
    state: ExecutionState,
    notSent: number,
    cancelled: boolean,
  ): void {
    const said = state.emailsWrittenFirst ?? state.emailsAllWaiting;
    state.emailsWrittenFirst = undefined;
    state.emailsAllWaiting = undefined;
    if (!said) return;
    countNotSent(state, EMAIL_MESSAGE, notSent);
    state.onProgress(
      endedBeforeTheEmailsThatWaited(said, notSent, cancelled, notesOf(state, EMAIL_MESSAGE)),
    );
  }

  /**
   * What the email node says as its writes end, in one line for the object.
   *
   * Some of its emails wait for their task (`holdEmailsForTheirTask`) and go
   * in once the task node has had its turn: the end of the node's first
   * write is then a step on the way, said as one, and kept for the end of
   * the write of those, whose line says both. Said as each write ended, an
   * email on a case beside another ended the object in two lines, the second
   * with the emails that had waited alone. A cancel that stops the write of
   * those ends the object as well: its line goes with the first write's, and
   * the object ends stopped unless one of its writes failed.
   *
   * @param late - Whether the write is that of the emails that waited.
   */
  private endOfTheEmails(
    state: ExecutionState,
    late: boolean,
  ): (event: ForgeProgressEvent) => void {
    return (event) => {
      if (event.status !== 'done' && event.status !== 'error' && event.status !== 'stopped') {
        state.onProgress(event);
        return;
      }
      if (!late) {
        if (state.emailsAfterTheirTask.length === 0 && state.emailsLeftForTheirTask === 0) {
          state.onProgress(event);
          return;
        }
        state.emailsWrittenFirst = event;
        state.onProgress({ ...event, status: 'running' });
        return;
      }
      const first = state.emailsWrittenFirst;
      state.emailsWrittenFirst = undefined;
      state.onProgress(
        first
          ? {
              ...event,
              status: first.status === 'error' ? 'error' : event.status,
              message: `${first.message}; ${event.message}`,
            }
          : event,
      );
    };
  }

  /**
   * The rows of an opportunity's team still to be written once those the
   * target holds are linked to — the owner's member and split, which the
   * platform writes with the opportunity — with the lookups the others go in
   * with and the rows held back: see `opportunityTeamOf`. The rows of any
   * other object come back as they are.
   *
   * A row linked to is the target's record, never sent: sent, the owner's
   * member went in as the platform's own, its role changed, and the owner's
   * split was refused as a second one. Its opportunity one the run created,
   * the platform deletes it with that opportunity (the owner's split and the
   * member it is of are not deleted on their own: "Can't delete the
   * opportunity owner's split"), and it was in the target before the run no
   * more than the opportunity was: none of the records the target held. The
   * values its row gives the fields the run writes, which the target's record
   * holds others of, are counted (`values`), the record keeping its own: the
   * row the run read goes through none of what prepares a row to be written,
   * the anonymization among it, so none of it is written over the record.
   *
   * A row of another user that a decision gives the user goes in, or is
   * linked, as one of that user: see `opportunityTeamOf`.
   *
   * @param keyPrefix - The object's key prefix in the target, for the ids a
   *   simulation gives the records the platform would write.
   * @param written - The fields besides its lookups the run writes a row of
   *   the object with.
   */
  private async teamOfTheOpportunities(
    state: ExecutionState,
    objectApiName: string,
    rows: Record<string, unknown>[],
    keyPrefix: string | null | undefined,
    written: readonly string[],
  ): Promise<{
    rows: Record<string, unknown>[];
    lookups: OpportunityTeamRows['lookups'];
    held: OpportunityTeamRows['held'];
    linked: number;
    owners: number;
    values: TeamValuesLeft;
  }> {
    const values: TeamValuesLeft = { notKept: new Map(), unread: new Map() };
    if (!isOpportunityTeamObject(objectApiName) || rows.length === 0) {
      return { rows, lookups: new Map(), held: new Map(), linked: 0, owners: 0, values };
    }
    const { config, remapper, simulated } = state;
    const userField = TEAM_USER_FIELD[objectApiName];
    const defaultUser = config.decisions.defaultOf(objectApiName, userField);
    // A simulation asks for the user the run writes as, the owner of each
    // opportunity no owner mapping gives another, as a rehearsal does: with an
    // id of its own in its place, a row a decision gave that user was said
    // inserted, where the run linked it to the platform's member. One of its
    // own stands for the user the target does not name.
    let writesAs = simulated ? await this.writesAs(state) : undefined;
    const team = await opportunityTeamOf(objectApiName, rows, {
      source: (soql) => this.deps.queryRecords(state.sourceOrgId, soql),
      target: (soql) => this.deps.queryRecords(state.targetOrgId, soql),
      targetIdOf: (sourceId) => remapper.get(sourceId),
      mappedUser: (sourceUserId) => this.mappedUser(state, sourceUserId),
      ...(defaultUser !== undefined ? { defaultUser } : {}),
      written,
      ...(simulated
        ? {
            simulated: {
              ownerOf: (sourceOwnerId: string) =>
                this.mappedOwner(state, OPPORTUNITY_OBJECT, sourceOwnerId) ??
                (writesAs ??= simulated.idFor(USER_PREFIX)),
              idFor: () => simulated.idFor(keyPrefix),
            },
          }
        : {}),
    });
    // Counted as the decision's, as any default the write gives a row is.
    if (team.defaulted.size > 0 && defaultUser !== undefined) {
      state.decisionsApplied.add(
        { kind: 'set_default', objectApiName, field: userField, to: defaultUser },
        team.defaulted.size,
      );
    }
    for (const [, { field, parentObject }] of team.held) {
      if (parentObject !== 'User') continue;
      // Which a simulation offers, as for any field the target requires and
      // the run leaves empty.
      state.gaps?.add({
        kind: 'required_field_missing',
        severity: 'blocking',
        objectApiName,
        field,
        rows: 1,
        detail: { type: 'reference' },
        decisions: [...(SIMULATION_DECISIONS.required_field_missing ?? [])],
      });
    }
    let owners = 0;
    let withTheirOpportunity = 0;
    for (const [row, { id, owners: ofTheOwner, notKept, unread = [] }] of team.linked) {
      const source = String(row['Id']);
      remapper.addExisting(source, id, objectApiName);
      if (remapper.isCreated(String(row['OpportunityId']))) {
        keepWithTheirRecord(state, source);
        withTheirOpportunity++;
      }
      if (ofTheOwner) owners++;
      for (const field of notKept) values.notKept.set(field, (values.notKept.get(field) ?? 0) + 1);
      for (const field of unread) values.unread.set(field, (values.unread.get(field) ?? 0) + 1);
    }
    const linked = team.linked.size;
    if (linked > 0) state.linkedCount += linked;
    countWrittenByThePlatform(state, objectApiName, withTheirOpportunity);
    if (linked > withTheirOpportunity) {
      state.existingRecords.push({
        objectApiName,
        linked: linked - withTheirOpportunity,
        unidentified: 0,
      });
    }
    return {
      rows: linked > 0 ? rows.filter((row) => !team.linked.has(row)) : rows,
      lookups: team.lookups,
      held: team.held,
      linked,
      owners,
      values,
    };
  }

  /**
   * Take, of the quote lines about to be written, each the platform copied
   * from the run's product it is paired with, under the quote the product's
   * opportunity syncs with: mapped as a line the run created — what points at
   * it points at the copy, and a removal of the run's records takes it back —
   * given the fields of the source's line the copy did not take, and out of
   * the rows the write sends. See `stages/SyncedQuoteLines.ts`.
   *
   * Asked of a run that reads every object before it writes one: its second
   * pass sets the opportunity's synced quote as soon as the quote is in, and
   * the quote goes before the products (`syncedQuoteWriteEdges`). A run of
   * whole tables sets it at its end, once every line is in: no copy is there
   * to find as its lines go. Asked of the lines whose quote and product the
   * run created, in this part, in an earlier one it takes up, or in the run it
   * retries. A simulation, which wrote nothing, takes the lines a real run
   * finds a copy of — those whose product's opportunity the second pass owes
   * their quote as its synced quote — and reads nothing.
   *
   * Not looked up, the lines go in as read, and the report says why a quote
   * may then hold a line twice. An update the target refuses leaves a copy as
   * the platform wrote it, taken all the same: it is the line, short of the
   * fields the report names.
   *
   * @param cleaned - The node's rows as cleaned; those taken are removed.
   * @param payloads - Their payloads, index-aligned; those taken are removed.
   * @param writtenBefore - The node's rows the run this one takes up or
   *   retries wrote: their records are lines that run wrote, no copy.
   * @returns How many lines were taken, and how many of them an update gave fields.
   */
  private async takeTheSyncCopies(
    state: ExecutionState,
    cleaned: CleanedRecord[],
    payloads: Record<string, unknown>[],
    writtenBefore: readonly Record<string, unknown>[],
    target: {
      fields?: readonly FieldInfo[];
      updatable?: ReadonlySet<string>;
      keyPrefix?: string | null;
    },
  ): Promise<{ taken: number; given: number }> {
    const none = { taken: 0, given: 0 };
    if (!state.readsEverythingFirst) return none;
    const { remapper, simulated, config } = state;
    // Under a quote and paired with a product the run wrote, a line is one
    // the run made the platform write. Where either is a record the target
    // already held, linked to, the line may be the target's own, which no
    // removal of the run may take.
    const theRuns = (sourceId: string): boolean =>
      remapper.wasCreated(sourceId) || config.writtenBefore.has(sourceId);
    const lines: QuoteLineToPair[] = [];
    cleaned.forEach(({ source }, index) => {
      const quote = source[QUOTE_FIELD];
      const product = source[PAIRED_PRODUCT_FIELD];
      if (typeof quote !== 'string' || typeof product !== 'string') return;
      if (!theRuns(quote) || !theRuns(product)) return;
      const quoteId = remapper.get(quote);
      const productId = remapper.get(product);
      if (quoteId && productId) lines.push({ index, quote: quoteId, product: productId });
    });
    if (lines.length === 0) return none;

    const updatable = (field: string): boolean =>
      target.updatable
        ? target.updatable.has(field)
        : target.fields?.find((f) => f.name === field)?.updateable !== false;
    let copies: Map<number, Readonly<Record<string, unknown>>>;
    if (simulated) {
      copies = this.copiesASimulationFinds(state, cleaned, lines, target.keyPrefix);
    } else {
      const queryable = (field: string): boolean =>
        target.fields === undefined ||
        target.fields.some((f) => f.name === field && f.queryable !== false);
      const fields = [
        ...new Set(lines.flatMap(({ index }) => Object.keys(payloads[index] ?? {}))),
      ].filter((field) => updatable(field) && queryable(field));
      let read: Array<Record<string, unknown>>;
      try {
        read = await quoteLinesUnder(
          (soql) => this.deps.queryRecords(state.targetOrgId, soql),
          lines,
          fields,
        );
      } catch (err) {
        state.errors.push({
          objectApiName: QUOTE_LINE_OBJECT,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(quote lines the platform copied from their opportunity products)',
              messages: [
                'Not looked up, so written as read: a quote that syncs with its opportunity ' +
                  `may hold a line twice. ${extractErrorMessage(err)}`,
              ],
            },
          ],
        });
        return none;
      }
      // The lines the run this one takes up or retries wrote are its own, and
      // no copy: taken, a removal of this run would delete another's record.
      const taken = new Set<string>();
      for (const row of writtenBefore) {
        const written = remapper.get(String(row['Id']));
        if (written) taken.add(written.slice(0, 15));
      }
      copies = copiesOfTheLines(lines, read, taken);
    }
    if (copies.size === 0) return none;

    // Given their fields before they are mapped: a run stopped in between
    // finds the copies again when it is taken up, and gives what is left.
    const given = simulated
      ? 0
      : await this.giveTheCopiesTheirFields(state, cleaned, payloads, copies, updatable);
    for (const [index, copy] of copies) {
      const built = cleaned[index];
      const sourceId = typeof built.source['Id'] === 'string' ? built.source['Id'] : undefined;
      const copyId = String(copy['Id']);
      if (sourceId !== undefined) remapper.add(sourceId, copyId, QUOTE_LINE_OBJECT);
      // The lookups it went without are owed on the copy, as on a line inserted.
      if (built.nullifiedFks.length > 0) {
        this.oweToTheSecondPass(
          state,
          built.nullifiedFks.map((nf): PendingFkUpdate => ({
            objectApiName: QUOTE_LINE_OBJECT,
            newId: copyId,
            sourceId,
            fieldName: nf.field,
            sourceRefId: nf.sourceRefId,
            ...(nf.insertOnly ? { insertOnly: true as const } : {}),
          })),
        );
      }
    }
    remapper.persist();
    for (const index of [...copies.keys()].sort((a, b) => b - a)) {
      cleaned.splice(index, 1);
      payloads.splice(index, 1);
    }
    return { taken: copies.size, given };
  }

  /**
   * The copies a real run finds of the lines a simulation would write: one
   * per product under the quote the product's opportunity syncs with, where
   * the second pass owes that opportunity this quote as its synced quote. A
   * simulation patches nothing, so what it owes is all there is to read: the
   * quote is written, the opportunity's `SyncedQuoteId` waits for it, and a
   * real run sets it before the products go in. Each copy gets an id of the
   * simulation's, as a line it writes does.
   */
  private copiesASimulationFinds(
    state: ExecutionState,
    cleaned: readonly CleanedRecord[],
    lines: readonly QuoteLineToPair[],
    keyPrefix: string | null | undefined,
  ): Map<number, Readonly<Record<string, unknown>>> {
    const copies = new Map<number, Readonly<Record<string, unknown>>>();
    const { simulated } = state;
    if (!simulated) return copies;
    const keyOf = (id: unknown): string | undefined =>
      typeof id === 'string' && id !== '' ? id.slice(0, 15) : undefined;
    /** The quote each opportunity is owed as its synced quote, by source id. */
    const syncsWith = new Map<string, string>();
    for (const update of state.pendingFkUpdates) {
      const opportunity = keyOf(update.sourceId);
      const quote = keyOf(update.sourceRefId);
      if (
        update.objectApiName === OPPORTUNITY_OBJECT &&
        update.fieldName === SYNCED_QUOTE_FIELD &&
        opportunity &&
        quote
      ) {
        syncsWith.set(opportunity, quote);
      }
    }
    if (syncsWith.size === 0) return copies;
    /** The opportunity of each product read, by source id. */
    const opportunityOf = new Map<string, string>();
    for (const row of state.preread.get(OPPORTUNITY_LINE_OBJECT)?.records ?? []) {
      const product = keyOf(row['Id']);
      const opportunity = keyOf(row['OpportunityId']);
      if (product && opportunity) opportunityOf.set(product, opportunity);
    }
    /** One copy a product, under the one quote it syncs with. */
    const copied = new Set<string>();
    for (const { index } of lines) {
      const { source } = cleaned[index];
      const product = keyOf(source[PAIRED_PRODUCT_FIELD]);
      const quote = keyOf(source[QUOTE_FIELD]);
      const opportunity = product ? opportunityOf.get(product) : undefined;
      if (!product || !quote || !opportunity || syncsWith.get(opportunity) !== quote) continue;
      if (copied.has(product)) continue;
      copied.add(product);
      copies.set(index, { Id: simulated.idFor(keyPrefix) });
    }
    return copies;
  }

  /**
   * Give each copy taken the fields of its source's line it holds otherwise
   * (`fieldsTheCopyLacks`), in calls of up to two hundred, and say what the
   * target refused: a copy it refused stays as the platform wrote it. One
   * the run sends no update to, or that a cancel kept the update from,
   * stays so too. Returns how many copies were given their fields.
   *
   * @param copied - The object of the copies and the words of a refusal:
   *   quote lines by default; the contact roles the platform writes with an
   *   opportunity (`linkTheRolesThePlatformWrote`).
   */
  private async giveTheCopiesTheirFields(
    state: ExecutionState,
    cleaned: readonly CleanedRecord[],
    payloads: readonly Record<string, unknown>[],
    copies: ReadonlyMap<number, Readonly<Record<string, unknown>>>,
    updatable: (field: string) => boolean,
    copied: { objectApiName: string; recordSummary: string; leftAs: string } = {
      objectApiName: QUOTE_LINE_OBJECT,
      recordSummary: '(quote lines the platform copied from their opportunity products)',
      leftAs:
        "Taken, and left as the platform copied them, without the fields of the source's lines",
    },
  ): Promise<number> {
    const updates: Record<string, unknown>[] = [];
    /** The row each update gives the fields of, whose emails and phones it counts once taken. */
    const rowOf = new Map<Record<string, unknown>, Record<string, unknown>>();
    for (const [index, copy] of copies) {
      const owed = new Set(cleaned[index].nullifiedFks.map((nf) => nf.field));
      const lacks = fieldsTheCopyLacks(payloads[index] ?? {}, copy, updatable, owed);
      if (Object.keys(lacks).length === 0) continue;
      const update = { Id: copy['Id'], ...lacks };
      updates.push(update);
      rowOf.set(update, cleaned[index].cleaned);
    }
    if (updates.length === 0) return 0;
    const copyOf = new Map([...copies.values()].map((copy) => [copy['Id'], copy]));
    const update = this.deps.updateRecords;
    const refused: string[] = [];
    let given = 0;
    for (let at = 0; at < updates.length; at += UPDATES_PER_CALL) {
      const call = updates.slice(at, at + UPDATES_PER_CALL);
      if (!update || this.isAborted) {
        refused.push(
          `${call.length} not sent: ${update ? 'the run was cancelled first' : 'the run sends no update'}`,
        );
        continue;
      }
      try {
        const answers = await this.ownRecords(state).update(
          copied.objectApiName,
          call,
          (rows, held) => update(state.targetOrgId, copied.objectApiName, rows, held),
          { asLeft: asThePlatformMade((id) => copyOf.get(id)) },
        );
        call.forEach((row, i) => {
          const answer = answers[i];
          const sent = takenOf(row, answer);
          if (sent) {
            given++;
            state.contactPoints?.wrote(copied.objectApiName, rowOf.get(row) ?? row, { sent });
          } else if (!answer?.success) {
            refused.push(`${String(row['Id'])}: ${answer?.errors.join('; ') ?? 'no answer'}`);
          }
        });
      } catch (err) {
        refused.push(`${call.length} not updated: ${extractErrorMessage(err)}`);
      }
    }
    if (refused.length > 0) {
      state.errors.push({
        objectApiName: copied.objectApiName,
        stage: 'insert',
        failedCount: 0,
        attemptedCount: updates.length,
        samples: [
          {
            recordSummary: copied.recordSummary,
            messages: [`${copied.leftAs}: ${refused.slice(0, 3).join(' | ')}`],
          },
        ],
      });
    }
    return given;
  }

  /**
   * Put right the tasks of the emails the run retried wrote that this one has
   * just tied, and say what became of them: see `EmailsTiedLate`.
   */
  private async settleTheEmailsTiedLate(state: ExecutionState): Promise<void> {
    const { insertRecords, deleteRecords } = this.deps;
    const { targetOrgId } = state;
    const errors = await state.emailTasks.tiedLate.settle(state, {
      withItsEmail: (sourceId) => keepWithTheirRecord(state, sourceId),
      insert: (records) => insertRecords(targetOrgId, TASK, records),
      // The run undoes here what its own relations did: a stop waits for it.
      ...updateOfTasks(this.deps, this.ownRecords(state), state, () => false),
      ...(deleteRecords ? { remove: (ids) => deleteRecords(targetOrgId, TASK, ids) } : {}),
    });
    state.errors.push(...errors);
  }

  /**
   * Link, of the tasks about to be written, those Salesforce wrote with the
   * run's emails, and count them as its own: see `EmailTasks.link`.
   */
  private async linkTheTasksOfTheEmails(
    state: ExecutionState,
    cleaned: CleanedRecord[],
    payloads: Record<string, unknown>[],
    target: TasksInTheTarget,
  ): Promise<{ linked: number; given: number }> {
    const stopped = (): boolean => this.isAborted;
    const { linked, given, errors } = await state.emailTasks.link(
      state,
      cleaned,
      payloads,
      target,
      {
        withItsEmail: (sourceId) => keepWithTheirRecord(state, sourceId),
        owe: (updates) => this.oweToTheSecondPass(state, updates),
        ...updateOfTasks(this.deps, this.ownRecords(state), state, stopped),
        gave: (row, sent) =>
          state.contactPoints?.wrote(TASK, row.cleaned, { sent, writable: target.updatable }),
        stopped,
      },
    );
    for (const error of errors) state.errors.push(error);
    if (linked > 0) state.linkedCount += linked;
    countWrittenByThePlatform(state, TASK, linked);
    return { linked, given };
  }

  /**
   * Link, of the contact roles about to be written, each the platform wrote
   * itself as it took the run's opportunity, for the contact the opportunity
   * went in with (`rolesThePlatformWrites`): mapped to that record, which the
   * platform deletes with the opportunity, given by an update the source's
   * fields it lacks — its role, which the platform leaves empty — and out of
   * the rows the write sends. Sent, the source's role stood beside the
   * platform's: two primary roles of one contact where the source held one.
   *
   * Asked of the roles whose opportunity this run created with a contact
   * (`contactSentWith`), and of the primary role of an opportunity the run
   * this one retries or takes up wrote, whose contact is the one it went in
   * with: the source's `ContactId` is its primary role's. Asked of none of
   * those, a run taken up after its opportunities went in, or retried, sent
   * each primary role beside the platform's, which a stop before the roles
   * left unlinked. A simulation, which wrote no opportunity, links those a
   * real run finds of the opportunities it creates, and reads nothing. Not
   * looked up, the roles go in as read, and the report says why an
   * opportunity may then hold a contact's role twice; so does a role whose
   * opportunity holds several of its contact made with it, which nothing
   * tells apart. The record linked is the one made with the opportunity
   * (`platformRolesOf`), never one made under it later — by hand, between
   * the part that stopped and the one that takes it up. An update the target
   * refuses leaves the platform's record as it wrote it, linked all the
   * same: it is the role, short of the fields the report names.
   *
   * @param cleaned - The node's rows as cleaned; those linked are removed.
   * @param payloads - Their payloads, index-aligned; those linked are removed.
   * @returns How many roles were linked, and how many of them an update gave fields.
   */
  private async linkTheRolesThePlatformWrote(
    state: ExecutionState,
    cleaned: CleanedRecord[],
    payloads: Record<string, unknown>[],
    target: {
      fields?: readonly FieldInfo[];
      updatable?: ReadonlySet<string>;
      keyPrefix?: string | null;
    },
  ): Promise<{ linked: number; given: number }> {
    const none = { linked: 0, given: 0 };
    if (cleaned.length === 0) return none;
    const { remapper, simulated, config } = state;
    /**
     * The contact each opportunity a run before this one wrote went in with,
     * as its primary role sends it, by the opportunity's source id: the
     * platform's role, if it wrote one, is of that contact. The target says
     * whether it did, to a simulation too: that opportunity is in it.
     * Counted written, the simulation of a resume said a role "would be
     * inserted" that the resume linked.
     */
    const writtenBefore = new Map<string, string>();
    if (config.writtenBefore.size > 0) {
      cleaned.forEach(({ source }, index) => {
        const opportunity = source['OpportunityId'];
        const contact = payloads[index]?.[CONTACT_FIELD];
        if (typeof opportunity !== 'string' || typeof contact !== 'string' || contact === '') {
          return;
        }
        if (isPrimaryRole(source) && config.writtenBefore.has(opportunity)) {
          writtenBefore.set(opportunity, contact);
        }
      });
    }
    if (state.contactSentWith.size === 0 && writtenBefore.size === 0) return none;
    // Compared as sent: the role's contact and the opportunity's, both in the
    // target's ids, of an opportunity this run created or one before it wrote.
    const chosen = rolesThePlatformWrites(
      cleaned.map(({ source }, index) => ({
        OpportunityId: source['OpportunityId'],
        [CONTACT_FIELD]: payloads[index]?.[CONTACT_FIELD],
        IsPrimary: source['IsPrimary'],
      })),
      (opportunity) =>
        remapper.isCreated(opportunity)
          ? state.contactSentWith.get(opportunity)
          : writtenBefore.get(opportunity),
    );
    if (chosen.length === 0) return none;

    const updatable = (field: string): boolean =>
      target.updatable
        ? target.updatable.has(field)
        : target.fields?.find((f) => f.name === field)?.updateable !== false;
    // A simulation's own opportunities are in no target: the platform writes
    // a role with each a real run writes, and the simulation says so. One a
    // run before it wrote is looked up, as a real run looks it up.
    const ofTheSimulation = simulated
      ? chosen.filter((index) => remapper.isCreated(String(cleaned[index].source['OpportunityId'])))
      : [];
    const lookedUp = chosen.filter((index) => !ofTheSimulation.includes(index));
    const records = new Map<number, Readonly<Record<string, unknown>>>(
      ofTheSimulation.map((index) => [index, { Id: simulated?.idFor(target.keyPrefix) ?? '' }]),
    );
    if (lookedUp.length > 0) {
      const queryable = (field: string): boolean =>
        target.fields === undefined ||
        target.fields.some((f) => f.name === field && f.queryable !== false);
      // A simulation gives the platform's role nothing: it reads only what pairs it.
      const fields = simulated
        ? []
        : [...new Set(lookedUp.flatMap((index) => Object.keys(payloads[index] ?? {})))].filter(
            (field) => updatable(field) && queryable(field),
          );
      const paired = new Map(
        lookedUp.map((index) => [
          index,
          {
            opportunity: String(remapper.get(String(cleaned[index].source['OpportunityId']))),
            contact: String(payloads[index]?.[CONTACT_FIELD]),
          },
        ]),
      );
      let held: Array<Record<string, unknown>>;
      try {
        held = await contactRolesOf(
          (soql) => this.deps.queryRecords(state.targetOrgId, soql),
          [...new Set([...paired.values()].map(({ opportunity }) => opportunity))],
          fields,
        );
      } catch (err) {
        state.errors.push({
          objectApiName: OPPORTUNITY_CONTACT_ROLE,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(contact roles the platform wrote with their opportunities)',
              messages: [
                'Not looked up, so written as read: an opportunity may hold the role of its ' +
                  `contact twice. ${extractErrorMessage(err)}`,
              ],
            },
          ],
        });
        held = [];
      }
      const { found, alike } = platformRolesOf(paired, held);
      for (const [index, record] of found) records.set(index, record);
      // Written as read, as a role not looked up is, and said: the run
      // cannot tell which of them the platform wrote. Its turn came: a page
      // read after this one links none to that opportunity either.
      if (alike.length > 0) {
        for (const index of alike) {
          state.contactSentWith.delete(String(cleaned[index].source['OpportunityId']));
        }
        state.errors.push({
          objectApiName: OPPORTUNITY_CONTACT_ROLE,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(contact roles the platform wrote with their opportunities)',
              messages: [rolesMadeAlikeWords(alike.length)],
            },
          ],
        });
      }
    }
    if (records.size === 0) return none;

    // Given their fields before they are linked: a run stopped in between
    // finds them again when it is taken up, and gives what is left.
    const given = simulated
      ? 0
      : await this.giveTheCopiesTheirFields(state, cleaned, payloads, records, updatable, {
          objectApiName: OPPORTUNITY_CONTACT_ROLE,
          recordSummary: '(contact roles the platform wrote with their opportunities)',
          leftAs:
            "Linked, and left as the platform wrote them, without the fields of the source's roles",
        });
    /** Of those linked, the roles of an opportunity this run created, in this part or an earlier one. */
    let withTheirs = 0;
    for (const [index, record] of records) {
      const built = cleaned[index];
      const sourceId = typeof built.source['Id'] === 'string' ? built.source['Id'] : undefined;
      const recordId = String(record['Id']);
      if (sourceId === undefined) continue;
      const opportunity = String(built.source['OpportunityId']);
      // A real run gives it the row's emails and phones: see `giveTheCopiesTheirFields`.
      const toGive = { sent: payloads[index], writable: target.updatable };
      if (simulated) state.contactPoints?.wrote(OPPORTUNITY_CONTACT_ROLE, built.cleaned, toGive);
      // One role an opportunity: a page read after this one links none to it.
      state.contactSentWith.delete(opportunity);
      remapper.addExisting(sourceId, recordId, OPPORTUNITY_CONTACT_ROLE);
      // Written by the platform with an opportunity this run created, it goes
      // when that opportunity goes: no removal deletes it on its own. One of
      // the run this one retries goes with that run's opportunity.
      if (remapper.wasCreated(opportunity)) {
        keepWithTheirRecord(state, sourceId);
        withTheirs++;
      }
      // The lookups it went without are owed on the record, as on a role inserted.
      if (built.nullifiedFks.length > 0) {
        this.oweToTheSecondPass(
          state,
          built.nullifiedFks.map((nf): PendingFkUpdate => ({
            objectApiName: OPPORTUNITY_CONTACT_ROLE,
            newId: recordId,
            sourceId,
            fieldName: nf.field,
            sourceRefId: nf.sourceRefId,
            ...(nf.insertOnly ? { insertOnly: true as const } : {}),
          })),
        );
      }
    }
    remapper.persist();
    for (const index of [...records.keys()].sort((a, b) => b - a)) {
      cleaned.splice(index, 1);
      payloads.splice(index, 1);
    }
    // Linked, and none of them among the records the target held but those
    // of an opportunity the run this one retries wrote, in the target before
    // it as the person accounts' contacts and the teams of such records are.
    state.linkedCount += records.size;
    countWrittenByThePlatform(state, OPPORTUNITY_CONTACT_ROLE, withTheirs);
    if (records.size > withTheirs) {
      state.existingRecords.push({
        objectApiName: OPPORTUNITY_CONTACT_ROLE,
        linked: records.size - withTheirs,
        unidentified: 0,
      });
    }
    return { linked: records.size, given };
  }

  /**
   * Map the contact of each person account the run has in the target —
   * written, linked to one the target held, or written by the run it retries
   * — onto the contact the platform wrote with it, once the account node has
   * had its turn: what points at the contact then points at that one, and the
   * contact's own row is linked to it and never sent (`linkPersonContacts`).
   *
   * The source account names its contact (`PersonContactId`); the target's,
   * read back by the ids the run has for the accounts, names the one the
   * platform wrote. Registered with no object, as the standard price book is:
   * a contact the run never read is no row of its own, and one it read is
   * counted at its node's turn. Not looked up, the contacts stay unmapped,
   * and the report says why.
   *
   * A target that wrote no contact with an account sends none back: one with
   * person accounts holds the account as a business one — linked to, or
   * written in its place — and the source's contact goes in as a contact of
   * its own (`contactsOnTheirOwn`). One without person accounts is not asked:
   * its account has no `PersonContactId`, and asked for it, it refused the
   * whole statement.
   *
   * @param accounts - The accounts read, as the source holds them: the
   *   account node's, or a parent copied from outside the graph, which the
   *   platform writes a contact with as well (`OrphanExpander`).
   */
  private async mapContactsOfPersonAccounts(
    state: ExecutionState,
    accounts: readonly Record<string, unknown>[] = state.preread.get(ACCOUNT)?.records ?? [],
  ): Promise<void> {
    /** The source contact of each person account, and its source id, by the account's id in the target. */
    const contactOf = new Map<string, { contact: string; account: string }>();
    for (const row of accounts) {
      const contact = row[PERSON_CONTACT_FIELD];
      const id = row['Id'];
      if (typeof contact !== 'string' || contact === '' || typeof id !== 'string') continue;
      if (state.remapper.get(contact)) continue;
      const account = state.remapper.get(id);
      if (account) contactOf.set(account, { contact, account: id });
    }
    if (contactOf.size === 0) return;
    if ((await this.personAccountsInTarget(state)) === false) return;
    const { simulated } = state;
    if (simulated) {
      // A simulation wrote no account, and the target holds no contact of
      // one: the platform writes it with the account, which a real run links
      // to — save the contact of an account the target takes as a business
      // one, which goes on its own (`noteContactsOfBusinessAccounts`).
      for (const [, { contact, account }] of contactOf) {
        if (state.contactsOnTheirOwn.has(contact)) continue;
        state.remapper.addExisting(contact, simulated.idFor(null), CONTACT);
        if (state.remapper.isCreated(account)) this.contactWithItsAccount(state, contact);
      }
      return;
    }
    let written: Map<string, string>;
    try {
      written = await personContactsOfAccounts(
        (soql) => this.deps.queryRecords(state.targetOrgId, soql),
        [...contactOf.keys()],
      );
    } catch (err) {
      state.errors.push({
        objectApiName: ACCOUNT,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: '(contacts the platform wrote with the person accounts)',
            messages: [
              `Not looked up, so what points at them is left empty: ${extractErrorMessage(err)}`,
            ],
          },
        ],
      });
      return;
    }
    for (const [accountId, { contact, account }] of contactOf) {
      const target = written.get(accountId);
      if (!target) {
        state.contactsOnTheirOwn.add(contact);
        continue;
      }
      // Mapped under its object: a journal reads back no mapping without one.
      // Run for real, the contacts of 60 person accounts a sample copied
      // whole and did not draw were mapped so, and its verification counted
      // them as 60 created besides the run's.
      state.remapper.addExisting(contact, target, CONTACT);
      // Written by the platform with an account this run created, it goes
      // when that account goes: no removal keeps it, or deletes it on its own.
      if (state.remapper.isCreated(account)) this.contactWithItsAccount(state, contact);
    }
  }

  /**
   * Mark the contact `contact` the platform wrote with a person account the
   * run created as written with its record, and count it among what the
   * platform wrote with the run's records, linked, where no turn of Contact
   * will (`linkPersonContacts`): its object outside the run, or, of a sample
   * whose plan draws contacts, one outside the plan. Run for real, a sample
   * copied 70 person accounts whole and drew 10 of their contacts: its run
   * and its dry run said 10 contacts written by the platform, the target
   * held 70. Counted 70 since, its line of Contact still said the 10 its turn
   * linked: the line that ends Contact says the others too.
   */
  private contactWithItsAccount(state: ExecutionState, contact: string): void {
    keepWithTheirRecord(state, contact);
    const sample = state.sample;
    const linkedByItsTurn = sample?.drawn.has(CONTACT)
      ? this.inThePlan(sample, CONTACT, contact)
      : state.writtenObjects.has(CONTACT);
    if (linkedByItsTurn) return;
    state.linkedCount++;
    countWrittenByThePlatform(state, CONTACT, 1);
    if (sample?.drawn.has(CONTACT)) state.personContactsOutsideTheSample++;
  }

  /**
   * The target's user that stands for a source user a team member or a split
   * names: the one an owner mapping gives, or, under `same`, the user found
   * the same (`OwnersInTarget.userId`). Nothing when neither.
   */
  private mappedUser(state: ExecutionState, sourceUserId: string): string | undefined {
    return state.config.ownerMappings[sourceUserId] ?? state.sameOwners?.userId(sourceUserId);
  }

  /**
   * The target's owner of a record of `objectApiName` that stands for a
   * source owner: the one an owner mapping gives, or, under `same`, the user
   * or queue found the same (`OwnersInTarget.owner`). Nothing when neither.
   */
  private mappedOwner(
    state: ExecutionState,
    objectApiName: string,
    sourceOwnerId: string,
  ): string | undefined {
    const mapped = state.config.ownerMappings[sourceOwnerId];
    if (mapped !== undefined) return mapped;
    const same = state.sameOwners?.owner(objectApiName, sourceOwnerId);
    return same !== undefined && 'id' in same ? same.id : undefined;
  }

  /**
   * The id of the user the run writes to the target as, asked once a run
   * (`ForgeExecutorDeps.runningUser`); nothing when the deps cannot say, or
   * the target would not.
   */
  private writesAs(state: ExecutionState): Promise<string | undefined> {
    const { runningUser } = this.deps;
    state.writesAs ??= runningUser
      ? runningUser(state.targetOrgId).then(
          (id) => (typeof id === 'string' && id !== '' ? id : undefined),
          () => undefined,
        )
      : Promise.resolve(undefined);
    return state.writesAs;
  }

  /**
   * Whether the target has person accounts: its describe of the account names
   * `PersonContactId`, the lookup at the contact the platform writes with one.
   * Read once a run, from the describe the run holds of the account; nothing
   * when that describe cannot be read, and the run goes on as it does in a
   * target with them.
   */
  private personAccountsInTarget(state: ExecutionState): Promise<boolean | undefined> {
    state.personAccountsInTarget ??= this.deps.describeFields(state.targetOrgId, ACCOUNT).then(
      (fields) => fields.some((field) => field.name === PERSON_CONTACT_FIELD),
      () => undefined,
    );
    return state.personAccountsInTarget;
  }

  /**
   * The ids of the target's person account record types, by their first
   * fifteen characters, read once a run from `RecordType.IsPersonType` — a
   * field an org with person accounts has. Nothing when they could not be
   * read, or the answer holds no record type of the account.
   */
  private personRecordTypesInTarget(
    state: ExecutionState,
  ): Promise<ReadonlySet<string> | undefined> {
    state.personRecordTypes ??= this.deps
      .queryRecords(
        state.targetOrgId,
        `SELECT Id, IsPersonType FROM RecordType WHERE SobjectType = '${ACCOUNT}'`,
      )
      .then(
        (rows) =>
          rows.length === 0
            ? undefined
            : new Set(
                rows
                  .filter((row) => row['IsPersonType'] === true || row['IsPersonType'] === 'true')
                  .map((row) => String(row['Id']).slice(0, 15)),
              ),
        () => undefined,
      );
    return state.personRecordTypes;
  }

  /**
   * Of the rows of person accounts about to be written, those the target takes
   * as business accounts: it has no person accounts, or the record type each
   * gets there is a business account's — the one the record type mapping
   * gives it, or, when the row goes without its record type, the one the
   * target gives the user the run writes as (`recordTypeGivenOf`), Master
   * among them. Sent as a person account, such a row went without its
   * name and with fields a business account cannot hold, and the target
   * refused it. Nothing to say — the target's record types could not be read,
   * or a row keeps a record type the mapping does not know — and the row goes
   * in as a person account, as it always did. One read of the target's record
   * types a run, and only where a person account is written.
   *
   * @param recordTypeWritten - Whether the rows are written with their record type.
   */
  private async takenAsBusinessAccounts(
    state: ExecutionState,
    rows: readonly Record<string, unknown>[],
    recordTypeWritten: boolean,
  ): Promise<Set<Record<string, unknown>>> {
    const persons = rows.filter(isPersonAccountRow);
    if (persons.length === 0) return new Set();
    const personAccounts = await this.personAccountsInTarget(state);
    if (personAccounts !== true) return new Set(personAccounts === false ? persons : []);
    const personTypes = await this.personRecordTypesInTarget(state);
    if (!personTypes) return new Set();
    const mapped = new Map(
      (state.config.recordTypeMappings ?? []).map((m) => [m.sourceId, m.targetId] as const),
    );
    const typeRead = (row: Record<string, unknown>): string | undefined => {
      const read = row['RecordTypeId'];
      return recordTypeWritten && typeof read === 'string' && read !== '' ? read : undefined;
    };
    // The type the target gives an account sent without one, as the rule the
    // probes settled reads the describe, not the default it names: on a
    // scratch org whose describe named Master the admin's default, with one
    // other Opportunity type open, an opportunity sent without a type went in
    // with that one. An account sent so where the one type open to the user is
    // a person account's goes in as a person account.
    const defaultType = persons.some((row) => typeRead(row) === undefined)
      ? givenRecordTypeId((await this.objectInfoOf(state.targetOrgId, ACCOUNT))?.recordTypes)
      : undefined;
    return new Set(
      persons.filter((row) => {
        const read = typeRead(row);
        const type = read === undefined ? defaultType : mapped.get(read);
        return type !== undefined && !personTypes.has(type.slice(0, 15));
      }),
    );
  }

  /**
   * On a dry run, which writes no account and reads back no contact of one,
   * note as going on their own the contacts of the person accounts the target
   * would take as business accounts (`takenAsBusinessAccounts`), as the write
   * does once it finds none the platform wrote with them: the dry run counts
   * them among the rows it would insert. Read from the source's describe, at
   * the read, before the write stage reads the target's field sets.
   *
   * @param createable - The fields of the account the source lets the run write.
   */
  private async noteContactsOfBusinessAccounts(
    state: ExecutionState,
    accounts: readonly Record<string, unknown>[],
    createable: ReadonlySet<string>,
  ): Promise<void> {
    const recordTypeWritten =
      createable.has('RecordTypeId') &&
      !(state.config.fieldExclusions[ACCOUNT] ?? []).includes('RecordTypeId') &&
      state.config.fieldMappings[ACCOUNT]?.['RecordTypeId'] === undefined;
    for (const row of await this.takenAsBusinessAccounts(state, accounts, recordTypeWritten)) {
      const contact = row[PERSON_CONTACT_FIELD];
      if (typeof contact === 'string' && contact !== '') state.contactsOnTheirOwn.add(contact);
    }
  }

  /**
   * Of rows a dry run reads to clone, how many it says the platform would
   * write with their person account instead of inserting them: a person
   * account's contact is never inserted, the platform writing it with the
   * account (`linkPersonContacts`) — save where it writes none, and the target
   * takes it as any contact: one without person accounts, or one that takes
   * its account as a business one. Of accounts, none; it notes the contacts of
   * those the target would take as business accounts, which go on their own
   * (`noteContactsOfBusinessAccounts`). Of an opportunity's team, the owner's
   * member and split of each opportunity the run creates, which the platform
   * writes with it, as the write stage links them (`teamThePlatformWrites`):
   * said inserted at the read, the split line read two where the line that
   * ended the object, and the run, said one. The words of the line are the
   * object's (`writtenWithWords`).
   *
   * @param createable - The fields of the object the source lets the run write.
   */
  private async writtenWithTheirAccountOnADryRun(
    state: ExecutionState,
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    createable: ReadonlySet<string>,
  ): Promise<number> {
    if (isOpportunityTeamObject(objectApiName)) {
      const opportunities = new Set(
        (state.preread.get('Opportunity')?.records ?? [])
          .filter((row) => !wasWrittenBefore(state.config, row))
          .map((row) => String(row['Id'])),
      );
      if (rows.length === 0 || opportunities.size === 0) return 0;
      return (await this.teamThePlatformWrites(state, objectApiName, rows, opportunities)).size;
    }
    if (objectApiName === OPPORTUNITY_CONTACT_ROLE) {
      return (
        await this.rolesThePlatformWritesOfTheRead(
          state,
          state.preread.get(OPPORTUNITY_OBJECT)?.records ?? [],
          state.preread.get(CONTACT)?.records ?? [],
          rows,
        )
      ).size;
    }
    if (objectApiName === ACCOUNT) {
      await this.noteContactsOfBusinessAccounts(state, rows, createable);
      return 0;
    }
    if (objectApiName !== CONTACT) return 0;
    const ofPersons = rows.filter(
      (row) => isPersonAccountRow(row) && !state.contactsOnTheirOwn.has(String(row['Id'])),
    ).length;
    return ofPersons > 0 && (await this.personAccountsInTarget(state)) !== false ? ofPersons : 0;
  }

  /**
   * Of the contacts of person accounts the contact node read, those that go in
   * as contacts of their own, and why: the target wrote none with their
   * account. It has no person accounts, and each goes as any contact does, its
   * account's lookup set or emptied as any is; or the account is in the target
   * with no contact of the platform's — no person account there, a business
   * one linked to or written in its place, which takes a contact as any
   * business account does (`contactsOnTheirOwn`). Never sent, such a contact
   * was lost, and every lookup pointing at it with it. The others are linked
   * to the contact the platform wrote, or held back (`linkPersonContacts`).
   */
  private async personContactsOnTheirOwn(
    state: ExecutionState,
    contacts: readonly Record<string, unknown>[],
  ): Promise<{ rows: Set<Record<string, unknown>>; why: string }> {
    if (contacts.length === 0) return { rows: new Set(), why: '' };
    const personAccounts = await this.personAccountsInTarget(state);
    const rows = new Set(
      contacts.filter(
        (row) => personAccounts === false || state.contactsOnTheirOwn.has(String(row['Id'])),
      ),
    );
    const why =
      personAccounts === false
        ? 'the target has no person accounts'
        : 'their account is no person account in the target';
    return { rows, why };
  }

  /**
   * Say once, as a note of the contact object that counts no row, how many
   * contacts of person accounts its write sent as contacts of their own, and
   * why. Only those it sent: said before the write, the note told of contacts
   * sent from a node then held back whole, whose report says why every row of
   * it failed.
   */
  private saySentOnTheirOwn(state: ExecutionState, sent: number, why: string): void {
    if (sent === 0) return;
    state.errors.push({
      objectApiName: CONTACT,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: `IsPersonAccount=true (${sent} record${sent === 1 ? '' : 's'})`,
          messages: [`Sent as contacts of their own: ${why}, and wrote no contact with it.`],
        },
      ],
    });
  }

  /**
   * Link the rows of the contact node that are person accounts' contacts to
   * the contact the platform wrote with each account
   * (`mapContactsOfPersonAccounts`), and hold the others back: none is sent.
   * Those the target wrote none for go in as contacts of their own, and are
   * not among them (`personContactsOnTheirOwn`).
   *
   * The platform writes a person account's contact as it takes the account
   * (`personAccountWriteEdges`). Sent before its account, with its account's
   * lookup left empty for the second pass, a copy would go in as a contact of
   * no account beside the platform's, and what points at it would point at
   * that copy. Linked, as the tasks the platform writes with the run's emails
   * are, and counted so; one whose account this run did not write, or whose
   * contact in the target was not found, is counted as failed, read to be
   * cloned and not cloned, each reason said once.
   *
   * @returns How many were linked, and why the others were not sent.
   */
  private linkPersonContacts(
    state: ExecutionState,
    contacts: readonly Record<string, unknown>[],
  ): { linked: number; notSent: HeldBackReason[] } {
    let linked = 0;
    /** Linked to the contact the platform wrote with an account the run created. */
    let withTheirAccount = 0;
    let accountNotWritten = 0;
    let contactNotFound = 0;
    for (const row of contacts) {
      const id = String(row['Id']);
      const target = state.remapper.get(id);
      if (target) {
        state.remapper.addExisting(id, target, CONTACT);
        linked++;
        if (isWithTheirRecord(state, id)) withTheirAccount++;
        continue;
      }
      const account = row['AccountId'];
      const wentIn = typeof account === 'string' && state.remapper.get(account) !== undefined;
      if (wentIn) contactNotFound++;
      else accountNotWritten++;
      // What cannot be written without the contact is held back with it.
      const why = PERSON_CONTACT_NOT_SENT[wentIn ? 'contactNotFound' : 'accountNotWritten'];
      const itsAccount = wentIn ? undefined : { objectApiName: ACCOUNT, id: account };
      state.notWritten.noteWith(id, itsAccount, why.replace(/^not sent: /, ''));
    }
    if (linked > 0) state.linkedCount += linked;
    countWrittenByThePlatform(state, CONTACT, withTheirAccount);
    // Only those the target held with an account it held before the run are
    // among the records it held, as for an opportunity's team: listed with
    // them, a contact the platform wrote with the run's account was said
    // refused by a target that never had it.
    if (linked > withTheirAccount) {
      state.existingRecords.push({
        objectApiName: CONTACT,
        linked: linked - withTheirAccount,
        unidentified: 0,
      });
    }
    const notSent: HeldBackReason[] = [
      ...(accountNotWritten > 0
        ? [{ count: accountNotWritten, why: PERSON_CONTACT_NOT_SENT.accountNotWritten }]
        : []),
      ...(contactNotFound > 0
        ? [{ count: contactNotFound, why: PERSON_CONTACT_NOT_SENT.contactNotFound }]
        : []),
    ];
    const failed = accountNotWritten + contactNotFound;
    if (failed > 0) {
      state.failedCount += failed;
      state.errors.push({
        objectApiName: CONTACT,
        stage: 'scope',
        failedCount: failed,
        attemptedCount: 0,
        samples: notSent.map(({ count, why }) => ({
          recordSummary: `IsPersonAccount=true (${count} record${count === 1 ? '' : 's'})`,
          messages: [`Not written: ${why.replace(/^not sent: /, '')}.`],
        })),
      });
    }
    return { linked, notSent };
  }

  /**
   * Say that a node the target refuses inserts on was skipped: as an error
   * when the clone holds records of it, or may — its read failed.
   *
   * A record the clone holds of such an object cannot be written, and that is
   * an error. An object the clone holds none of has lost nothing, and the run
   * listed it among its errors all the same, as 0 of 0: run against two
   * sandboxes, the clone of one opportunity listed thirteen such objects, and
   * held a record of one of them. The row read to know goes into no scope:
   * never written, it brings nothing under it into the clone, as when the
   * object was not read at all.
   *
   * The error is that of an object skipped whole (`skipped`), which the audit
   * trail names as Frozen's names an object the target takes no insert of.
   * Read as a note, like a describe that failed and left the object to be
   * attempted all the same, it named nothing, and the entry of a run that
   * could write none of the records the clone holds of it read as one that
   * never met it. It counts none of them: one row was read, to know.
   */
  private reportNotCreatable(
    node: ForgeGraphNode,
    state: ExecutionState,
    holdsRecords: boolean,
  ): void {
    state.skippedCount++;
    if (holdsRecords) {
      state.errors.push({
        objectApiName: node.objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        skipped: true,
        samples: [
          {
            recordSummary: '(node-level skip)',
            messages: ['Object is not createable on target org'],
          },
        ],
      });
    }
    state.onProgress({
      objectName: node.objectApiName,
      status: 'skipped',
      progress: 100,
      message: holdsRecords
        ? `Skipped ${node.objectApiName} (target org rejects inserts on this entity)`
        : `Skipped ${node.objectApiName} (target org rejects inserts on this entity; ` +
          'the clone holds none of its records)',
    });
  }

  /**
   * Of a clone from records, each object the target does not have, said once
   * every row is read: skipped whole (`reportNotInTarget`) when the run holds
   * records of it — rows read name them, or sit under or above them, as the
   * scope reads any object —, and skipped as out of its scope otherwise, as
   * an object nothing read reaches is. Said skipped whole whatever the scope
   * held, a clone of three records that wrote all three and whose target
   * refused none ended partial: two objects discovery reached, the target
   * had not, and the run held no record of. A describe of it that fails
   * leaves it skipped whole: whether the run held records of it is unknown.
   *
   * One the scope reaches is counted in the source under what the run read,
   * through the statements its read would have sent, a `SELECT COUNT()` of
   * each: none, it is skipped as out of the scope; some, skipped whole with
   * how many. Taken skipped whole unread, a clone of an account into a
   * client's sandbox that wrote its records and was refused none ended
   * partial: five objects the graph reached under the account, the target
   * had not, and the source held none of under it. A count the source
   * refuses, or a source that counts nothing, leaves it skipped whole.
   */
  private async reportNotInTargetOfTheScope(state: ExecutionState): Promise<void> {
    for (const node of state.notInTargetPutOff?.splice(0) ?? []) {
      const fieldInfos = await this.deps
        .describeFields(state.sourceOrgId, node.objectApiName)
        .catch((): undefined => undefined);
      const filter = this.filterOf(state, node.objectApiName);
      const query = fieldInfos?.length
        ? buildNodeQuery({
            node,
            fieldInfos,
            ...scopeOfTheRun(state, CATALOG_OBJECTS),
            ...(filter ? { extraWhere: filter } : {}),
          })
        : undefined;
      if (query?.kind !== 'skip' || query.reason !== UNSCOPED_NO_PARENT_REASON) {
        const held =
          query?.kind === 'query'
            ? await this.countedInScope(state, node.objectApiName, query.statements)
            : undefined;
        if (held?.count !== 0) {
          this.reportNotInTarget(node, state, held);
          continue;
        }
        state.skippedCount++;
        state.onProgress({
          objectName: node.objectApiName,
          status: 'skipped',
          progress: 100,
          message:
            `Skipped ${node.objectApiName} (not in the target org; the source holds none of ` +
            'its records under what the run read)',
        });
        continue;
      }
      state.skippedCount++;
      state.onProgress({
        objectName: node.objectApiName,
        status: 'skipped',
        progress: 100,
        message:
          `Skipped ${node.objectApiName} (not in the target org; nothing the run read names ` +
          'its records)',
      });
    }
  }

  /**
   * How many records of `objectApiName` the source holds under what the run
   * read, from the statements its read would send, each counted (`SELECT
   * COUNT()`): the largest count, `exact` when there is one statement — two
   * may select the same row, by its id and under its parent. Undefined when
   * the source counts nothing, a statement cannot be counted, or a count is
   * refused: unknown.
   */
  private async countedInScope(
    state: ExecutionState,
    objectApiName: string,
    statements: readonly string[],
  ): Promise<{ count: number; exact: boolean } | undefined> {
    const countRecords = this.deps.countRecords;
    if (!countRecords || statements.length === 0) return undefined;
    let count = 0;
    for (const statement of statements) {
      const from = statement.indexOf(' FROM ');
      const rest = statement.slice(from).replace(/ LIMIT \d+$/, '');
      if (
        !statement.startsWith('SELECT ') ||
        from < 0 ||
        !rest.startsWith(` FROM ${objectApiName}`)
      ) {
        return undefined;
      }
      try {
        count = Math.max(count, await countRecords(state.sourceOrgId, `SELECT COUNT()${rest}`));
      } catch (err) {
        logger.warn(
          `[forge] the records of ${objectApiName}, which the target does not have, could not be counted under what the run read: ${extractErrorMessage(err)}`,
        );
        return undefined;
      }
    }
    return { count, exact: statements.length === 1 };
  }

  /**
   * Say, once, that a node the target does not have was skipped whole: no
   * record of it can be written there. Not read, so how many records the
   * clone holds of it is not known, and the error counts none — as an object
   * skipped before its read is, which the audit trail marks uncounted.
   *
   * Told by the describe's `NOT_FOUND` (`isNotFound`), which an object the
   * user the run writes as cannot see answers too. A describe that failed
   * otherwise says nothing of the object, which is attempted all the same.
   *
   * @param held - Of a clone from records, the records the source holds of it
   *   under what the run read, counted ({@link countedInScope}): said.
   */
  private reportNotInTarget(
    node: ForgeGraphNode,
    state: ExecutionState,
    held?: { count: number; exact: boolean },
  ): void {
    state.skippedCount++;
    const counted = held
      ? `; the source holds ${held.exact ? '' : 'at least '}${held.count} of them under what ` +
        'the run read'
      : '';
    state.errors.push({
      objectApiName: node.objectApiName,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [
        {
          recordSummary: '(node-level skip)',
          messages: [
            'Object is not in the target org, or the user the run writes as cannot see it: ' +
              `none of its records can be written there${counted}`,
          ],
        },
      ],
    });
    state.onProgress({
      objectName: node.objectApiName,
      status: 'skipped',
      progress: 100,
      message: `Skipped ${node.objectApiName} (not in the target org)`,
    });
  }

  /**
   * Whether a node of the catalog waits until the rest of the graph has been
   * read, to be read by what the records point at (`sortNodesAskedAgain`).
   *
   * It waits when nothing reaches it from above: it is not the root, and no
   * statement of its read is under a parent in scope. Its turn in
   * parents-first order comes before the line items that say which prices
   * they use, so read then it could only go by the rows named so far, and
   * miss the ones named after. Reached from above — the prices of the book a
   * clone is rooted at — it is read at its turn as well, for the rows under
   * what it reached, and again with the rest of the catalog: see `readNode`.
   */
  private waitsForWhatPointsAtIt(
    node: ForgeGraphNode,
    query: NodeQueryResult,
    state: ExecutionState,
  ): boolean {
    if (!state.scopeCache || !CATALOG_OBJECTS.has(node.objectApiName)) return false;
    return query.kind === 'skip' || !readsFromAbove(query);
  }

  /**
   * Read the catalog again, by id, for the rows the records read after it
   * named and no read took. Nothing is read when they named none.
   *
   * The catalog is read once the rest of the graph has been, by what the
   * records name, and what its rows name is read after it: the classification
   * a product is based on, and the records under that classification. Those
   * can name the catalog in turn — a classification's default product, which
   * no line sells — and its read was over: the record went to the target
   * without the product, and the second pass reported the lookup.
   *
   * A row read here was met through a lookup, and brings nothing under it: no
   * price of a product, no product of a book. It brings what it cannot be
   * written without, as the catalog's read does, in the same order — a
   * price's book, product and selling model, the standard price a custom one
   * needs, the options that sell a product under a selling model — and what
   * it names of its own object: a category's parent is read, then the parent
   * that one names, up the tree as far as the rows name, at most
   * {@link CATALOG_TREE_LEVELS} reads. What it names outside the catalog is
   * read after it by the nodes read after the catalog, once more
   * (`readAfterTheCatalogAgain`).
   *
   * @param afterTheCatalog - The nodes put off that were read after the
   *   catalog, in the order they were read.
   */
  private async readCatalogAgain(
    state: ExecutionState,
    afterTheCatalog: readonly ForgeGraphNode[],
  ): Promise<void> {
    const cache = state.scopeCache;
    if (!cache) return;
    const { config } = state;
    const catalog = CATALOG_READ_ORDER.flatMap((name) =>
      state.catalogNodes.filter(({ node }) => node.objectApiName === name),
    ).filter(
      ({ node }) =>
        !state.failedObjects.has(node.objectApiName) &&
        !state.notCreatable.has(node.objectApiName) &&
        !config.referenceDataObjects.has(node.objectApiName),
    );
    if (!catalog.some(({ node }) => namedSinceItsRead(cache, node.objectApiName).size > 0)) return;

    /** The ids each object was named by before this read: what it names past them is its own. */
    const namedBefore = new Map(
      [...cache.entries()].map(([objectApiName, ids]) => [objectApiName, new Set(ids)]),
    );
    /** The objects this read found rows of: new products or selling models want their options. */
    const found = new Set<string>();
    for (const { node, fieldInfos } of catalog) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      const objectApiName = node.objectApiName;
      const fields = [...fieldInfos];
      const extraWhere = this.filterOf(state, objectApiName);
      // Matched, never cloned, as when the catalog's read met it.
      const keep = async (rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> => {
        if (objectApiName === PRICEBOOK_OBJECT && state.standardPricebookId) {
          return rows.filter((row) => row['Id'] !== state.standardPricebookId);
        }
        if (isPricebookEntry(objectApiName) && state.standardPricebookId) {
          await this.addStandardPricebookEntries(node, state, rows, fields);
          if (!state.readsEverythingFirst) {
            await this.pricesInTheCurrencyWritten(node, state, rows, fields);
          }
          return this.keptPrices(state, rows);
        }
        return rows;
      };
      if (objectApiName === SELLING_MODEL_OPTION_OBJECT) {
        if (!found.has(PRODUCT_OBJECT) && !found.has(SELLING_MODEL_OBJECT)) continue;
        const options = buildNodeQuery({
          node,
          fieldInfos: fields,
          extraWhere,
          fieldsLeftOut: config.fieldExclusions[objectApiName],
          ...scopeOfTheRun(state, CATALOG_OBJECTS),
        });
        if (options.kind !== 'query') continue;
        const fresh = await this.readMore(
          state,
          node,
          fields,
          options.statements,
          'named by records read after the catalog',
          keep,
        );
        if (fresh.length > 0) found.add(objectApiName);
        continue;
      }
      // Read by the ids named since its read, then, while the rows read name
      // more of their own object — a category's parent — by those, up the tree.
      const selectFields = columnsToRead(
        objectApiName,
        fields,
        config.fieldExclusions[objectApiName],
      );
      const asked = new Set<string>();
      for (let level = 0; level < CATALOG_TREE_LEVELS; level++) {
        if (this.isAborted) {
          throw new ForgeAbortedError(
            'Forge execution was aborted by user request. Remaining objects were not processed.',
          );
        }
        const named = [...namedSinceItsRead(cache, objectApiName)].filter((id) => !asked.has(id));
        if (named.length === 0) break;
        for (const id of named) asked.add(id);
        const fresh = await this.readMore(
          state,
          node,
          fields,
          new ScopedSoqlBuilder().buildById({
            objectApiName,
            selectFields,
            ids: new Set(named),
            extraWhere,
          }),
          level === 0
            ? 'named by records read after the catalog'
            : 'named by its own records read before them',
          keep,
        );
        if (fresh.length === 0) break;
        found.add(objectApiName);
      }
    }
    if (found.size > 0) await this.readAfterTheCatalogAgain(state, afterTheCatalog, namedBefore);
  }

  /**
   * Read once more the nodes read after the catalog, for what the rows its
   * second read added name outside it and what hangs under those, as the
   * first read's rows had theirs read: the classification a new product is
   * based on, the attributes of that classification, the definitions they
   * name. Left unread, the new product went to the target without its
   * classification, and the second pass reported the lookup.
   *
   * In the order they were read after the catalog, each node is read by the
   * ids named of it since the catalog was read again that no read took, and
   * under the rows this pass added of an object it is read under. One pass,
   * each node read once: what the rows it reads name of the catalog is not
   * read a third time, and a lookup at it is left empty and reported.
   *
   * @param namedBefore - Per object, the ids named of it before the catalog
   *   was read again.
   */
  private async readAfterTheCatalogAgain(
    state: ExecutionState,
    afterTheCatalog: readonly ForgeGraphNode[],
    namedBefore: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<void> {
    const cache = state.scopeCache;
    if (!cache) return;
    const { config } = state;
    /** The objects this pass added rows of: what is read under them is read again. */
    const added = new Set<string>();
    for (const node of afterTheCatalog) {
      if (this.isAborted) {
        throw new ForgeAbortedError(
          'Forge execution was aborted by user request. Remaining objects were not processed.',
        );
      }
      const objectApiName = node.objectApiName;
      if (
        state.failedObjects.has(objectApiName) ||
        state.notCreatable.has(objectApiName) ||
        config.referenceDataObjects.has(objectApiName)
      ) {
        continue;
      }
      const before = namedBefore.get(objectApiName);
      const taken = cache.isRead(objectApiName) ? cache.scopeOf(objectApiName) : undefined;
      const named = new Set(
        [...(cache.get(objectApiName) ?? [])].filter((id) => !before?.has(id) && !taken?.has(id)),
      );
      const under = new Set(
        followedEdges(state.graph)
          .filter((e) => e.targetObject === objectApiName && added.has(e.sourceObject))
          .map((e) => e.sourceObject),
      );
      if (named.size === 0 && under.size === 0) continue;
      const again = await this.fieldsReadAgain(state, node);
      if (!again) continue;
      const { fields } = again;
      const extraWhere = this.filterOf(state, objectApiName);
      const statements: string[] = [];
      let heldOnceRead: readonly HeldOnceRead[] | undefined;
      if (named.size > 0) {
        statements.push(
          ...new ScopedSoqlBuilder().buildById({
            objectApiName,
            selectFields: columnsToRead(
              objectApiName,
              fields,
              config.fieldExclusions[objectApiName],
            ),
            ids: named,
            extraWhere,
          }),
        );
      }
      if (under.size > 0) {
        const query = buildNodeQuery({
          node,
          fieldInfos: fields,
          extraWhere,
          fieldsLeftOut: config.fieldExclusions[objectApiName],
          ...scopeOfTheRun(state, CATALOG_OBJECTS),
          under,
        });
        if (query.kind === 'query') {
          noteReadUnder(state, objectApiName, under);
          statements.push(...query.statements);
          heldOnceRead = query.heldOnceRead;
        }
      }
      if (statements.length === 0) continue;
      const fresh = await this.readMore(
        state,
        node,
        fields,
        statements,
        'for what the catalog read again brought',
        async (rows) =>
          rows.filter((row) => named.has(String(row['Id'])) || isHeldOnceRead(row, heldOnceRead)),
      );
      if (fresh.length === 0) continue;
      added.add(objectApiName);
      // Said as a read of the object says them, now that it has rows to write.
      if (again.described) this.withoutFileContent(state, objectApiName, again.described, true);
    }
  }

  /**
   * The source fields a node is read again by: those its read described, or,
   * for one no read kept, its describe now — `described`, of which `fields`
   * leaves out those that hold a file's content, as every read does.
   * Undefined when it cannot be described, or is described without a field:
   * its own read said why.
   */
  private async fieldsReadAgain(
    state: ExecutionState,
    node: ForgeGraphNode,
  ): Promise<{ fields: FieldInfo[]; described?: FieldInfo[] } | undefined> {
    const read = state.preread.get(node.objectApiName);
    if (read) return { fields: [...read.fieldInfos] };
    try {
      const described = await this.deps.describeFields(state.sourceOrgId, node.objectApiName);
      if (described.length === 0) return undefined;
      return { fields: described.filter((f) => !isFileContentField(f)), described };
    } catch {
      return undefined;
    }
  }

  /**
   * Read more rows of a node, by `statements`, and add those the run did not
   * hold to it: to its scope, to what the write pass writes, to what the run
   * says it read of it and, on a dry run, to what it says it would insert.
   * The rows its read took stand whatever this read does: one that fails is
   * reported, and the records that named the rows it was to bring lose their
   * lookup at them, which the second pass reports.
   *
   * @param note - What a dry run says of the rows added, after their count.
   * @param keep - The rows of the object the run keeps, of those read that it
   *   did not hold: a price comes with the standard price it needs.
   * @returns The rows added.
   */
  private async readMore(
    state: ExecutionState,
    node: ForgeGraphNode,
    fields: FieldInfo[],
    statements: string[],
    note: string,
    keep: (rows: Record<string, unknown>[]) => Promise<Record<string, unknown>[]> = async (rows) =>
      rows,
  ): Promise<Record<string, unknown>[]> {
    const cache = state.scopeCache;
    if (!cache) return [];
    const { config } = state;
    const objectApiName = node.objectApiName;
    // The cap on each object counts the rows its first read took.
    const cap = config.maxRecordsPerObject ? Math.floor(config.maxRecordsPerObject) : 0;
    const room = cap > 0 ? cap - (state.readByObject.get(objectApiName) ?? 0) : 0;
    // Rows asked for past the cap are read no more: said with the object.
    if (cap > 0 && room <= 0) {
      if (statements.length > 0) state.cappedObjects.add(objectApiName);
      return [];
    }
    const wasRead = cache.isRead(objectApiName);
    /** What the run holds of the object already: the rows its read took. */
    const held = new Set(wasRead ? (cache.scopeOf(objectApiName) ?? []) : []);
    const unheld = (row: Record<string, unknown>): boolean =>
      typeof row['Id'] !== 'string' || !held.has(row['Id']);
    this.holdTheRootsReading(state, objectApiName, statements.length);
    let fresh: Record<string, unknown>[];
    try {
      const rows = await queryNodeRecords(
        room > 0
          ? cappedQuery(statements, room, { byIdCount: statements.length })
          : { kind: 'query', statements, byIdCount: statements.length },
        (soql) =>
          this.readWholeOf(state, objectApiName, soql, () =>
            state.truncatedObjects.add(objectApiName),
          ),
        undefined,
        () => state.cappedObjects.add(objectApiName),
      );
      noteIdsRead(state, rows);
      const read = rows.filter(unheld);
      // Of a node the run added for the status of its parent's records, the
      // rows under a record past Draft alone, as at its read: read again under
      // the orders a quote read late brought, it took every item of those
      // orders, a draft's too.
      this.keepWhatStatusesNeed(state, node, read, undefined);
      // A row of the catalog left out of its read, only rows held back naming
      // it (`leaveOutWhatOnlyRowsHeldBackName`), is read here because a record
      // read since names it: no longer held back, and counted once, as read.
      const heldOfObject = state.heldForExclusions.get(objectApiName);
      let released = 0;
      for (const row of heldOfObject ? read : []) {
        const id = row['Id'];
        if (typeof id !== 'string' || heldOfObject?.get(id)?.namedBy === undefined) continue;
        heldOfObject.delete(id);
        released++;
      }
      if (released > 0) {
        if (heldOfObject?.size === 0) state.heldForExclusions.delete(objectApiName);
        state.failedCount -= released;
        state.readByObject.set(
          objectApiName,
          (state.readByObject.get(objectApiName) ?? released) - released,
        );
      }
      // Held back as at the object's read, when they cannot be written without
      // a record of an object the user excluded: read again, a price sold
      // under a selling model whose options were excluded went to the write.
      const heldBefore = new Set(state.heldForExclusions.get(objectApiName)?.keys() ?? []);
      this.holdBackWhatExclusionsCost(
        state,
        node,
        fields,
        read,
        undefined,
        await this.excludedByKeyPrefix(state, objectApiName, fields),
      );
      const heldNow = [...(state.heldForExclusions.get(objectApiName) ?? [])].filter(
        ([id]) => !heldBefore.has(id),
      );
      this.leaveToThePlatform(state, objectApiName, read, fields);
      fresh = (await keep(read)).filter(unheld);
      // What the rows name is met; what the object holds is what the reads took.
      seedScopeCache(cache, objectApiName, fresh, fields, {
        settle: false,
        keyPrefixes: await this.keyPrefixesNamedBy(state, fields),
      });
      cache.addReadAgain(
        objectApiName,
        fresh.flatMap((r) => (typeof r['Id'] === 'string' ? [r['Id']] : [])),
      );
      // Noted past Draft as at the object's read: an order this adds keeps
      // the items read again under it, which its status needs.
      await this.notePastDraft(state, objectApiName, fresh);
      if (fresh.length === 0 && heldNow.length === 0) return [];
      if (config.files && config.stream?.everything !== true) {
        const ids = fresh.flatMap((r) => (typeof r['Id'] === 'string' ? [r['Id']] : []));
        state.fileScope.set(objectApiName, [...(state.fileScope.get(objectApiName) ?? []), ...ids]);
      }
      // Left out of scope by its read, the object was counted as skipped.
      if (!wasRead) state.skippedCount--;
      // Counted against the rows the run holds of the object — a dry run's
      // too, which holds them for this: a book holds one price per product —
      // and selling model, and currency — whichever read took it. Counted
      // against the new rows alone, a dry run said one price more than a
      // real run writes whenever a new one matched one the first read took.
      const before = state.preread.get(objectApiName);
      const earlier = before?.records ?? [];
      const records = isPricebookEntry(objectApiName)
        ? await this.keptPrices(state, [...earlier, ...fresh])
        : [...earlier, ...fresh];
      const added = records.length - earlier.length;
      const createableSet =
        before?.createableSet ?? new Set(fields.filter((f) => f.createable).map((f) => f.name));
      state.preread.set(
        objectApiName,
        before
          ? { ...before, records }
          : { fieldInfos: fields, createableSet, records, targetSetsPending: null },
      );
      // The rows held back were read to be cloned, and are counted with them.
      state.readByObject.set(
        objectApiName,
        (state.readByObject.get(objectApiName) ?? 0) + added + heldNow.length,
      );
      this.holdTheRootsRows(state, objectApiName);
      if (config.dryRun) {
        // Said of the rows a read of the object would say it of: the contact
        // of a person account read late is the platform's to write, as one
        // read at the object's turn is.
        const withTheirAccount = await this.writtenWithTheirAccountOnADryRun(
          state,
          objectApiName,
          isPricebookEntry(objectApiName) ? [] : fresh,
          createableSet,
        );
        state.onProgress({
          objectName: objectApiName,
          status: 'running',
          progress: 0,
          message:
            `[dry-run] ${objectApiName}: ${added - withTheirAccount} more record(s) ` +
            (await wouldBeWrittenAtTheRead(
              state,
              this.deps,
              objectApiName,
              fields,
              createableSet,
              records,
            )) +
            (withTheirAccount > 0
              ? `, ${withTheirAccount} more would be written by the platform with ${writtenWithWords(objectApiName)}`
              : '') +
            `, ${note}` +
            failedHeldBack(heldForExclusionsWhy(heldNow.map(([, why]) => why)), true),
        });
      }
    } catch (err) {
      if (err instanceof ForgeAbortedError || isForgeRunGateError(err)) throw err;
      state.errors.push({
        objectApiName,
        stage: 'query',
        failedCount: 0,
        attemptedCount: 0,
        samples: [{ recordSummary: `(more rows, ${note})`, messages: [extractErrorMessage(err)] }],
      });
      return [];
    }
    // Rows read late are rows of the object all the same: what they cannot be
    // written without is read too.
    await this.readWhatTheyCannotBeWrittenWithout(state, objectApiName, fields, fresh);
    return fresh;
  }

  /**
   * Of the prices `rows`, the ones a book of the target takes: one per
   * product — and selling model when the run keeps them, and currency in a
   * target of several (`keptPricebookEntries`). Of a target of one currency,
   * a price left out stands for the one kept of its product and book: a line
   * naming it is written with that one, and the object's line says it.
   */
  private async keptPrices(
    state: ExecutionState,
    rows: readonly Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    const key = await this.pricesKeyOf(state);
    const { kept, standsFor } = keptPricebookEntries(rows, key);
    this.pricesStandFor(state, standsFor);
    if (key.oneCurrency) {
      // Of a target of one currency, the currency each price kept was read
      // in: one read in another than the target's goes in at its amount.
      for (const row of kept) {
        const id = row['Id'];
        const from = row[PRICEBOOK_ENTRY_CURRENCY_FIELD];
        if (typeof id === 'string' && typeof from === 'string' && from !== '') {
          state.pricesKeptAsRead.set(id, { from, to: key.oneCurrency.code });
        }
      }
    }
    return kept;
  }

  /**
   * How the prices a book of the target takes are told apart
   * (`PricebookEntryKey`): by their selling model when the run keeps them,
   * and by their currency unless the target holds one, which its describe
   * of a price says by having no `CurrencyIsoCode` where the source's has
   * one. Its currency is then asked once, of the API (`orgCurrency`); a
   * describe that fails keeps the key as it was.
   *
   * Run from a source of USD, EUR and GBP into an org of one, the clone sent
   * 13 prices; the target took one per product of each book, refused the 7
   * others as `DUPLICATE_VALUE`, and held back the 2 opportunity lines that
   * named one of those, all of which its dry run had counted written.
   *
   * Asked of its `Organization` (`DefaultCurrencyIsoCode`), an org of one
   * currency answered live that it had no such column: the price kept was
   * then always the first live one, and a price the source held in EUR alone
   * went into an org of USD at its amount, unsaid.
   */
  private async pricesKeyOf(state: ExecutionState): Promise<PricebookEntryKey> {
    state.oneCurrency ??= (async () => {
      const fieldsIn = (orgId: string): Promise<readonly FieldInfo[]> =>
        this.deps.describeFields(orgId, PRICEBOOK_ENTRY_OBJECT).catch((): FieldInfo[] => []);
      const [inSource, inTarget] = await Promise.all([
        fieldsIn(state.sourceOrgId),
        fieldsIn(state.targetOrgId),
      ]);
      const priced = (fields: readonly FieldInfo[]): boolean =>
        fields.some((f) => f.name === PRICEBOOK_ENTRY_CURRENCY_FIELD);
      if (inTarget.length === 0 || !priced(inSource) || priced(inTarget)) return undefined;
      try {
        const code = await this.deps.orgCurrency?.(state.targetOrgId);
        return typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? { code } : {};
      } catch (err) {
        logger.warn(
          `[forge] the target's one currency could not be read: ${extractErrorMessage(err)}`,
        );
        return {};
      }
    })();
    const oneCurrency = await state.oneCurrency;
    return { sellingModel: state.sellingModels, ...(oneCurrency ? { oneCurrency } : {}) };
  }

  /**
   * Point each price left out at the one kept of its product and book
   * (`keptPrices`), in the id map — a line naming it is written with the kept
   * one — and say it on the object's line, a price in another currency than
   * the kept one as replaced by the source's own price in the currency
   * written. A price that stood for one now left out stands for the one kept:
   * the id map follows one alias, not a chain of them.
   */
  private pricesStandFor(
    state: ExecutionState,
    standsFor: KeptPricebookEntries<Record<string, unknown>>['standsFor'],
  ): void {
    for (const { left, kept } of standsFor) {
      const leftId = left['Id'];
      const keptId = kept['Id'];
      if (typeof leftId !== 'string' || typeof keptId !== 'string' || leftId === keptId) continue;
      if (state.prices.standsFor.get(leftId) === keptId) continue;
      state.remapper.alias(leftId, keptId);
      state.prices.standsFor.set(leftId, keptId);
      for (const [earlier, stood] of state.prices.standsFor) {
        if (stood !== leftId) continue;
        state.remapper.alias(earlier, keptId);
        state.prices.standsFor.set(earlier, keptId);
      }
      const from = left[PRICEBOOK_ENTRY_CURRENCY_FIELD];
      const to = kept[PRICEBOOK_ENTRY_CURRENCY_FIELD];
      if (typeof from === 'string' && typeof to === 'string' && from !== to) {
        state.pricesSwappedSaid.push({ from, to, how: 'replaced', forLines: false });
      }
    }
  }

  /**
   * Add the standard price book entries for the products these rows price.
   *
   * Salesforce refuses a custom price for a product with no standard one, and
   * nothing in the graph says so: `PricebookEntry` is an ordinary child of
   * two parents, and the refusal arrives at the insert as
   * `STANDARD_PRICE_NOT_DEFINED`. The rows already in hand are the ones some
   * line item points at, all of them in custom books, so the standard entries
   * have to be asked for on their own.
   *
   * Mutates `records` in place — the caller has already settled what it read,
   * and these belong to the same node. Rows already present are not fetched
   * twice, and a failure here leaves the run as it was: the custom prices
   * will be refused, which is what happened before this existed.
   *
   * A run that keeps selling models takes, of a product's standard prices,
   * the ones of the selling models its custom prices are sold under: that is
   * the standard price each needs. A real org held two per product — the
   * price from before selling models, deactivated, and the one-time one.
   *
   * In an org with several currencies it takes the ones of the currencies
   * its custom prices are in. A book prices a product once per currency the
   * org holds, and taken by product, a line in euros brought the product's
   * standard prices in every other currency too, which no price the clone
   * writes needs.
   */
  private async addStandardPricebookEntries(
    node: ForgeGraphNode,
    state: ExecutionState,
    records: Record<string, unknown>[],
    fieldInfos: FieldInfo[],
  ): Promise<void> {
    const standardId = state.standardPricebookId;
    if (!standardId) return;
    const pairOf = (row: Record<string, unknown>): string =>
      standardPairOf(row, state.sellingModels);
    const productIds = new Set<string>();
    const pricedPairs = new Set<string>();
    const seen = new Set<string>();
    for (const record of records) {
      const id = record['Id'];
      if (typeof id === 'string') seen.add(id);
      if (record[PRICEBOOK_ENTRY_BOOK_FIELD] === standardId) continue;
      const productId = record[PRICEBOOK_ENTRY_PRODUCT_FIELD];
      if (typeof productId === 'string' && productId) {
        productIds.add(productId);
        pricedPairs.add(pairOf(record));
      }
    }
    if (productIds.size === 0) return;

    try {
      // The products laid over as many statements as a request URI holds:
      // named in one, six hundred or so make a query longer than the org
      // takes, and not one standard price was read.
      const statements = new ScopedSoqlBuilder().buildJoining({
        objectApiName: node.objectApiName,
        selectFields: fieldsToSelect(fieldInfos, state.config.fieldExclusions[node.objectApiName]),
        split: { field: PRICEBOOK_ENTRY_PRODUCT_FIELD, ids: productIds },
        whole: { field: PRICEBOOK_ENTRY_BOOK_FIELD, ids: new Set([standardId]) },
      });
      let added = 0;
      for (const soql of statements) {
        for (const row of await this.deps.queryRecords(state.sourceOrgId, soql)) {
          const id = row['Id'];
          if (typeof id === 'string' && seen.has(id)) continue;
          if (!pricedPairs.has(pairOf(row))) continue;
          records.push(row);
          noteIdsRead(state, [row]);
          added++;
        }
      }
      if (added > 0) {
        state.onProgress({
          objectName: node.objectApiName,
          status: 'scanning',
          progress: 50,
          message: `Added ${added} standard price book entr${added === 1 ? 'y' : 'ies'} the custom prices depend on`,
        });
      }
    } catch (err) {
      state.errors.push({
        objectApiName: node.objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: '(standard price book entries)',
            messages: [extractErrorMessage(err)],
          },
        ],
      });
    }
  }

  /**
   * Settle the currency each price goes in (`stages/PriceCurrencies.ts`): in
   * the one the records its lines belong to go in, given in `wanted`, and,
   * for a price nothing asks another of read in a currency the target does
   * not hold active, the one the user mapped its currency to when the target
   * holds it, the target's corporate currency otherwise — a price has no
   * record type. On the source's own price of the same product, book — and
   * selling model, when the run keeps them — in that currency, read as the
   * standard prices are for exactly the products and books in hand; at its
   * own amount converted into it where the source holds none, said on the
   * object's line.
   *
   * An org with several currencies prices a product once per currency, and a
   * line takes the price of its record's currency: the platform refuses a
   * line whose price is in another. A price in GBP, which the target lacks,
   * went in the target's corporate currency at the converted amount; but the
   * source holds the product's own price in that currency, and the two
   * written together are one price twice in the book, which the target
   * refuses (`DUPLICATE_VALUE`). A line pointing at a price left out is
   * pointed at the one written in its place (`IdRemapper.alias`), and, as it
   * is written, at the price written in its own record's currency
   * (`pricedInTheirRecordsCurrency`).
   *
   * Mutates `records` in place; a failed read leaves them as they were.
   *
   * @param wanted - For a price lines point at, by its id, the currencies
   *   their records went in; known once those records are written.
   */
  private async pricesInTheCurrencyWritten(
    node: ForgeGraphNode,
    state: ExecutionState,
    records: Record<string, unknown>[],
    fieldInfos: FieldInfo[],
    wanted?: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<void> {
    const prices = await this.priceCurrencyInput(state, records, fieldInfos);
    if (!prices) return;
    const input = { ...prices, ...(wanted ? { wanted } : {}) };

    // The prices of the currencies wanted that are not in hand, read for the
    // products and books of the prices they replace. A run whose gate counted
    // the prices it may read here reads no other (`pricesTheGateCounts`): the
    // gate's count is the most it writes. Read as the prices were written, a
    // price wanted in two currencies wrote 17 records where the gate had
    // counted 13.
    const counted = wanted ? state.pricesTheGateCounted : undefined;
    const asked = pricesToAsk(input).filter((price) => !counted || counted.has(wantedAt(price)));
    const fetched: Record<string, unknown>[] = [];
    const codes = [...new Set(asked.map(({ currency }) => currency))].filter((code) =>
      /^[A-Z]{3}$/.test(code),
    );
    if (codes.length > 0) {
      try {
        const statements = new ScopedSoqlBuilder().buildJoining({
          objectApiName: node.objectApiName,
          selectFields: fieldsToSelect(
            fieldInfos,
            state.config.fieldExclusions[node.objectApiName],
          ),
          split: {
            field: PRICEBOOK_ENTRY_PRODUCT_FIELD,
            ids: new Set(asked.map(({ product }) => product).filter((id) => id !== '')),
          },
          whole: {
            field: PRICEBOOK_ENTRY_BOOK_FIELD,
            ids: new Set(asked.map(({ book }) => book).filter((id) => id !== '')),
          },
          extraWhere: `${PRICEBOOK_ENTRY_CURRENCY_FIELD} IN (${codes.map((c) => `'${c}'`).join(', ')})`,
        });
        for (const soql of statements) {
          fetched.push(...(await this.deps.queryRecords(state.sourceOrgId, soql)));
        }
      } catch (err) {
        state.errors.push({
          objectApiName: node.objectApiName,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(prices in the currency written)',
              messages: [extractErrorMessage(err)],
            },
          ],
        });
        return;
      }
    }

    // A sample writes no price beyond its plan, which took in the ones the
    // prices it holds go as: read past it, a price is left to the conversion.
    const sample = state.sample;
    if (sample?.drawn.has(node.objectApiName)) {
      const planned = fetched.filter((row) =>
        this.inThePlan(sample, node.objectApiName, String(row['Id'])),
      );
      fetched.length = 0;
      fetched.push(...planned);
    }
    const plan = settlePriceCurrencies(
      input,
      counted
        ? fetched.filter((row) =>
            counted.has(
              priceInCurrency(
                priceKeyOf(row, state.sellingModels),
                String(row[PRICEBOOK_ENTRY_CURRENCY_FIELD]),
              ),
            ),
          )
        : fetched,
    );
    const inHand = new Set(records);
    records.length = 0;
    records.push(...plan.rows);
    noteIdsRead(
      state,
      plan.rows.filter((row) => !inHand.has(row)),
    );
    for (const [left, standsFor] of plan.standsFor) {
      state.remapper.alias(left, standsFor);
      state.prices.standsFor.set(left, standsFor);
    }
    // A price that stood for one now left out stands for the one written in
    // its place: the remapper follows one alias, not a chain of them.
    for (const [left, standsFor] of state.prices.standsFor) {
      const now = plan.standsFor.get(standsFor);
      if (now === undefined) continue;
      state.remapper.alias(left, now);
      state.prices.standsFor.set(left, now);
    }
    for (const [id, currency] of plan.convertedInto) state.prices.convertedInto.set(id, currency);
    for (const [at, id] of plan.written) state.prices.written.set(at, id);
    for (const [id, key] of plan.keys) state.prices.keys.set(id, key);
    state.pricesSwappedSaid.push(...plan.said);
    // Said as the prices are read; settled as they are written, they are
    // said on the line their write ends on.
    if (plan.said.length === 0 || wanted) return;
    state.onProgress({
      objectName: node.objectApiName,
      status: 'scanning',
      progress: 50,
      message: describePriceCurrencies(plan.said).join('; '),
    });
  }

  /**
   * What the settling of the prices' currencies reads of the run
   * (`stages/PriceCurrencies.ts`), or nothing when it has none to settle: no
   * standard price book, prices that carry no currency, or an org of one.
   * A price nothing asks another currency of goes in the one the user mapped
   * its own to when the target holds it, the target's corporate currency
   * otherwise — a price has no record type.
   */
  private async priceCurrencyInput(
    state: ExecutionState,
    records: Record<string, unknown>[],
    fieldInfos: readonly FieldInfo[],
  ): Promise<PriceCurrencyInput | undefined> {
    const { standardPricebookId } = state;
    if (!standardPricebookId) return undefined;
    if (!fieldInfos.some((f) => f.name === PRICEBOOK_ENTRY_CURRENCY_FIELD)) return undefined;
    if (!records.some((row) => typeof row[PRICEBOOK_ENTRY_CURRENCY_FIELD] === 'string')) {
      return undefined;
    }
    const currencies = await this.runCurrencies(state);
    if (!currencies) return undefined;
    const { target } = currencies;
    const writtenIn = this.priceCurrencyWrittenIn(state, target);
    return {
      prices: records,
      standardBookId: standardPricebookId,
      sellingModels: state.sellingModels,
      writtenIn,
      active: target.active,
    };
  }

  /**
   * The currency a price read in `code` goes in when nothing asks another of
   * it: the one the user mapped `code` to when the target holds it, the
   * target's corporate currency otherwise — a price has no record type. What
   * the settling of the prices reads (`priceCurrencyInput`), and the drawing
   * of a sample, which takes into its plan the price each one in a currency
   * the target does not hold goes as.
   */
  private priceCurrencyWrittenIn(
    state: ExecutionState,
    target: NonNullable<Awaited<ReturnType<ForgeExecutor['runCurrencies']>>>['target'],
  ): (code: string) => string | undefined {
    return (code) => {
      const probe: Record<string, unknown> = { [PRICEBOOK_ENTRY_CURRENCY_FIELD]: code };
      state.config.decisions.applyToRow(
        PRICEBOOK_ENTRY_OBJECT,
        probe,
        undefined,
        new DecisionTally(),
      );
      const decided = probe[PRICEBOOK_ENTRY_CURRENCY_FIELD];
      if (typeof decided === 'string' && target.active.has(decided)) return decided;
      return replacementCurrency(undefined, target)?.to;
    };
  }

  /**
   * The prices a run that reads every row first may read from the source as
   * it writes its prices (`pricesInTheCurrencyWritten`), counted before its
   * gate: a price in the currency of the record its lines belong to, the
   * source's own beside the one read. Which currency a record goes in is
   * known once it is written, after the gate: so every currency it may go in
   * is counted ({@link currenciesTheirLinesMayWant}), and the write reads no
   * price the gate did not count (`ExecutionState.pricesTheGateCounted`).
   *
   * @returns How many prices the write may add to those in hand, at most.
   */
  private async pricesTheGateCounts(state: ExecutionState): Promise<number> {
    const read = state.preread.get(PRICEBOOK_ENTRY_OBJECT);
    if (!read || !state.readsEverythingFirst) return 0;
    const input = await this.priceCurrencyInput(state, read.records, read.fieldInfos);
    if (!input) return 0;
    const asked = pricesToAsk({
      ...input,
      wanted: this.currenciesTheirLinesMayWant(state, read.records, input.active),
    });
    state.pricesTheGateCounted = new Set(asked.map(wantedAt));
    return asked.length;
  }

  /**
   * For each price in hand lines point at, every currency the records those
   * lines belong to may go in, before they are written: the one they were
   * read in, which a line's is, when the target holds it active and no
   * decision of the run may change it — on their object, or on the one whose
   * currency theirs follows (`CURRENCY_FOLLOWS`, a quote its opportunity's);
   * every currency the target holds active otherwise. What
   * {@link currenciesTheirLinesWant} says once they are written is among them.
   */
  private currenciesTheirLinesMayWant(
    state: ExecutionState,
    prices: readonly Record<string, unknown>[],
    active: ReadonlySet<string>,
  ): Map<string, Set<string>> {
    const inHand = new Set(
      prices.flatMap((row) => (typeof row['Id'] === 'string' ? [row['Id']] : [])),
    );
    const { decisions } = state.config;
    /** Whether the run may write a record of `object` in another currency than it read it in. */
    const mayChange = (object: string): boolean => {
      if (decisions.changesRowsOf(object)) return true;
      if (!followsItsParentsCurrency(object)) return false;
      const parent = state.preread
        .get(object)
        ?.fieldInfos.find((f) => f.name === CURRENCY_FOLLOWS[object])?.referenceTo?.[0];
      return parent === undefined || mayChange(parent);
    };
    const wanted = new Map<string, Set<string>>();
    for (const [line, { record, field: recordField }] of Object.entries(LINES_PRICED)) {
      const changes = mayChange(record);
      for (const row of state.preread.get(line)?.records ?? []) {
        const named = row[LINE_PRICE_FIELD];
        if (typeof named !== 'string' || typeof row[recordField] !== 'string') continue;
        const price = state.prices.standsFor.get(named) ?? named;
        if (!inHand.has(price)) continue;
        const read = row[CURRENCY_FIELD];
        const goes =
          !changes && typeof read === 'string' && active.has(read) ? [read] : [...active];
        const set = wanted.get(price) ?? new Set<string>();
        for (const code of goes) set.add(code);
        wanted.set(price, set);
      }
    }
    return wanted;
  }

  /**
   * For each price in hand lines point at, the currencies the records those
   * lines belong to went in (`LINES_PRICED`): what the price is to be written
   * in. A line whose record the run has not written says nothing.
   */
  private currenciesTheirLinesWant(
    state: ExecutionState,
    prices: readonly Record<string, unknown>[],
  ): Map<string, Set<string>> {
    const inHand = new Set(
      prices.flatMap((row) => (typeof row['Id'] === 'string' ? [row['Id']] : [])),
    );
    const wanted = new Map<string, Set<string>>();
    for (const [line, { field: recordField }] of Object.entries(LINES_PRICED)) {
      for (const row of state.preread.get(line)?.records ?? []) {
        const named = row[LINE_PRICE_FIELD];
        if (typeof named !== 'string') continue;
        const price = state.prices.standsFor.get(named) ?? named;
        if (!inHand.has(price)) continue;
        const goes = this.currencyTheirRecordWentIn(state, row, recordField);
        if (goes === undefined) continue;
        const set = wanted.get(price) ?? new Set<string>();
        set.add(goes);
        wanted.set(price, set);
      }
    }
    return wanted;
  }

  /**
   * The currency the record a line belongs to went in: the one its currency
   * was changed to, or the one it was read in, which is the line's own; nothing
   * when the run has not written it.
   */
  private currencyTheirRecordWentIn(
    state: ExecutionState,
    line: Readonly<Record<string, unknown>>,
    recordField: string,
  ): string | undefined {
    const record = line[recordField];
    if (typeof record !== 'string' || state.remapper.get(record) === undefined) return undefined;
    const changed = state.currencyChangesById.get(record)?.to;
    if (changed !== undefined) return changed;
    const read = line[CURRENCY_FIELD];
    return typeof read === 'string' && read !== '' ? read : undefined;
  }

  /**
   * The lines of `objectApiName`, each pointed at the price written in the
   * currency its record went in, when the run wrote one and the line pointed
   * at another: a price of the same product and book in another currency is
   * refused for the line. Rows that need no change are handed back as they
   * are.
   */
  private pricedInTheirRecordsCurrency(
    state: ExecutionState,
    objectApiName: string,
    rows: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const recordField = LINES_PRICED[objectApiName]?.field;
    if (recordField === undefined || state.prices.written.size === 0) return rows;
    return rows.map((row) => {
      const named = row[LINE_PRICE_FIELD];
      if (typeof named !== 'string') return row;
      const price = state.prices.standsFor.get(named) ?? named;
      const key = state.prices.keys.get(price);
      const goes = key ? this.currencyTheirRecordWentIn(state, row, recordField) : undefined;
      if (key === undefined || goes === undefined) return row;
      const written = state.prices.written.get(priceInCurrency(key, goes));
      if (written === undefined || written === price || written === named) return row;
      if (state.remapper.get(written) === undefined) return row;
      return { ...row, [LINE_PRICE_FIELD]: written };
    });
  }

  /**
   * The key prefix and record types of an object in an org, or `null` when the
   * run has no way to read them. Best effort: a describe of the target that
   * failed has already been reported by the field-set check, and one of the
   * source by the read of the object.
   */
  private async objectInfoOf(
    orgId: string,
    objectApiName: string,
  ): Promise<TargetObjectInfo | null> {
    if (!this.deps.describeObject) return null;
    try {
      return await this.deps.describeObject(orgId, objectApiName);
    } catch {
      return null;
    }
  }

  /**
   * What a run that read every row before writing one shows its gate of an
   * object: the rows it writes, less those the run it retries wrote — linked
   * to, never written again — and none of an object held back whole for a
   * record type closed to the user it writes as, which the write would hold
   * back; what was left out, said beside them.
   *
   * @param mayAdd - The rows the write may read besides them, of the prices
   *   (`pricesTheGateCounts`): counted with them, and said.
   */
  private async toWriteAtTheGate(
    state: ExecutionState,
    objectApiName: string,
    read: PrereadNode,
    mayAdd = 0,
  ): Promise<{
    objectApiName: string;
    rows: readonly Record<string, unknown>[];
    leftOut?: ForgeRowsLeftOut;
    mayAdd?: number;
  }> {
    const rows = read.records.filter((row) => !wasWrittenBefore(state.config, row));
    const writtenBefore = read.records.length - rows.length;
    const uses =
      rows.length > 0 ? await this.heldBackAtTheGate(state, objectApiName, read, rows) : [];
    const heldBack = uses.length > 0;
    const leftOut: ForgeRowsLeftOut = {
      ...(writtenBefore > 0 ? { writtenBefore } : {}),
      ...(heldBack ? heldForTheirTypes(uses, rows.length) : {}),
    };
    return {
      objectApiName,
      rows: heldBack ? [] : rows,
      ...(Object.keys(leftOut).length > 0 ? { leftOut } : {}),
      ...(mayAdd > 0 && !heldBack ? { mayAdd } : {}),
    };
  }

  /**
   * The objects the gate is shown, less the rows the platform writes itself
   * with a record the run creates, said beside them (`leftOut.byThePlatform`):
   * the owner's member and split of each opportunity, as a simulation links
   * them (`opportunityTeamOf`); the contact of a person account the target
   * takes as one. The write links each to what the platform wrote, and sends
   * none of them: one whose opportunity or account is refused is held back
   * with it. Counted, the gate of one opportunity's clone said 5 records
   * where the run wrote 3, and held the run to --max-total and the target's
   * storage for 2 it never sent, its dry run included.
   *
   * The task of an email stays counted, though the platform writes it as it
   * takes the email: an email refused, or written related to nothing for its
   * record refused, gets no task of the platform's, and the run sends the
   * task itself. Left out, the gate held a run to fewer records than it then
   * wrote.
   */
  private async withoutWhatThePlatformWrites(
    state: ExecutionState,
    objects: Array<ForgeWriteBoundary['objects'][number]>,
  ): Promise<Array<ForgeWriteBoundary['objects'][number]>> {
    const rowsOf = (objectApiName: string): readonly Record<string, unknown>[] =>
      objects.find((object) => object.objectApiName === objectApiName)?.rows ?? [];
    const platform = new Map<string, ReadonlySet<Record<string, unknown>>>();
    const opportunities = new Set(rowsOf('Opportunity').map((row) => String(row['Id'])));
    for (const object of objects) {
      if (!isOpportunityTeamObject(object.objectApiName) || object.rows.length === 0) continue;
      if (opportunities.size === 0) break;
      platform.set(
        object.objectApiName,
        await this.teamThePlatformWrites(state, object.objectApiName, object.rows, opportunities),
      );
    }
    const contacts = await this.personContactsThePlatformWrites(
      state,
      rowsOf(ACCOUNT),
      rowsOf(CONTACT),
    );
    if (contacts.size > 0) platform.set(CONTACT, contacts);
    const roles = await this.rolesThePlatformWritesOfTheRead(
      state,
      rowsOf(OPPORTUNITY_OBJECT),
      rowsOf(CONTACT),
      rowsOf(OPPORTUNITY_CONTACT_ROLE),
    );
    const writtenBefore = await this.rolesOfOpportunitiesWrittenBefore(
      state,
      rowsOf(OPPORTUNITY_CONTACT_ROLE).filter((row) => !roles.has(row)),
    );
    const linked = new Set([...roles, ...writtenBefore.linked]);
    if (linked.size > 0) platform.set(OPPORTUNITY_CONTACT_ROLE, linked);
    return objects.map((object) => {
      const itsOwn = platform.get(object.objectApiName);
      const before =
        object.objectApiName === OPPORTUNITY_CONTACT_ROLE && writtenBefore.mayBe > 0
          ? { mayBeByThePlatform: { rows: writtenBefore.mayBe, before: true as const } }
          : {};
      if (!itsOwn || itsOwn.size === 0) return { ...object, ...before };
      return {
        ...object,
        rows: object.rows.filter((row) => !itsOwn.has(row)),
        leftOut: { ...object.leftOut, byThePlatform: itsOwn.size },
        ...before,
      };
    });
  }

  /**
   * The objects the gate is shown, less the rows holding, in a unique field of
   * the target, a value the target holds already, said beside them
   * (`leftOut.linkedByValue`): the target refuses their insert and names its
   * record, and the write links each to it, creating none — as a simulation
   * links them (`uniqueValueGaps`). Counted, the dry run of a contact's clone
   * said `write gate: 3 record(s)` and then that one of them would be linked,
   * where its run inserted 2; and an environment held the run to the gate's
   * count, its dry run's included, so both gates leave them out alike.
   *
   * Left out only where the gate can tell, never counting fewer than the run
   * writes: the value as the write sends it is the value read, the field
   * written under its own name, neither renamed, excluded, read masked,
   * anonymized, neutralized as a contact point, cut by a decision nor only a
   * person account's; and it equals one the target holds as the target
   * compares them, as the simulation compares them (`uniqueValueKey`): in
   * any case where the target's describe says the field ignores case, as
   * written where it tells case apart or does not say. Every row of a field
   * the target would not answer of stays counted: the run then writes no
   * more than the gate said. An external id an upsert matches by is no
   * collision.
   */
  private async withoutWhatTheTargetHoldsByValue(
    state: ExecutionState,
    objects: Array<ForgeWriteBoundary['objects'][number]>,
  ): Promise<Array<ForgeWriteBoundary['objects'][number]>> {
    const { config } = state;
    const out: Array<ForgeWriteBoundary['objects'][number]> = [];
    for (const object of objects) {
      const { objectApiName, rows } = object;
      const read = state.preread.get(objectApiName);
      if (rows.length === 0 || object.counted || !read) {
        out.push(object);
        continue;
      }
      const sets = await (read.targetSetsPending ??
        settledTargetFieldSets(this.deps.describeFields, state.targetOrgId, objectApiName));
      if (!sets.ok) {
        out.push(object);
        continue;
      }
      const creatable = intersect(read.createableSet, sets.sets.creatable);
      const excluded = new Set(config.fieldExclusions[objectApiName] ?? []);
      const rename = config.fieldMappings[objectApiName] ?? {};
      const renamedTo = new Set(Object.values(rename));
      const masked = new Set(
        await state.maskedSourceFields(objectApiName).catch((): string[] => []),
      );
      const anonymization = config.anonymization;
      const anonymized = new Set(
        state.anonymize && anonymization
          ? this.personalFieldsWritten(state, anonymization, objectApiName, read.fieldInfos)
          : [],
      );
      const neutralized = new Set(
        state.contactPoints ? contactPointFieldsOf(read.fieldInfos).map(({ name }) => name) : [],
      );
      const cut = config.decisions.truncatedFieldsOf(objectApiName);
      const sentAsRead = sets.sets.fields.filter(
        ({ name, unique, externalId }) =>
          unique === true &&
          creatable.has(name) &&
          !(config.upsertMode === 'auto' && externalId === true) &&
          !excluded.has(name) &&
          rename[name] === undefined &&
          !renamedTo.has(name) &&
          !masked.has(name) &&
          !anonymized.has(name) &&
          !neutralized.has(name) &&
          !cut.has(name) &&
          !(objectApiName === ACCOUNT && name.endsWith('__pc')),
      );
      /** Of the rows, those linked, each under the first field that links it. */
      const linked = new Map<Record<string, unknown>, string>();
      for (const field of sentAsRead) {
        const { name } = field;
        // By the value as the target compares it, as the simulation asks it
        // (`uniqueValueKey`): asked as the first row holding it wrote it.
        const byKey = new Map<string, string>();
        for (const row of rows) {
          const value = row[name];
          if (typeof value !== 'string' || value === '' || CONTROL_CHARACTER.test(value)) continue;
          const key = uniqueValueKey(field, value);
          if (!byKey.has(key)) byKey.set(key, value);
        }
        const values = [...byKey.values()];
        if (values.length === 0) continue;
        const held = new Set<string>();
        try {
          const objectName = assertSoqlIdentifier(objectApiName);
          const column = assertSoqlIdentifier(name);
          for (const list of idLists(values, UNIQUE_VALUES_PER_REQUEST)) {
            const found = await this.deps.queryRecords(
              state.targetOrgId,
              `SELECT ${column} FROM ${objectName} WHERE ${column} IN (${list})`,
            );
            for (const row of found) {
              const value = row[name];
              if (typeof value === 'string') held.add(uniqueValueKey(field, value));
            }
          }
        } catch {
          continue;
        }
        for (const row of rows) {
          const value = row[name];
          if (
            typeof value === 'string' &&
            held.has(uniqueValueKey(field, value)) &&
            !linked.has(row)
          ) {
            linked.set(row, name);
          }
        }
      }
      if (linked.size === 0) {
        out.push(object);
        continue;
      }
      out.push({
        ...object,
        rows: rows.filter((row) => !linked.has(row)),
        leftOut: {
          ...object.leftOut,
          linkedByValue: { rows: linked.size, fields: [...new Set(linked.values())] },
        },
      });
    }
    return out;
  }

  /**
   * Of the contact roles a gate counts, those of an opportunity the run it
   * retries or takes up wrote that the platform wrote then, which the write
   * looks up in the target and links (`linkTheRolesThePlatformWrote`): the
   * primary role, with a contact, of each such opportunity, found in the
   * target under that opportunity, of that contact, as the write finds it.
   * The opportunity is there: the target says whether its role is, before
   * anything is written. Counted, a resumed clone's gate said a role to
   * write — "up to 1 … the platform may have written" — that the resume
   * linked. One whose contact the run has not in the target, or all of them
   * when the target would not answer, may be the platform's: counted in, and
   * said (`mayBe`).
   */
  private async rolesOfOpportunitiesWrittenBefore(
    state: ExecutionState,
    roles: readonly Record<string, unknown>[],
  ): Promise<{ linked: ReadonlySet<Record<string, unknown>>; mayBe: number }> {
    const { config } = state;
    const none = { linked: new Set<Record<string, unknown>>(), mayBe: 0 };
    if (config.writtenBefore.size === 0) return none;
    const key = (id: string): string => id.slice(0, 15);
    /** The contact each such opportunity went in with, as its primary role sends it. */
    const sentWith = new Map<string, string>();
    for (const role of roles) {
      const opportunity = role['OpportunityId'];
      const contact = role[CONTACT_FIELD];
      if (typeof opportunity !== 'string' || typeof contact !== 'string' || contact === '') {
        continue;
      }
      if (isPrimaryRole(role) && config.writtenBefore.has(opportunity)) {
        sentWith.set(key(opportunity), contact);
      }
    }
    if (sentWith.size === 0) return none;
    const chosen = rolesThePlatformWrites(roles, (opportunity) => sentWith.get(key(opportunity)));
    // Paired in the target's ids, as the write pairs them.
    const inTheTarget = (id: unknown): string | undefined =>
      typeof id === 'string' && id !== ''
        ? (config.writtenBefore.get(id) ?? state.remapper.get(id))
        : undefined;
    const paired = new Map<number, { opportunity: string; contact: string }>();
    for (const index of chosen) {
      const opportunity = inTheTarget(roles[index]['OpportunityId']);
      const contact = inTheTarget(roles[index][CONTACT_FIELD]);
      if (opportunity !== undefined && contact !== undefined) {
        paired.set(index, { opportunity, contact });
      }
    }
    if (paired.size === 0) return { ...none, mayBe: chosen.length };
    try {
      const held = await contactRolesOf(
        (soql) => this.deps.queryRecords(state.targetOrgId, soql),
        [...new Set([...paired.values()].map(({ opportunity }) => opportunity))],
      );
      // One whose opportunity holds several made with it goes in as read: counted.
      const { found } = platformRolesOf(paired, held);
      return {
        linked: new Set([...found.keys()].map((index) => roles[index])),
        mayBe: chosen.length - paired.size,
      };
    } catch {
      return { ...none, mayBe: chosen.length };
    }
  }

  /**
   * Of the contact roles a run read page by page counts, those the platform
   * writes itself as it takes an opportunity the run creates, for the
   * contact it goes in with (`rolesThePlatformWrites`), told before a page
   * is read, as a run read whole tells them of its rows
   * (`rolesThePlatformWritesOfTheRead`): read in one statement of the roles'
   * table under the run's filter, each with its opportunity's `ContactId`,
   * of an opportunity among the run's and a contact among those it writes
   * before it, under their own filters. The write links each it finds
   * (`linkTheRolesThePlatformWrote`). Counted in, the gate of a run of whole
   * tables said "up to 1" of a role it counted to write, which the run linked.
   *
   * Undefined where it cannot tell, and the gate says how many there may be:
   * a table the run reads part of, more roles than one page of the read
   * brings ({@link ROLES_TOLD_AT_THE_GATE}), a field of the opportunity the
   * run does not send, a describe or a read that failed. An opportunity a
   * run before it wrote is no opportunity it creates: its role is told when
   * its turn comes.
   */
  private async rolesThePlatformWritesOfTheTables(
    state: ExecutionState,
    runOrder: readonly ForgeGraphNode[],
    objects: ReadonlyArray<{ objectApiName: string }>,
    readInPart: ReadonlySet<string>,
  ): Promise<number | undefined> {
    const { config } = state;
    const written = new Set(objects.map((object) => object.objectApiName));
    if (!written.has(OPPORTUNITY_OBJECT)) return 0;
    if (
      (config.fieldExclusions[OPPORTUNITY_OBJECT] ?? []).includes(CONTACT_FIELD) ||
      config.fieldMappings[OPPORTUNITY_OBJECT]?.[CONTACT_FIELD] !== undefined
    ) {
      return 0;
    }
    const tables = [OPPORTUNITY_OBJECT, OPPORTUNITY_CONTACT_ROLE, CONTACT];
    if (tables.some((object) => readInPart.has(object))) return undefined;
    const at = (object: string): number =>
      runOrder.findIndex((node) => node.objectApiName === object);
    const contactsInTheRun = written.has(CONTACT) && at(CONTACT) < at(OPPORTUNITY_OBJECT);
    try {
      const source = await this.deps.describeFields(state.sourceOrgId, OPPORTUNITY_OBJECT);
      if (!source.some((field) => field.name === CONTACT_FIELD && field.createable)) return 0;
      const target = await describeTargetFieldSets(
        this.deps.describeFields,
        state.targetOrgId,
        OPPORTUNITY_OBJECT,
      );
      if (!target.creatable.has(CONTACT_FIELD)) return 0;
      const filterOf = (object: string): string | undefined => config.objectSoqlFilters?.[object];
      const resumed = config.stream?.resumeAfter.get(OPPORTUNITY_CONTACT_ROLE);
      const opportunityFilter = filterOf(OPPORTUNITY_OBJECT);
      const contactFilter = filterOf(CONTACT);
      const terms = [
        ...(filterOf(OPPORTUNITY_CONTACT_ROLE) ? [`(${filterOf(OPPORTUNITY_CONTACT_ROLE)})`] : []),
        `Opportunity.${CONTACT_FIELD} != null`,
        ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
        ...(opportunityFilter
          ? [`OpportunityId IN (SELECT Id FROM ${OPPORTUNITY_OBJECT} WHERE (${opportunityFilter}))`]
          : []),
        ...(contactsInTheRun && contactFilter
          ? [`${CONTACT_FIELD} IN (SELECT Id FROM ${CONTACT} WHERE (${contactFilter}))`]
          : []),
      ];
      const rows = await this.deps.queryRecords(
        state.sourceOrgId,
        `SELECT Id, OpportunityId, ${CONTACT_FIELD}, IsPrimary, Opportunity.${CONTACT_FIELD} ` +
          `FROM ${OPPORTUNITY_CONTACT_ROLE} WHERE ${terms.join(' AND ')} ` +
          `ORDER BY Id LIMIT ${ROLES_TOLD_AT_THE_GATE + 1}`,
      );
      if (rows.length > ROLES_TOLD_AT_THE_GATE) return undefined;
      const inTheTarget = (contact: string): boolean =>
        contactsInTheRun ||
        config.writtenBefore.has(contact) ||
        state.remapper.get(contact) !== undefined;
      const contactOf = (row: Record<string, unknown>): string | undefined => {
        const opportunity = row['Opportunity'];
        const contact =
          opportunity !== null && typeof opportunity === 'object'
            ? (opportunity as Record<string, unknown>)[CONTACT_FIELD]
            : undefined;
        return typeof contact === 'string' && contact !== '' ? contact : undefined;
      };
      /** The contact each opportunity the run creates goes in with, by the opportunity's id. */
      const sentWith = new Map<string, string>();
      for (const row of rows) {
        const opportunity = row['OpportunityId'];
        const contact = contactOf(row);
        if (typeof opportunity !== 'string' || contact === undefined) continue;
        if (config.writtenBefore.has(opportunity) || !inTheTarget(contact)) continue;
        sentWith.set(opportunity.slice(0, 15), contact);
      }
      return rolesThePlatformWrites(rows, (opportunity) => sentWith.get(opportunity.slice(0, 15)))
        .length;
    } catch {
      return undefined;
    }
  }

  /**
   * Of the contact roles a run read page by page counts, those the platform
   * may write itself as it takes the opportunities the run creates, at most:
   * one an opportunity, where the run writes its `ContactId`. Which they are
   * is known once the pages are read, which the gate is shown before: the
   * write links each it finds (`linkTheRolesThePlatformWrote`), and the gate
   * says how many may be.
   */
  private rolesThePlatformMayWriteOfTheCounts(
    state: ExecutionState,
    roles: number,
    opportunities: number,
  ): number {
    const { config } = state;
    if (
      (config.fieldExclusions[OPPORTUNITY_OBJECT] ?? []).includes(CONTACT_FIELD) ||
      config.fieldMappings[OPPORTUNITY_OBJECT]?.[CONTACT_FIELD] !== undefined
    ) {
      return 0;
    }
    return Math.min(roles, opportunities);
  }

  /**
   * Of the contact roles read, those the platform writes itself as it takes
   * an opportunity the run creates, for the contact the opportunity goes in
   * with (`rolesThePlatformWrites`), told before anything is written: of an
   * opportunity among `opportunities` the run it retries did not write, whose
   * `ContactId` names a contact among `contacts` or one the run has in the
   * target already, where the run writes that field — the target lets its
   * user create it, and the user's choices leave it in. The write links each
   * to the platform's (`linkTheRolesThePlatformWrote`). Not told — the
   * target's fields unread, or a contact the run may yet match in the target —
   * a role is counted, as the write may send it.
   */
  private async rolesThePlatformWritesOfTheRead(
    state: ExecutionState,
    opportunities: readonly Record<string, unknown>[],
    contacts: readonly Record<string, unknown>[],
    roles: readonly Record<string, unknown>[],
  ): Promise<ReadonlySet<Record<string, unknown>>> {
    if (roles.length === 0 || opportunities.length === 0) return new Set();
    const { config, remapper } = state;
    if (
      (config.fieldExclusions[OPPORTUNITY_OBJECT] ?? []).includes(CONTACT_FIELD) ||
      config.fieldMappings[OPPORTUNITY_OBJECT]?.[CONTACT_FIELD] !== undefined
    ) {
      return new Set();
    }
    const read = state.preread.get(OPPORTUNITY_OBJECT);
    if (!read?.createableSet.has(CONTACT_FIELD)) return new Set();
    const sets = await (read.targetSetsPending ??
      settledTargetFieldSets(this.deps.describeFields, state.targetOrgId, OPPORTUNITY_OBJECT));
    if (!sets.ok || !sets.sets.creatable.has(CONTACT_FIELD)) return new Set();
    const key = (id: string): string => id.slice(0, 15);
    const written = new Set(contacts.map((row) => key(String(row['Id']))));
    /** The contact each opportunity goes in with, by the opportunity's source id. */
    const contactOf = new Map<string, string>();
    for (const row of opportunities) {
      const id = row['Id'];
      const contact = row[CONTACT_FIELD];
      if (typeof id !== 'string' || typeof contact !== 'string' || contact === '') continue;
      if (wasWrittenBefore(config, row)) continue;
      if (!written.has(key(contact)) && remapper.get(contact) === undefined) continue;
      contactOf.set(key(id), contact);
    }
    if (contactOf.size === 0) return new Set();
    return new Set(
      rolesThePlatformWrites(roles, (opportunity) => contactOf.get(key(opportunity))).map(
        (index) => roles[index],
      ),
    );
  }

  /**
   * Of the rows of an opportunity's team the gate is shown, those the platform
   * writes with an opportunity the run creates: the owner's member, and the
   * owner's split of each type held to 100 %, the owner being the one an owner
   * mapping gives or the user the run writes as. Asked as a simulation asks
   * (`opportunityTeamOf`), which writes no opportunity: the target holds none
   * of them yet.
   *
   * @param opportunities - The source ids of the opportunities the run creates.
   */
  private async teamThePlatformWrites(
    state: ExecutionState,
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    opportunities: ReadonlySet<string>,
  ): Promise<ReadonlySet<Record<string, unknown>>> {
    const { config } = state;
    const defaultUser = config.decisions.defaultOf(objectApiName, TEAM_USER_FIELD[objectApiName]);
    const runningUser = await this.writesAs(state);
    try {
      // Under `same`, the members' users found the same in the target first.
      await state.sameOwners?.learn(
        ownersNamed(rows, [{ name: TEAM_USER_FIELD[objectApiName], referenceTo: ['User'] }]),
      );
      const team = await opportunityTeamOf(objectApiName, rows, {
        source: (soql) => this.deps.queryRecords(state.sourceOrgId, soql),
        target: (soql) => this.deps.queryRecords(state.targetOrgId, soql),
        targetIdOf: (sourceId) => (opportunities.has(sourceId) ? sourceId : undefined),
        mappedUser: (sourceUserId) => this.mappedUser(state, sourceUserId),
        ...(defaultUser !== undefined ? { defaultUser } : {}),
        written: [],
        simulated: {
          // An owner no mapping gives and the target would not name is still
          // the owner of the rows of the source's owner.
          ownerOf: (sourceOwnerId) =>
            this.mappedOwner(state, OPPORTUNITY_OBJECT, sourceOwnerId) ??
            runningUser ??
            `${USER_PREFIX}gate`,
          idFor: () => '',
        },
      });
      return new Set(team.linked.keys());
    } catch {
      // Not asked, the rows are counted, as the write may yet send them.
      return new Set();
    }
  }

  /**
   * Of the contacts the gate is shown, those of person accounts the platform
   * writes with the account: never sent, as a dry run says them
   * (`writtenWithTheirAccountOnADryRun`) — save those the target takes as
   * business accounts' (`takenAsBusinessAccounts`), or the target has no
   * person accounts, which go as any contact.
   */
  private async personContactsThePlatformWrites(
    state: ExecutionState,
    accounts: readonly Record<string, unknown>[],
    contacts: readonly Record<string, unknown>[],
  ): Promise<ReadonlySet<Record<string, unknown>>> {
    const persons = contacts.filter(
      (row) => isPersonAccountRow(row) && !state.contactsOnTheirOwn.has(String(row['Id'])),
    );
    if (persons.length === 0) return new Set();
    if ((await this.personAccountsInTarget(state)) === false) return new Set();
    const createable = state.preread.get(ACCOUNT)?.createableSet ?? new Set<string>();
    const recordTypeWritten =
      createable.has('RecordTypeId') &&
      !(state.config.fieldExclusions[ACCOUNT] ?? []).includes('RecordTypeId') &&
      state.config.fieldMappings[ACCOUNT]?.['RecordTypeId'] === undefined;
    const business = new Set(
      [...(await this.takenAsBusinessAccounts(state, accounts, recordTypeWritten))].map((row) =>
        String(row[PERSON_CONTACT_FIELD]),
      ),
    );
    return new Set(persons.filter((row) => !business.has(String(row['Id']))));
  }

  /**
   * The record types for which the write will hold `rows` of an object back
   * whole — closed to the user the run writes as, or none of the target's —
   * none when it writes them: asked of the target as the write asks it.
   */
  private async heldBackAtTheGate(
    state: ExecutionState,
    objectApiName: string,
    read: PrereadNode,
    rows: Record<string, unknown>[],
  ): Promise<UnavailableRecordTypeUse[]> {
    const node = state.graph.nodes.find((n) => n.objectApiName === objectApiName);
    if (!node) return [];
    const target = await this.objectInfoOf(state.targetOrgId, objectApiName);
    if (!target || target.recordTypes.length === 0) return [];
    const mapped = state.recordTypeMapper !== null && state.config.recordTypeMappings !== undefined;
    if (!mapped && !target.recordTypes.some((type) => !type.available && !type.master)) return [];
    const sets = await (read.targetSetsPending ??
      settledTargetFieldSets(this.deps.describeFields, state.targetOrgId, objectApiName));
    const creatable = sets.ok
      ? intersect(read.createableSet, sets.sets.creatable)
      : read.createableSet;
    return this.recordTypesHeldBack(node, rows, target, creatable, state);
  }

  /**
   * The record types among those the node's records will be sent with that
   * the running user may not use in the target org, and those the target has
   * none of (`typesTheTargetLacks`): sent with the source's id, each of their
   * records was refused, `INVALID_CROSS_REFERENCE_KEY: Record Type ID: this
   * ID value isn't valid for the user`.
   *
   * Read from the values as they will be sent — translated by the record
   * type mapping — and only when `RecordTypeId` is sent at all: a field
   * neither org lets the user write is dropped, and excluding or renaming it
   * is how a user hands the choice to the platform, which then gives the
   * running user's default.
   */
  private async recordTypesHeldBack(
    node: ForgeGraphNode,
    records: Record<string, unknown>[],
    target: TargetObjectInfo | null,
    creatable: ReadonlySet<string>,
    state: ExecutionState,
  ): Promise<UnavailableRecordTypeUse[]> {
    const { config } = state;
    if (!target || target.recordTypes.length === 0) return [];
    if (!creatable.has('RecordTypeId')) return [];
    if ((config.fieldExclusions[node.objectApiName] ?? []).includes('RecordTypeId')) return [];
    if (config.fieldMappings[node.objectApiName]?.['RecordTypeId']) return [];
    // A row a decision sends to the object's default goes without one.
    let sent: Record<string, unknown>[] = records.map((r) => ({
      RecordTypeId:
        config.recordTypeDecisions.get(String(r['RecordTypeId']))?.to === null
          ? undefined
          : r['RecordTypeId'],
    }));
    if (state.recordTypeMapper && config.recordTypeMappings) {
      sent = state.recordTypeMapper.apply(sent, config.recordTypeMappings);
    }
    const asSent = new Map<string, number>();
    for (const row of sent) {
      const type = row['RecordTypeId'];
      if (typeof type === 'string') asSent.set(type, (asSent.get(type) ?? 0) + 1);
    }
    return [
      ...findUnavailableRecordTypes(node.objectApiName, sent, target.recordTypes),
      ...(await this.typesTheTargetLacks(state, node.objectApiName, asSent, target)),
    ];
  }

  /**
   * Owe `updates` to the second pass: to the journal when the run keeps it
   * there. A run that keeps a journal and fills in its lookups from memory,
   * node by node, owes them to the journal as well: stopped before it filled
   * them all in, its records were linked to by the run that took it up, and
   * the lookups they owed left empty for good.
   */
  private oweToTheSecondPass(state: ExecutionState, owed: readonly PendingFkUpdate[]): void {
    const updates = this.withoutSyncedQuotes(state, owed);
    if (state.secondPassInStore && state.store) {
      for (const update of updates) state.store.owe(update);
      return;
    }
    if (state.store) for (const update of updates) state.store.owe(update);
    state.pendingFkUpdates.push(...updates);
  }

  /**
   * `updates`, but for the quote an opportunity syncs with, in a clone of the
   * whole org: counted, and said once the run ends (`saySyncedQuotesLeft`).
   * Filled in, the target starts the sync at once, and writes the quote's
   * lines over the opportunity's products — products the run copied and
   * keeps in its journal, deleted and written again by the platform, out of
   * reach of a removal of the run. How a clone of records fills it in
   * (`syncedQuoteWriteEdges`, `takeTheSyncCopies`) rests on their write
   * order, which a clone of the whole org, read and written a window at a
   * time, does not keep. Any other run fills it in as before.
   */
  private withoutSyncedQuotes(
    state: ExecutionState,
    updates: readonly PendingFkUpdate[],
  ): readonly PendingFkUpdate[] {
    const kept = updates.filter((update) => !leavesTheSyncedQuote(state, update));
    state.syncedQuotesLeft += updates.length - kept.length;
    return kept.length === updates.length ? updates : kept;
  }

  /**
   * Say, once, the synced quotes a clone of the whole org left empty: see
   * `withoutSyncedQuotes`. Not a failure: the opportunities are written, and
   * a sync started in the target by hand fills them in.
   */
  private saySyncedQuotesLeft(state: ExecutionState): void {
    const left = state.syncedQuotesLeft;
    if (left === 0) return;
    state.syncedQuotesLeft = 0;
    state.errors.push({
      objectApiName: OPPORTUNITY_OBJECT,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: `(${OPPORTUNITY_OBJECT}.${SYNCED_QUOTE_FIELD})`,
          messages: [
            `Left empty on ${left} opportunit${left === 1 ? 'y' : 'ies'}: filled in, the ` +
              "target syncs the quote at once and writes its lines over the opportunity's " +
              'products the run copied. Start the sync in the target to fill it in.',
          ],
        },
      ],
    });
  }

  /**
   * What a run that fills in its lookups from memory tells its journal of
   * each update the target took (`CycleFkPatchInput.onPatched`); nothing for
   * a run without a journal, or one whose second pass reads the journal.
   */
  private patchedInTheJournal(state: ExecutionState): CycleFkPatchInput['onPatched'] {
    const { store } = state;
    if (!store || state.secondPassInStore) return undefined;
    return marksIn(store);
  }

  /** What updates the run's own records, each read first where it needs to be; one a run. */
  private ownRecords(state: ExecutionState): OwnRecords {
    return (state.own ??= ownRecordsOfTheRun(this.deps, state));
  }

  /** The target, as what looks at the statuses of its records asks it. */
  private statusOrg(state: ExecutionState): StatusOrg {
    return {
      queryRecords: this.deps.queryRecords,
      updateRecords: this.deps.updateRecords,
      lifecycleOf: (objectApiName) => this.lifecycleOf(state, objectApiName),
      oweStatus: (owed) => this.oweStatus(state, owed.objectApiName, owed.id, owed.status),
      stopped: () => this.isAborted,
      targetGone: () => this.target.gone,
      toFill: this.ownRecords(state).org,
    };
  }

  /** Owe a record written as a draft its status: to the journal when the run keeps one. */
  private oweStatus(
    state: ExecutionState,
    objectApiName: string,
    id: string,
    status: string,
  ): void {
    if (state.store) state.store.oweStatus(objectApiName, id, status);
    else state.deferredStatuses.push({ objectApiName, id, status });
  }

  /**
   * Add to the run what the calls of one node did: the rows created, updated,
   * linked and refused, the lookups owed to the second pass, the rows the
   * target already held, the fields left out of the rows written again, and
   * the refusals with their samples.
   */
  private countWrites(
    state: ExecutionState,
    objectApiName: string,
    written: BatchWriteResult,
  ): void {
    // A simulation creates nothing: what it would have, under its own name.
    if (state.simulated) state.wouldInsertCount += written.successCount;
    else state.successCount += written.successCount;
    state.updatedCount += written.updatedCount;
    if (written.mayHaveBeenWritten && written.mayHaveBeenWritten.length > 0) {
      state.mayHaveBeenWritten.set(objectApiName, [
        ...(state.mayHaveBeenWritten.get(objectApiName) ?? []),
        ...written.mayHaveBeenWritten,
      ]);
    }
    if (written.cutShort) noteCutShort(state, objectApiName);
    state.linkedCount += written.linkedExistingCount;
    state.linkedToCreatedCount += written.linkedToCreatedCount ?? 0;
    state.failedCount += written.failureCount;
    this.oweToTheSecondPass(state, written.pendingFkUpdates);
    if (written.writtenWithoutFields) {
      this.countWrittenWithoutFields(state, objectApiName, written.writtenWithoutFields);
    }
    for (const { field, recordId } of written.leftEmptyByFilter ?? []) {
      this.noteLeftEmptyByFilter(state, objectApiName, field, recordId);
    }
    for (const sourceId of written.withTheirRecord ?? []) keepWithTheirRecord(state, sourceId);
    // What the platform wrote with the run's records is among what the run
    // linked, never among what the target held before it: a contact's direct
    // relation and the relation of an event's who, listed with them, read as
    // records the target had refused, of a run that sent it none.
    const byThePlatform = Math.min(
      written.linkedExistingCount,
      written.writtenByThePlatformCount ?? 0,
    );
    countWrittenByThePlatform(state, objectApiName, byThePlatform);
    const linkedHeld = written.linkedExistingCount - byThePlatform;
    if (linkedHeld > 0 || written.unidentifiedExistingCount > 0) {
      state.existingRecords.push({
        objectApiName,
        linked: linkedHeld,
        ...(written.linkedToCreatedCount ? { linkedToCreated: written.linkedToCreatedCount } : {}),
        unidentified: written.unidentifiedExistingCount,
      });
    }
    if (written.failureCount > 0) {
      state.errors.push({
        objectApiName,
        stage: 'insert',
        failedCount: written.failureCount,
        attemptedCount:
          written.successCount +
          written.updatedCount +
          written.linkedExistingCount +
          written.failureCount,
        samples: written.errorSamples,
        ...written.neverSent,
      });
    }
  }

  /**
   * Count, for the run's result, rows of an object written without the fields
   * the target refused them on: the node's own, and a parent copied from
   * outside the graph (`OrphanExpander`).
   */
  private countWrittenWithoutFields(
    state: ExecutionState,
    objectApiName: string,
    written: WrittenWithoutFields,
  ): void {
    state.writtenWithoutFields.set(
      objectApiName,
      addWrittenWithoutFields(state.writtenWithoutFields.get(objectApiName), written),
    );
  }

  /**
   * What a second pass tells the run of the lookups the target refused it:
   * those a lookup filter left empty, and the account of a contact, whose
   * relations not written yet are held back. Of those someone set since, which
   * stay, the notes the run ends with, and what the journal keeps. And why the
   * record a lookup left empty names was not written. With them, the target
   * the pass reads before each call.
   */
  private toldOfRefusedLookups(
    state: ExecutionState,
  ): Pick<
    CycleFkPatchInput,
    'onRefusedByFilter' | 'onRefused' | 'leftOut' | 'target' | 'onSetSince' | 'onLeftAsSet'
  > {
    return {
      ...leftAsSetIn(state.store),
      target: this.ownRecords(state).org,
      onSetSince: (note) => void state.errors.push(note),
      onRefusedByFilter: (...lookup) => this.noteLeftEmptyByFilter(state, ...lookup),
      onRefused: (...lookup) => state.privateContacts.refusedByTheTarget(...lookup),
      leftOut: (owed) => state.notWritten.leftEmptyAt(owed, this.objectPointedAt(state, owed)),
    };
  }

  /**
   * Keep, for a verification of the run, a record whose lookup a lookup filter
   * of the target refused and the run left empty: written again without it,
   * or not filled in by the second pass. See
   * `ExecutionSummary.lookupsLeftEmptyByFilter`.
   *
   * @param recordId - The record, by its id in the target.
   */
  private noteLeftEmptyByFilter(
    state: ExecutionState,
    objectApiName: string,
    field: string,
    recordId: string,
  ): void {
    let fields = state.leftEmptyByFilter.get(objectApiName);
    if (!fields) {
      fields = new Map();
      state.leftEmptyByFilter.set(objectApiName, fields);
    }
    const kept = fields.get(field) ?? { records: 0, ids: [] };
    kept.records++;
    if (kept.ids.length < LEFT_EMPTY_BY_FILTER_KEPT) kept.ids.push(recordId);
    fields.set(field, kept);
  }

  /**
   * Say once, as a note of the object that counts no row, a record type whose
   * picklist values the check could not use: see `RecordTypePicklistReads`.
   * Said so of the node's own rows and of a parent copied from outside the
   * graph alike.
   */
  private sayRecordTypeNote(
    state: ExecutionState,
    objectApiName: string,
    note: RecordTypeReadNote,
  ): void {
    state.errors.push({
      objectApiName,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [recordTypeReadSample(note)],
    });
  }

  /**
   * The owed lookups of rows the run retried wrote whose record this run has
   * now written or found, taken off the list for the pass that patches them.
   * What is left when the run ends names a record it never wrote either: the
   * run retried reported it, and it is not said twice.
   */
  private owedNowWritten(state: ExecutionState): PendingFkUpdate[] {
    if (state.owedToRowsWrittenBefore.length === 0) return [];
    const now: PendingFkUpdate[] = [];
    const still: PendingFkUpdate[] = [];
    for (const owed of state.owedToRowsWrittenBefore) {
      if (state.remapper.get(owed.sourceRefId)) now.push(owed);
      else still.push(owed);
    }
    state.owedToRowsWrittenBefore = still;
    return now;
  }

  /**
   * Of the lookups owed as the second pass begins, say those left empty
   * because the record they point at is not in the clone, and hand back the
   * others: their record is written by now, or the run read it and did not
   * write it, or its object failed or cannot be written — what the pass fills
   * in, or reports as before.
   *
   * A lookup a row may leave empty, at a record no read of the run took — the
   * original policy a policy names, the policy of another asset — was owed to
   * the pass as a cycle's lookup is, and reported as a cycle's lookup that
   * "could not be resolved", counted as failed, in a run that wrote the row
   * and lost nothing. It is no cycle: the record was never in the clone. Said
   * instead once per object, in a note that counts no row: the lookup, the
   * object it points at when the run can tell, and how many rows went in with
   * it empty.
   */
  private async sayLookupsOutsideTheClone(
    state: ExecutionState,
    updates: readonly PendingFkUpdate[],
  ): Promise<PendingFkUpdate[]> {
    const leftEmpty: LeftEmptyLookups = new Map();
    const owed = await this.keepLookupsInTheClone(state, updates, leftEmpty);
    this.sayLeftEmpty(state, leftEmpty);
    return owed;
  }

  /**
   * Of `updates`, the lookups the second pass fills in or reports: see
   * `sayLookupsOutsideTheClone`. Of those at a record outside the clone, one
   * the target holds it for is filled in with it, as the row would have gone
   * with it had its object been read before ({@link owedAsRead}); the others
   * are counted into `leftEmpty`, to be said once every page is through.
   */
  private async keepLookupsInTheClone(
    state: ExecutionState,
    updates: readonly PendingFkUpdate[],
    leftEmpty: LeftEmptyLookups,
  ): Promise<PendingFkUpdate[]> {
    const owed: PendingFkUpdate[] = [];
    const outside: PendingFkUpdate[] = [];
    for (const update of updates) {
      if (state.remapper.get(update.sourceRefId) || state.idsRead.has(update.sourceRefId)) {
        owed.push(update);
        continue;
      }
      const parent = this.objectPointedAt(state, update);
      if (
        parent !== undefined &&
        (state.failedObjects.has(parent) ||
          state.notCreatable.has(parent) ||
          state.notInTarget.has(parent))
      ) {
        owed.push(update);
        continue;
      }
      outside.push(update);
    }
    const asRead = await owedAsRead(outside, {
      keepsIds: state.config.referenceFallback === 'keep',
      lookupOf: (update) => this.lookupOwed(state, update),
      heldOf: async (lookups, rows) => (await this.whatTheTargetHolds(state, lookups, rows)).held,
    });
    for (const update of outside) {
      if (asRead.has(update)) {
        owed.push({ ...update, asRead: true });
        continue;
      }
      const parent = this.objectPointedAt(state, update);
      const groups = leftEmpty.get(update.objectApiName) ?? new Map();
      const key = `${update.fieldName}|${parent ?? ''}`;
      const group = groups.get(key) ?? { field: update.fieldName, parent, count: 0 };
      group.count++;
      groups.set(key, group);
      leftEmpty.set(update.objectApiName, groups);
    }
    return owed;
  }

  /** Say, once per object, the lookups written empty for a record outside the clone. */
  private sayLeftEmpty(state: ExecutionState, leftEmpty: LeftEmptyLookups): void {
    for (const [objectApiName, groups] of leftEmpty) {
      state.errors.push({
        objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [...groups.values()]
          .sort((a, b) => b.count - a.count)
          .map(({ field, parent, count }) => ({
            recordSummary:
              `${parent === undefined ? field : `${field} → ${parent}`} ` +
              `(${count} record${count === 1 ? '' : 's'})`,
            messages: [
              `Written with the lookup empty: the ${parent === undefined ? '' : `${parent} `}` +
                'record it points at is not in the clone.',
            ],
          })),
      });
    }
  }

  /**
   * The second pass of a run that owes it to its journal: every lookup the
   * journal owes — this part's, and those of the parts before it, which
   * stopped before their own pass — read a page at a time, those at a record
   * outside the clone said once at the end, the rest filled in as the pass
   * fills them in from memory. A lookup owed to a row the run retried wrote
   * goes only once its record is written: the run retried said it otherwise.
   * One an earlier part's pass filled in, as its mark says, is not sent again.
   */
  private async secondPassFromTheJournal(
    state: ExecutionState,
  ): Promise<ExecutionObjectError | null> {
    const { store } = state;
    if (!store) return null;
    const pass = new CycleFkPass({
      remapper: state.remapper,
      updateRecords: this.deps.updateRecords,
      targetOrgId: state.targetOrgId,
      enabled: !state.config.dryRun,
      onProgress: state.onProgress,
      stopped: () => this.isAborted,
      targetGone: () => this.target.gone,
      splitting: state.splitting,
      ...this.bulkUpdatesOf(state),
      // Each lookup the target filled in is marked, on disk before the pass
      // sends anything else: a part that takes up a run stopped during the
      // pass sends only those the marks leave.
      onPatched: marksIn(store),
      onAnswered: () => store.flush(),
      ...this.toldOfRefusedLookups(state),
      ...this.secondPassOfTheSample(state),
    });
    const leftEmpty: LeftEmptyLookups = new Map();
    const pageSize = state.config.stream?.secondPassPageSize ?? SECOND_PASS_PAGE;
    const inMemory = state.pendingFkUpdates.splice(0, state.pendingFkUpdates.length);
    /** Filled in already, by an earlier part's pass. */
    const filled = (update: PendingFkUpdate): boolean =>
      store.wasPatched(update.newId, update.fieldName);
    // Which records owe lookups in more than one page, read first: what each
    // owes goes in one update, sent once the last page is through.
    const across = new RecordsOwingAcrossParts();
    for (const update of inMemory) across.note(0, update.newId);
    let part = 1;
    for (const page of store.owedPages(pageSize)) {
      for (const { update } of page) if (!filled(update)) across.note(part, update.newId);
      part++;
    }
    const heldBack = (update: PendingFkUpdate): boolean => across.spans(update.newId);
    const toPass = async (owed: PendingFkUpdate[]): Promise<PendingFkUpdate[]> =>
      this.notFilledInSince(state, await this.keepLookupsInTheClone(state, owed, leftEmpty));
    await pass.patch(await toPass(inMemory), heldBack);
    for (const page of store.owedPages(pageSize)) {
      const owed = page
        .filter(
          ({ update, toRowWrittenBefore }: StoredOwedLookup) =>
            !filled(update) &&
            (!toRowWrittenBefore || state.remapper.get(update.sourceRefId) !== undefined),
        )
        .map(({ update }) => update);
      await pass.patch(await toPass(owed), heldBack);
    }
    await pass.sendHeld();
    this.sayLeftEmpty(state, leftEmpty);
    return pass.finish();
  }

  /** What the last pass takes of the lookups owed: see `withoutThoseFilledInSince`. A dry run asks nothing. */
  private async notFilledInSince(
    state: ExecutionState,
    owed: PendingFkUpdate[],
  ): Promise<PendingFkUpdate[]> {
    if (state.config.dryRun) return owed;
    return withoutThoseFilledInSince(this.targetLookedAt(state), owed, (id) =>
      Boolean(state.remapper.get(id)),
    );
  }

  /** The target, as what looks at the lookups of its records asks it. */
  private targetLookedAt({ targetOrgId }: ExecutionState): LookedAtIn {
    const { queryRecords, queryPages } = this.deps;
    return { queryRecords, ...(queryPages ? { queryPages } : {}), targetOrgId };
  }

  /**
   * The object of the record an owed lookup points at, as the lookup's fields
   * tell it: the one object it can name, or, of several, the one the id's key
   * prefix stands for as far as the run knows it. Nothing when it cannot tell.
   */
  private objectPointedAt(state: ExecutionState, update: PendingFkUpdate): string | undefined {
    const targets = this.lookupOwed(state, update)?.referenceTo ?? [];
    if (targets.length === 1) return targets[0];
    const prefix = update.sourceRefId.slice(0, 3);
    return targets.find((target) => state.sourceKeyPrefixes.get(target) === prefix);
  }

  /** The field of the source an owed lookup was read in: a field map may write it under another name. */
  private lookupOwed(state: ExecutionState, update: PendingFkUpdate): FieldInfo | undefined {
    const rename = state.config.fieldMappings[update.objectApiName] ?? {};
    return state.preread
      .get(update.objectApiName)
      ?.fieldInfos.find((f) => f.isReference && (rename[f.name] ?? f.name) === update.fieldName);
  }

  /**
   * Apply to the payloads of a node the record type decisions of the run: a
   * row whose record type a decision sends to the object's default goes
   * without `RecordTypeId`, and each row a decision maps is counted. A
   * simulation also counts the rows whose record type the mapping left as
   * read — the target has none of that name — which a real run sends as they
   * are, and the target refuses.
   *
   * @param payloads - The rows as the mapping left them, index-aligned with
   *   `cleanedRecords`, whose `RecordTypeId` is still the one read.
   * @returns Per source record type the mapping does not know, the rows that carry it.
   */
  private applyRecordTypeDecisions(
    state: ExecutionState,
    objectApiName: string,
    cleanedRecords: readonly CleanedRecord[],
    payloads: Record<string, unknown>[],
  ): Map<string, number> {
    const { config } = state;
    const unmapped = new Map<string, number>();
    const mapped =
      state.recordTypeMapper && config.recordTypeMappings
        ? new Set(config.recordTypeMappings.map((m) => m.sourceId))
        : undefined;
    payloads.forEach((payload, index) => {
      const read = cleanedRecords[index]?.cleaned['RecordTypeId'];
      if (typeof read !== 'string' || read === '' || !('RecordTypeId' in payload)) return;
      const decision = config.recordTypeDecisions.get(read);
      if (decision) {
        if (decision.to === null) delete payload['RecordTypeId'];
        state.decisionsApplied.add({
          kind: 'map_record_type',
          objectApiName,
          from: decision.from,
          ...(decision.to !== null ? { to: decision.to } : {}),
        });
        return;
      }
      if (!state.simulated || !mapped || MASTER_RECORD_TYPE.test(read) || mapped.has(read)) return;
      unmapped.set(read, (unmapped.get(read) ?? 0) + 1);
    });
    return unmapped;
  }

  /**
   * Write one round of a node's rows as a simulation writes them: through
   * nothing. Each row is counted as one the target would have created, and
   * given an id of the simulation's own, so that the rows after it are
   * cleaned as a real run cleans them; its lookups left for the second pass
   * are owed as a real run owes them, to a pass the simulation never sends.
   *
   * A row that leaves empty a field the target requires is counted refused,
   * in the target's words, and given no id: what names it goes as what names
   * a row the target refused. Run for real, a clone's opportunity team
   * member, its user never copied, was refused `REQUIRED_FIELD_MISSING
   * [UserId]`, and its dry run had said it would be inserted, nothing
   * refused, the gap it found beside it.
   *
   * A row holding a unique value the target holds is counted linked, as the
   * write links it to the record the target's refusal names, given an id of
   * the simulation's own, its lookups owed to none: the write sends that
   * record nothing. So is a row holding a unique value a row the simulation
   * counted inserted before it holds, in this round, another or a page
   * before: the target refuses it as a copy of that row's record, which the
   * write links it to, one of the run's own (`linkedToCreatedCount`). Counted
   * inserted, a dry run said 41 records to insert of a run that created 28
   * and linked 13, the source repeating values the target keeps unique. A
   * row holding the value first that the simulation counts refused leaves it
   * to the next, as the target does.
   *
   * @param targetFields - The target's describe of the object; none, and no
   *   row is held to it.
   * @param linkedByTheirValue - The payloads holding a unique value the target
   *   holds (`uniqueValueGaps`).
   * @param written - The fields the run writes itself (`writtenByTheRun`): a
   *   row meeting a value on one of them is counted refused, never linked.
   * @param sourceFields - The source's fields of the object, by which a
   *   refusal names what to leave out.
   * @param linkedAt - The relations and the prices the run would link, by index: see
   *   `DirectRelations` and `SimulatedPrices`.
   */
  private simulateWrite(
    state: ExecutionState,
    node: ForgeGraphNode,
    round: { records: Record<string, unknown>[]; cleaned: CleanedRecord[] },
    keyPrefix: string | null | undefined,
    tally: BatchWriteResult,
    onProgress: (event: ForgeProgressEvent) => void,
    createdWithoutType?: (built: CleanedRecord) => void,
    targetFields?: readonly FieldInfo[],
    linkedByTheirValue: ReadonlyMap<Record<string, unknown>, string> = new Map(),
    written?: ReadonlySet<string>,
    sourceFields: readonly FieldInfo[] = [],
    linkedAt?: ReadonlyMap<number, 'withTheRun' | 'held'>,
  ): void {
    const { simulated } = state;
    if (!simulated) return;
    const objectApiName = node.objectApiName;
    /** The fields of the rows linked by their value in this round, each once, and how many. */
    const linkedUnder = new Set<string>();
    let linkedHere = 0;
    /** The target's unique fields, whose values a row counted inserted holds against the rows after it. */
    const unique = targetFields ? uniqueFieldsOf(state.config, targetFields) : [];
    /** Of them, those the rows linked to a row counted inserted before them repeat, and how many. */
    const repeatedUnder = new Set<string>();
    let linkedToOwn = 0;
    /** A unique value the run wrote, met again: no row is linked by it, as the writer links none. */
    const repeats = anonymizedRepeat({
      objectApiName,
      tally,
      summarize: summarizeRecordForError,
      waysOut: {
        mayBeLeftOut: mayBeLeftOutOf(targetFields),
        renamed: state.config.fieldMappings[objectApiName],
        sourceFields: new Set(sourceFields.map((field) => field.name.toLowerCase())),
      },
    });
    onProgress({
      objectName: objectApiName,
      status: 'running',
      progress: 0,
      recordCount: round.records.length,
      message: `Simulating the write of ${round.records.length} ${objectApiName} records: nothing is sent...`,
    });
    for (const [index, built] of round.cleaned.entries()) {
      const payload = round.records[index] ?? {};
      const missing = targetFields
        ? requiredLeftEmpty(objectApiName, payload, built.source, targetFields, built.keptInTarget)
        : [];
      if (missing.length > 0) {
        tally.failureCount++;
        const refusal =
          'REQUIRED_FIELD_MISSING: Required fields are missing: ' +
          `[${missing.map((field) => field.name).join(', ')}]`;
        noteRefused(tally, built, [refusal]);
        if (tally.errorSamples.length < 3) {
          tally.errorSamples.push({
            recordSummary: summarizeRecordForError(payload),
            messages: [refusal],
          });
        }
        continue;
      }
      const id = simulated.idFor(keyPrefix);
      const sourceId = typeof built.source['Id'] === 'string' ? built.source['Id'] : undefined;
      // The direct relation the platform writes with the run's contact, or the
      // target holds of one, or a price it holds, which the run links.
      const direct = linkedAt?.get(index);
      if (direct !== undefined) {
        tally.linkedExistingCount++;
        if (direct === 'withTheRun') {
          tally.writtenByThePlatformCount = (tally.writtenByThePlatformCount ?? 0) + 1;
        }
        if (sourceId !== undefined) state.remapper.addExisting(sourceId, id, objectApiName);
        continue;
      }
      const linkedUnderField = linkedByTheirValue.get(payload);
      if (linkedUnderField !== undefined) {
        if (repeats.refused(payload, built, linkedUnderField, written)) continue;
        tally.linkedExistingCount++;
        linkedHere++;
        linkedUnder.add(linkedUnderField);
        if (sourceId !== undefined) state.remapper.addExisting(sourceId, id, objectApiName);
        continue;
      }
      const keys = unique.flatMap((field) => {
        const value = uniqueValueOf(payload, field.name);
        return value === undefined
          ? []
          : [{ field: field.name, key: uniqueValueKey(field, value) }];
      });
      const twin = keys
        .map(({ field, key }) => ({ field, id: simulated.holderOf(objectApiName, field, key) }))
        .find((held) => held.id !== undefined);
      if (twin?.id !== undefined && repeats.refused(payload, built, twin.field, written)) continue;
      if (twin?.id !== undefined) {
        tally.linkedExistingCount++;
        tally.linkedToCreatedCount = (tally.linkedToCreatedCount ?? 0) + 1;
        linkedToOwn++;
        repeatedUnder.add(twin.field);
        if (sourceId !== undefined) state.remapper.addExisting(sourceId, twin.id, objectApiName);
        continue;
      }
      tally.successCount++;
      state.contactPoints?.wrote(objectApiName, built.cleaned, { sent: payload });
      state.batchWriter.emailRelations.wrote(objectApiName, id, payload);
      for (const { field, key } of keys) simulated.hold(objectApiName, field, key, id);
      // Created without a record type, as a real run would send it.
      if (createdWithoutType && !carriesRecordTypeId(round.records[index] ?? {})) {
        createdWithoutType(built);
      }
      if (sourceId !== undefined) state.remapper.add(sourceId, id, objectApiName);
      state.secondPass?.wrote(objectApiName, payload);
      if (built.nullifiedFks.length > 0) state.secondPass?.keep(objectApiName, id, payload);
      for (const nf of built.nullifiedFks) {
        tally.pendingFkUpdates.push({
          objectApiName,
          newId: id,
          sourceId,
          fieldName: nf.field,
          sourceRefId: nf.sourceRefId,
          ...(nf.insertOnly ? { insertOnly: true as const } : {}),
        });
      }
    }
    // Said as a step, as the read said the rows it brings: its line counted
    // them all to insert, where the Simulated line and the summary counted
    // linked the one whose value the target holds. Run on a Developer
    // Edition, the dry run of a contact's clone said "Account: 2 record(s)
    // would be inserted" of a run that inserted 1 and linked 1.
    if (linkedHere > 0) {
      onProgress({
        objectName: objectApiName,
        status: 'running',
        progress: 0,
        message:
          `[dry-run] ${objectApiName}: ${linkedHere} fewer would be inserted, linked to the ` +
          `record${linkedHere === 1 ? '' : 's'} the target holds under the same ` +
          `${[...linkedUnder].join(', ')}, which its refusal of the row names`,
      });
    }
    repeats.say(onProgress);
    if (linkedToOwn > 0) {
      onProgress({
        objectName: objectApiName,
        status: 'running',
        progress: 0,
        message:
          `[dry-run] ${objectApiName}: ${linkedToOwn} fewer would be inserted, linked to the ` +
          `record${linkedToOwn === 1 ? '' : 's'} the run creates under the same ` +
          `${[...repeatedUnder].join(', ')}, which its refusal of the row names`,
      });
    }
  }

  /**
   * The rows of a node less those a decision holds back (`skippedRows`): each
   * read by the name the target gives its fields, as the gap that named it
   * was found, and with the record type it goes in with. Counted with the
   * decisions applied, and said on the node's line before its write. Not a
   * failure: the run was told not to write them. What names one of them goes
   * as what names a row the target refused.
   *
   * @param targetTypes - The target's record types of the object, named
   *   (`targetTypesNamed`).
   */
  private holdBackSkippedRows(
    state: ExecutionState,
    node: ForgeGraphNode,
    rows: Record<string, unknown>[],
    onProgress: (event: ForgeProgressEvent) => void,
    targetTypes: readonly RecordTypeNameParts[] | undefined,
  ): Record<string, unknown>[] {
    const { config } = state;
    if (!config.decisions.skipsRowsOf(node.objectApiName)) return rows;
    const excluded = new Set(config.fieldExclusions[node.objectApiName] ?? []);
    /** The name each renamed field is read by, by the name it is written under. */
    const readAs = new Map(
      Object.entries(config.fieldMappings[node.objectApiName] ?? {}).map(([from, to]) => [
        to,
        from,
      ]),
    );
    const kept = rows.filter((row) => {
      const recordTypeId = row['RecordTypeId'];
      return !config.decisions.holdsBack(
        node.objectApiName,
        (field) => {
          const key = readAs.get(field) ?? field;
          return excluded.has(key) ? undefined : row[key];
        },
        targetRecordTypeOf(config, typeof recordTypeId === 'string' ? recordTypeId : undefined),
        state.decisionsApplied,
        targetTypes,
      );
    });
    const held = rows.length - kept.length;
    if (held > 0) {
      const going = new Set(kept);
      state.notWritten.note(rows.filter((row) => !going.has(row)));
      onProgress({
        objectName: node.objectApiName,
        status: 'running',
        progress: 0,
        message: `${node.objectApiName}: ${held} record${held === 1 ? '' : 's'} held back, as decided on the gaps`,
      });
    }
    return kept;
  }

  /**
   * Find, in a simulation, what the target would refuse or change in the rows
   * of a node as a real run would send them: the picklist values its record
   * types or its fields refuse, the record types it has no counterpart of,
   * what its describe holds against each row (`rowGapsOf`), the currencies it
   * does not hold active, and the unique values it holds already.
   *
   * @returns The rows of `recordsToInsert` whose unique value the target
   *   holds, which the write links to the record its refusal names
   *   (`uniqueValueGaps`).
   */
  private async findGaps(
    state: ExecutionState,
    node: ForgeGraphNode,
    rows: {
      cleanedRecords: readonly CleanedRecord[];
      recordsToInsert: readonly Record<string, unknown>[];
      targetFields: readonly FieldInfo[] | undefined;
      targetObject: TargetObjectInfo | null;
      picklistValuesByField: Map<string, Set<string>> | null;
      picklistFields: Map<string, PicklistField> | undefined;
      recordTypes: ReadonlyMap<string, RecordTypeValues> | undefined;
      unmapped: ReadonlyMap<string, number>;
      written?: ReadonlySet<string>;
    },
  ): Promise<ReadonlyMap<Record<string, unknown>, string>> {
    const { gaps } = state;
    if (!gaps) return new Map();
    const objectApiName = node.objectApiName;
    for (const gap of picklistGapsOfRows(objectApiName, rows)) gaps.add(gap);
    if (rows.unmapped.size > 0) {
      const sourceTypes = await this.sourceRecordTypesOf(state, objectApiName);
      gaps.knowRecordTypes(objectApiName, 'source', sourceTypes);
      for (const [id, count] of rows.unmapped) {
        const name =
          sourceTypes.find((type) => type.recordTypeId.slice(0, 15) === id.slice(0, 15))
            ?.developerName ?? id;
        gaps.add(
          recordTypeGapOf(
            'record_type_unmapped',
            objectApiName,
            name,
            count,
            recordTypesToMapTo(rows.targetObject),
          ),
        );
      }
    }
    const targetFields = rows.targetFields;
    if (!targetFields) return new Map();
    rowGapsOf(
      {
        objectApiName,
        rows: rows.recordsToInsert.map((payload, index) => {
          const read = rows.cleanedRecords[index]?.cleaned['RecordTypeId'];
          return {
            payload,
            source: rows.cleanedRecords[index]?.source ?? {},
            typed: typeof read === 'string' && rows.recordTypes?.has(read) === true,
            kept: rows.cleanedRecords[index]?.keptInTarget,
          };
        }),
        targetFields,
        picklistValuesByField: rows.picklistValuesByField,
        picklistFields: rows.picklistFields ?? new Map<string, PicklistField>(),
      },
      gaps,
    );
    await this.currencyGaps(state, objectApiName, targetFields, rows.cleanedRecords);
    const { recordsToInsert: sent, written, cleanedRecords: built } = rows;
    return this.uniqueValueGaps(state, objectApiName, targetFields, sent, { written, built });
  }

  /**
   * The record types of an object in the source, from the describe the run
   * holds of it: what names one the target has no counterpart of. Read once
   * a run per object; none when the describe cannot be read.
   */
  private sourceRecordTypesOf(
    state: ExecutionState,
    objectApiName: string,
  ): Promise<RecordTypeAvailability[]> {
    let pending = state.sourceRecordTypes.get(objectApiName);
    if (!pending) {
      const describe = this.deps.describeObject;
      pending = describe
        ? describe(state.sourceOrgId, objectApiName).then(
            (info) =>
              this.namedRecordTypes(state.recordTypeRows, state.sourceOrgId, info.recordTypes),
            () => [],
          )
        : Promise.resolve([]);
      state.sourceRecordTypes.set(objectApiName, pending);
    }
    return pending;
  }

  /**
   * Both orgs' currencies, read once a run from their `CurrencyType` when the
   * rows carry a currency the target's describe lets the run write: what a
   * row in one the target does not hold active goes in, and its amounts are
   * converted with (`core/common/recordCurrencies.ts`). Nothing when either
   * org holds one currency, which answers the read with an error.
   *
   * @param written - Whether the rows are written with a field under its own name.
   */
  private currenciesFor(
    state: ExecutionState,
    targetFields: readonly FieldInfo[] | undefined,
    rows: readonly Record<string, unknown>[],
    written: (field: string) => boolean,
  ): Promise<RunCurrencies | undefined> {
    const carried =
      targetFields?.some((f) => f.name === CURRENCY_FIELD && f.createable) === true &&
      written(CURRENCY_FIELD) &&
      rows.some((row) => typeof row[CURRENCY_FIELD] === 'string' && row[CURRENCY_FIELD] !== '');
    return carried ? this.runCurrencies(state) : Promise.resolve(undefined);
  }

  /**
   * For rows whose currency is their parent's — the target's describe has
   * the field and will not take it, or the object is one whose currency the
   * platform gives from its parent (`CURRENCY_FOLLOWS`) — what their
   * parents' currency changes are looked up in, when the run wrote a row in
   * another currency and these rows were read with one: an opportunity's
   * products, its order's, go in its new currency with their amounts
   * converted as its were. Nothing otherwise.
   *
   * A quote's describe calls its currency createable, and the platform
   * writes the quote in its opportunity's whatever it is sent: a quote of a
   * GBP opportunity sent in EUR went in EUR, sent in USD by its own rule, and
   * its lines, priced in USD for a USD quote, were refused, "the price book
   * entry currency code is different than the one assigned to the Quote".
   */
  private async parentCurrenciesFor(
    state: ExecutionState,
    objectApiName: string,
    targetFields: readonly FieldInfo[] | undefined,
    rows: readonly Record<string, unknown>[],
  ): Promise<CleanNodeRecordsInput['parentCurrencies']> {
    if (state.currencyChangesById.size === 0) return undefined;
    const field = targetFields?.find((f) => f.name === CURRENCY_FIELD);
    if (!field || (field.createable && !followsItsParentsCurrency(objectApiName))) return undefined;
    if (
      !rows.some((row) => typeof row[CURRENCY_FIELD] === 'string' && row[CURRENCY_FIELD] !== '')
    ) {
      return undefined;
    }
    const currencies = await state.currencies;
    return {
      changeOf: (sourceId) => state.currencyChangesById.get(sourceId),
      ...(currencies ? { currencies } : {}),
    };
  }

  /** Both orgs' currencies, read the first time the run asks and kept for the rest of it. */
  private runCurrencies(state: ExecutionState): Promise<RunCurrencies | undefined> {
    const tooling = this.deps.queryTooling;
    state.currencies ??= readRunCurrencies(
      (soql) => this.deps.queryRecords(state.sourceOrgId, soql),
      (soql) => this.deps.queryRecords(state.targetOrgId, soql),
      tooling
        ? {
            source: (soql) => tooling(state.sourceOrgId, soql),
            target: (soql) => tooling(state.targetOrgId, soql),
          }
        : {},
    );
    return state.currencies;
  }

  /**
   * In a simulation, the currencies the rows carry that the target does not
   * hold active, from the currencies the run read once — an org with one
   * currency answers nothing, and nothing is said. Each gap says the currency
   * the rows go in instead and the amounts converted into it, as the rows
   * were cleaned (`CleanedRecord.currencyChange`).
   */
  private async currencyGaps(
    state: ExecutionState,
    objectApiName: string,
    targetFields: readonly FieldInfo[],
    cleanedRecords: readonly CleanedRecord[],
  ): Promise<void> {
    if (!targetFields.some((f) => f.name === CURRENCY_FIELD && f.createable)) return;
    const codes = new Map<string, number>();
    const replaced = new Map<string, { to: Set<string>; fields: Set<string>; kept: boolean }>();
    for (const { source, currencyChange } of cleanedRecords) {
      const code = source[CURRENCY_FIELD];
      if (typeof code !== 'string' || code === '') continue;
      codes.set(code, (codes.get(code) ?? 0) + 1);
      if (!currencyChange || currencyChange.chosenBy === 'decision') continue;
      const known = replaced.get(code) ?? { to: new Set(), fields: new Set(), kept: false };
      known.to.add(currencyChange.to);
      for (const field of currencyChange.fields) known.fields.add(field);
      if (currencyChange.notConverted) known.kept = true;
      replaced.set(code, known);
    }
    if (codes.size === 0) return;
    const active = (await state.currencies)?.target.active;
    if (!active || active.size === 0) return;
    for (const [code, count] of codes) {
      if (active.has(code)) continue;
      const change = replaced.get(code);
      state.gaps?.add(
        currencyGapOf(
          objectApiName,
          code,
          count,
          change && {
            to: [...change.to].sort(),
            converted: [...change.fields].sort(),
            asRead: change.kept,
          },
        ),
      );
    }
  }

  /**
   * In a simulation, the values of the target's unique fields the rows hold
   * that the target holds already, asked 200 values a request: it refuses each
   * such row as a duplicate, naming the record that holds the value, which
   * the query found and the user the run writes as therefore sees, and the
   * write links the row to it. The values are asked and never kept: the gap
   * counts them. A field an upsert matches rows by is no collision, and one
   * whose values could not be asked is left unsaid.
   *
   * @returns The rows holding a value the target holds, which the simulation
   *   counts linked as the write links them (`simulateWrite`). Counted to be
   *   inserted, the dry run of a contact's clone said 3 records to insert and
   *   0 linked, where the run inserted 2 and linked the account the target
   *   held under the same external id.
   * @param own - The fields the run writes itself, and the rows as built: no row is
   *   linked by them, nor by a number it drew, and the gap says so (`collisionGapOf`).
   */
  private async uniqueValueGaps(
    state: ExecutionState,
    objectApiName: string,
    targetFields: readonly FieldInfo[],
    payloads: readonly Record<string, unknown>[],
    { written, built }: { written?: ReadonlySet<string>; built?: readonly CleanedRecord[] } = {},
  ): Promise<ReadonlyMap<Record<string, unknown>, string>> {
    const linked = new Map<Record<string, unknown>, string>();
    for (const field of uniqueFieldsOf(state.config, targetFields)) {
      // By the value as the target compares it (`uniqueValueKey`): asked as
      // the first row holding it wrote it.
      const rowsByValue = new Map<string, { value: string; rows: number }>();
      for (const payload of payloads) {
        const value = payload[field.name];
        if (typeof value !== 'string' || value === '' || CONTROL_CHARACTER.test(value)) continue;
        const key = uniqueValueKey(field, value);
        const known = rowsByValue.get(key);
        if (known) known.rows++;
        else rowsByValue.set(key, { value, rows: 1 });
      }
      if (rowsByValue.size === 0) continue;
      const held = new Set<string>();
      try {
        const object = assertSoqlIdentifier(objectApiName);
        const column = assertSoqlIdentifier(field.name);
        const values = [...rowsByValue.values()].map(({ value }) => value);
        for (const list of idLists(values, UNIQUE_VALUES_PER_REQUEST)) {
          const found = await this.deps.queryRecords(
            state.targetOrgId,
            `SELECT ${column} FROM ${object} WHERE ${column} IN (${list})`,
          );
          for (const row of found) {
            const value = row[field.name];
            if (typeof value === 'string') held.add(uniqueValueKey(field, value));
          }
        }
      } catch {
        continue;
      }
      let rows = 0;
      let colliding = 0;
      for (const [key, { rows: count }] of rowsByValue) {
        if (!held.has(key)) continue;
        rows += count;
        colliding++;
      }
      const found = { rows, colliding, held, payloads, built };
      if (rows > 0) state.gaps?.add(collisionGapOf(objectApiName, field, found, written));
      for (const payload of payloads) {
        const value = payload[field.name];
        if (
          typeof value === 'string' &&
          held.has(uniqueValueKey(field, value)) &&
          !linked.has(payload)
        ) {
          linked.set(payload, field.name);
        }
      }
    }
    return linked;
  }

  /**
   * Write one node the read stage has already pulled: describe the target
   * org, hold the node back when its record types are closed to the running
   * user, and the rows whose parent it did not write, expand orphan parents,
   * clean, translate record types, anonymize and insert. A row the run this
   * one retries wrote is not written: see `writtenBefore`.
   *
   * @param afterTheirTask - The emails that waited for the task each names,
   *   written once the task node has had its turn: see
   *   `writeEmailsAfterTheirTask`. The node's rows otherwise.
   */
  private async writeNode(
    node: ForgeGraphNode,
    state: ExecutionState,
    afterTheirTask?: Record<string, unknown>[],
    page?: PageCarry,
  ): Promise<void> {
    const { config, sourceOrgId, targetOrgId, remapper } = state;
    // A page of a node read page by page: what it comes to is carried to the
    // line that ends the node, which judges its failure. See `streamNode`.
    if (page) page.pages++;
    // The email node ends in one line, the emails that waited for their task
    // with the others: see `endOfTheEmails`.
    const onProgress =
      node.objectApiName === EMAIL_MESSAGE
        ? this.endOfTheEmails(state, afterTheirTask !== undefined)
        : state.onProgress;
    // How the line that ends the node begins; the write of the emails that
    // waited for their task goes on the line of the write before, when there
    // was one. A simulation says it simulated the write.
    const ended = config.dryRun ? 'Simulated' : 'Completed';
    const completed =
      afterTheirTask === undefined
        ? `${ended} ${node.objectApiName}`
        : state.emailsWrittenFirst
          ? 'after their task'
          : `${ended} ${node.objectApiName} after their task`;
    // And how it begins when a cancel stopped the node before one of its calls.
    // A page of the second pass of the emails ends on a line of its own
    // (`streamEmailsAfterTheirTask`).
    const stopped =
      afterTheirTask === undefined
        ? `Stopped ${node.objectApiName}`
        : state.emailsWrittenFirst && !page
          ? 'stopped after their task'
          : `Stopped ${node.objectApiName} after their task`;
    const read = state.preread.get(node.objectApiName);
    if (!read) return;
    const { fieldInfos, createableSet, targetSetsPending } = read;
    // Every row read first, the prices settle the currency they go in now
    // that the records their lines belong to have gone in theirs: an
    // opportunity a decision or its record type sent in EUR had its lines
    // refused on prices written in USD.
    if (
      isPricebookEntry(node.objectApiName) &&
      state.readsEverythingFirst &&
      afterTheirTask === undefined &&
      !page
    ) {
      await this.pricesInTheCurrencyWritten(
        node,
        state,
        read.records,
        fieldInfos,
        this.currenciesTheirLinesWant(state, read.records),
      );
      const deduped = await this.keptPrices(state, read.records);
      if (deduped.length !== read.records.length) {
        read.records.length = 0;
        read.records.push(...deduped);
      }
    }
    // The node's rows, or the emails that waited for their task.
    const rows = afterTheirTask ?? read.records;
    state.shortOfRows.read(node.objectApiName, rows);
    // The rows the run this one retries wrote are in the target: linked to,
    // never written a second time. The others are what this run writes, and the
    // direct relations, linked again for what the target refused of them.
    const { tiedLate } = state.emailTasks;
    const again = await tiedLate.writtenAgain(state, node.objectApiName, rows);
    const isDone = (row: Record<string, unknown>): boolean =>
      isDoneBefore(config, row) && !again.has(row);
    const writtenBefore = rows.filter(isDone);
    await state.names?.written(node.objectApiName, writtenBefore);
    // But for the contacts of person accounts, which the platform writes with
    // their account: linked to the one it wrote, never sent — save those the
    // target wrote none for, sent as contacts of their own. See
    // `linkPersonContacts` and `personContactsOnTheirOwn`.
    const ofPersons =
      node.objectApiName === CONTACT
        ? rows.filter((row) => isPersonAccountRow(row) && !wasWrittenBefore(config, row))
        : [];
    const onTheirOwn = await this.personContactsOnTheirOwn(state, ofPersons);
    const personContacts = new Set(ofPersons.filter((row) => !onTheirOwn.rows.has(row)));
    const records =
      writtenBefore.length > 0 || personContacts.size > 0
        ? rows.filter((row) => !isDone(row) && !personContacts.has(row))
        : rows;
    // The rows to write, less those held back for want of their parent.
    let toWrite = records;
    /** Of a clone of the whole org, the rows held back for their record type, as the line says them. */
    const heldForTheirType: ParentNotWritten[] = [];
    try {
      // Step 2: describe the *target* org (schema-drift defense) — the only
      // way to detect missing fields/picklist drift before insert.
      let targetCreatableSet: Set<string> | null = null;
      let targetUpdatableSet: Set<string> | undefined;
      let targetPicklistValuesByField: Map<string, Set<string>> | null = null;
      let targetPicklistFields: Map<string, PicklistField> | undefined;
      let targetFields: readonly FieldInfo[] | undefined;
      const targetSets = await (targetSetsPending ??
        settledTargetFieldSets(this.deps.describeFields, targetOrgId, node.objectApiName));
      if (targetSets.ok) {
        targetCreatableSet = targetSets.sets.creatable;
        targetUpdatableSet = targetSets.sets.updateable;
        targetPicklistValuesByField = targetSets.sets.picklistValuesByField;
        targetPicklistFields = targetSets.sets.picklistFields;
        targetFields = targetSets.sets.fields;
      } else {
        // Surface schema-drift defense failure: target describe is the
        // *only* way to detect missing fields/picklist drift before
        // insert. Without this signal the user sees cryptic INVALID_FIELD
        // and can't tell if it's drift or auth.
        const err = targetSets.error;
        state.errors.push({
          objectApiName: node.objectApiName,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: '(target describe failed — falling back to source schema)',
              messages: [err instanceof Error ? err.message : String(err)],
            },
          ],
        });
      }
      const effectiveCreatableSet = targetCreatableSet
        ? intersect(createableSet, targetCreatableSet)
        : createableSet;

      const withTheirAccount = this.linkPersonContacts(state, [...personContacts]);
      // Every row a person account's contact, and none in the target: nothing
      // of the object is there, as when every row is held back for want of
      // its parent, and what cannot be written without it is skipped.
      if (page) {
        page.withTheirAccount += withTheirAccount.linked;
        carryHeld(page, withTheirAccount.notSent);
        if (withTheirAccount.linked === 0) page.personContactsUnlinked += personContacts.size;
      }
      if (
        personContacts.size > 0 &&
        withTheirAccount.linked === 0 &&
        records.length === 0 &&
        writtenBefore.length === 0
      ) {
        if (page) return;
        state.failedObjects.add(node.objectApiName);
        onProgress({
          objectName: node.objectApiName,
          status: 'error',
          progress: 100,
          message:
            `${heldBackWhole(
              node.objectApiName,
              personContacts.size,
              heldForExclusionsOf(state, node.objectApiName),
            )}: every record is a person account's contact, which the platform writes with ` +
            'its account, and the run has none of them in the target. Objects that cannot be ' +
            'written without it will be skipped.',
        });
        return;
      }

      if (writtenBefore.length > 0) {
        // In the target, so neither created nor failed: linked, as a row the
        // target already held is, and the rate counts them as the clone's.
        state.linkedCount += writtenBefore.length;
        if (page) page.writtenBefore += writtenBefore.length;
        await oweLookupsOfRowsWrittenBefore({
          org: this.targetLookedAt(state),
          config,
          graph: state.graph,
          objectApiName: node.objectApiName,
          rows: writtenBefore,
          fieldInfos,
          updatable: targetUpdatableSet,
          creatable: targetCreatableSet,
          owesUntold: (sourceId) => state.store?.owesUntold(sourceId) === true,
          filledInByNone: (owed) => this.withoutSyncedQuotes(state, [owed]).length === 0,
          owe: owedToThePass(state),
          errors: state.errors,
        });
        await oweStatusesWrittenBefore(
          state,
          this.statusOrg(state),
          node.objectApiName,
          writtenBefore,
        );
        if (records.length === 0 && personContacts.size === 0) {
          if (!page) {
            onProgress({
              objectName: node.objectApiName,
              status: 'done',
              progress: 100,
              message: `${completed}: 0 succeeded, ${writtenBeforeNote(config, writtenBefore.length)}, 0 failed`,
            });
          }
          return;
        }
      }

      // Read from the describe the field sets came from: no second request.
      const targetObject = await this.targetObjectInfoOf(state, node.objectApiName);
      // What a decision's bare name names among them.
      const targetTypes = targetTypesNamed(targetObject);
      state.gaps?.knowRecordTypes(node.objectApiName, 'target', targetObject?.recordTypes ?? []);

      // A record type can be active in the target and still be closed to the
      // user the run writes as. Found out at the insert, every record of it
      // was refused with an INVALID_CROSS_REFERENCE_KEY that names the id and
      // not the reason, and the objects under it were written against parents
      // that were not there. Held back here instead, whole, before anything
      // is written for it — orphan parents included — with the change to make
      // in the target. Forge maps record types and never drops one, so there
      // is no default to fall back to without the user choosing it: excluding
      // `RecordTypeId` for the object is that choice. So is a record type the
      // target has none of, which went with the source's id, refused the same.
      const heldBack = await this.recordTypesHeldBack(
        node,
        records,
        targetObject,
        effectiveCreatableSet,
        state,
      );
      // A clone of the whole org holds back the rows of a closed type alone,
      // with their record type, and writes the others: see `typesHeldRowByRow`.
      // A table read page by page was judged before its first page
      // (`streamNode`): a page all of a closed type holds back its own rows.
      const ofClosedTypes =
        heldBack.length > 0 && config.stream?.everything === true
          ? this.rowsOfClosedTypes(state, node, records, heldBack)
          : undefined;
      const rowByRow =
        ofClosedTypes !== undefined &&
        ofClosedTypes.size > 0 &&
        (page !== undefined || ofClosedTypes.size < records.length);
      if (rowByRow) {
        toWrite = records.filter((row) => !ofClosedTypes.has(row));
        state.failedCount += ofClosedTypes.size;
        for (const row of ofClosedTypes.keys()) state.heldInTheOrg.set(String(row['Id']), 'held');
        const entries = [...ofClosedTypes.values()];
        heldForTheirType.push(...entries);
        if (page) {
          page.withoutParent += entries.length;
          groupsOfParentsNotWritten(entries, page.withoutParentGroups);
          carryHeld(page, heldWithoutParentWhy(entries));
        } else {
          state.errors.push({
            objectApiName: node.objectApiName,
            stage: 'scope',
            failedCount: entries.length,
            attemptedCount: 0,
            samples: samplesOfParentsNotWritten(
              groupsOfParentsNotWritten(entries),
              state.failedObjects,
            ),
          });
        }
        if (page && toWrite.length === 0) return;
      }
      // Read page by page, an object a page held back whole for a record type
      // holds back the pages after it: the pages before it are written.
      else if (page?.heldWhole !== undefined && heldBack.length === 0) {
        state.failedCount += records.length;
        page.heldWholeRows += records.length;
        return;
      }
      if (heldBack.length > 0 && !rowByRow) {
        // What a simulation says of it: each record type, with those of the
        // target the user the run writes as may map it to.
        for (const use of heldBack) state.gaps?.add(recordTypeGapOfUse(use, targetObject));
        state.failedObjects.add(node.objectApiName);
        state.failedCount += records.length;
        state.errors.push({
          objectApiName: node.objectApiName,
          stage: 'scope',
          failedCount: records.length,
          attemptedCount: 0,
          // One sample per record type: an object has few, and each needs its
          // own change in the target.
          samples: heldBack.map((use) => ({
            recordSummary: `RecordType=${use.developerName} (${use.recordCount} record${use.recordCount === 1 ? '' : 's'})`,
            messages: [recordTypeBlockedMessage(use)],
          })),
        });
        if (page) {
          page.heldWhole ??= heldBack.map(recordTypeBlockedReason).join(' ');
          page.heldWholeRows += records.length;
          return;
        }
        // Every row is held back, those of a record type open to the user
        // too, and the line says how many: each record type's reason counts
        // its own rows. It ends the node, so the rows an exclusion held back
        // as they were read are counted with them, as the line of a write
        // counts them.
        const excluded = heldForExclusionsOf(state, node.objectApiName);
        onProgress({
          objectName: node.objectApiName,
          status: 'error',
          progress: 100,
          message:
            `${heldBackWhole(node.objectApiName, records.length, excluded)}: ` +
            heldBack.map(recordTypeBlockedReason).join(' ') +
            ' Objects that cannot be written without it will be skipped.',
        });
        return;
      }

      // The rows the user chose not to write, by a value a gap names: held
      // back before anything is written for them, orphan parents included.
      toWrite = this.holdBackSkippedRows(state, node, toWrite, onProgress, targetTypes);

      // A row that hangs from one left to the platform after it was read — a
      // run that reads every object before it writes one — goes with it, and
      // is not held back below as a row whose parent failed.
      toWrite = this.leaveWhatHangsFromThePlatform(state, node, fieldInfos, toWrite);

      // An email on a case names its task, which the tasks still to write
      // would leave without an id in the target: it waits for them. The
      // others go now, and the platform writes their tasks as it takes them.
      let waiting = 0;
      let tiedEmails: ReadonlySet<string> | undefined;
      if (node.objectApiName === EMAIL_MESSAGE && afterTheirTask === undefined) {
        tiedEmails = await state.emailTasks.tiedAmong(state, toWrite);
        const now = this.holdEmailsForTheirTask(state, toWrite, tiedEmails);
        waiting = toWrite.length - now.length;
        toWrite = now;
        if (waiting > 0 && toWrite.length === 0) {
          const step: ForgeProgressEvent = {
            objectName: node.objectApiName,
            status: 'running',
            progress: 0,
            message: `${node.objectApiName}: ${waitingForTheirTask(waiting)}`,
          };
          onProgress(step);
          // Kept to end the node on, should the run stop before their write.
          // A page's says nothing of the node: the line its pages end on does.
          if (!page) state.emailsAllWaiting = { ...step, status: 'done', progress: 100 };
          return;
        }
      }

      // The owner's team member and split the platform wrote with one of the
      // run's opportunities are linked to, never sent again; the other rows
      // of a team go with their user and their type as the target has them,
      // or are held back below with why. See `teamOfTheOpportunities`.
      const leftOutOfTheWrite = new Set(config.fieldExclusions[node.objectApiName] ?? []);
      const renames = config.fieldMappings[node.objectApiName] ?? {};
      /** Whether the insert sends a field of the source under its own name. */
      const carried = (field: string): boolean =>
        effectiveCreatableSet.has(field) &&
        !leftOutOfTheWrite.has(field) &&
        renames[field] === undefined;
      // Under `same`, the users and queues these rows name — their owner, a
      // team member's user, any other lookup at a user — found the same in
      // the target before anything decides whose a row is: see `OwnersInTarget`.
      // A run that carries ids as read learns a team's users here, which the
      // team is decided by, and the others once the target was asked which
      // of them it lacks, below: nothing more is read of one that lacks none.
      if (config.referenceFallback !== 'keep' || isOpportunityTeamObject(node.objectApiName)) {
        await state.sameOwners?.learn(ownersNamed(toWrite, fieldInfos, config.ownerMappings));
      }
      const team = await this.teamOfTheOpportunities(
        state,
        node.objectApiName,
        toWrite,
        targetObject?.keyPrefix,
        // The fields a row is written with under its own name, but lookups.
        fieldInfos.flatMap((field) =>
          !field.isReference && carried(field.name) ? [field.name] : [],
        ),
      );
      toWrite = team.rows;
      if (page) {
        page.teamOwners += team.owners;
        page.teamOthers += team.linked - team.owners;
        addTeamValues(page.teamValues, team.values);
      }

      // A lookup the rows may not leave empty and that can name several
      // objects decides row by row: see `rowsWithoutTheirParent`. Counted as
      // failed, as the rows of a record type held back are — the run read
      // them to clone them — and said why, per lookup and parent object.
      const withoutParent = await this.rowsWithoutTheirParent(
        node,
        state,
        fieldInfos,
        toWrite,
        targetFields,
        carried,
      );
      // And, in a run of whole tables, a lookup they may not leave empty at
      // an object outside the run, naming a record the target holds none of:
      // see `rowsWhoseParentTheTargetLacks`.
      for (const [index, why] of await this.rowsWhoseParentTheTargetLacks(
        node,
        state,
        fieldInfos,
        toWrite,
        carried,
      )) {
        if (!withoutParent.has(index)) withoutParent.set(index, why);
      }
      // And, in a clone of the whole org, what a lookup they may not leave
      // empty names that the run holds back, or that is not in the source:
      // see `rowsHeldInTheWholeOrg`. Those left aside go out of the write and
      // out of the failures.
      const inTheOrg = await this.rowsHeldInTheWholeOrg(node, state, fieldInfos, toWrite, carried);
      for (const [index, why] of inTheOrg.held) {
        if (!withoutParent.has(index)) withoutParent.set(index, why);
      }
      if (inTheOrg.aside.size > 0) {
        for (const index of withoutParent.keys()) inTheOrg.aside.delete(index);
        noteLeftAside(state, node.objectApiName, inTheOrg.aside.values());
        toWrite.forEach((row, index) => {
          const why = inTheOrg.aside.get(index);
          if (why) state.heldInTheOrg.set(String(row['Id']), why);
        });
        const kept = toWrite.filter((_, index) => !inTheOrg.aside.has(index));
        const keptIndex = new Map<number, number>();
        toWrite.forEach((_, index) => {
          if (!inTheOrg.aside.has(index)) keptIndex.set(index, keptIndex.size);
        });
        const reindexed = new Map<number, ParentNotWritten>();
        for (const [index, why] of withoutParent) {
          const at = keptIndex.get(index);
          if (at !== undefined) reindexed.set(at, why);
        }
        withoutParent.clear();
        for (const [index, why] of reindexed) withoutParent.set(index, why);
        toWrite = kept;
      }
      // And a team member or a split whose user or type the target has no
      // counterpart of: see `opportunityTeamOf`.
      toWrite.forEach((row, index) => {
        const why = team.held.get(row);
        if (why && !withoutParent.has(index)) {
          withoutParent.set(index, {
            field: why.field,
            parentObject: why.parentObject,
            reason: why.why,
          });
        }
      });
      // And a row that names, where it can name a record the run copies too, a
      // user the target has nobody for: see `rowsOfNobodyThere`.
      const ofNobody = await rowsOfNobodyThere({
        objectApiName: node.objectApiName,
        fieldInfos,
        records: toWrite,
        carried,
        sameUsers: state.sameOwners,
        run: state,
        mapped: team.lookups,
        ...(config.referenceFallback === 'keep'
          ? { lacking: (fields, rows) => this.idsTheTargetLacks(state, fields, rows, () => true) }
          : {}),
      });
      for (const [index, why] of ofNobody) {
        if (!withoutParent.has(index)) withoutParent.set(index, why);
      }
      // And a relation of a contact without an account in the target: see `PrivateContacts`.
      const ofPrivate = await state.privateContacts.held(node.objectApiName, toWrite, state);
      // And a parent read by id for rows of which none goes in.
      const alone = await parentsForNobody(state, this.deps, node.objectApiName, toWrite);
      for (const [index, why] of [...ofPrivate, ...alone]) {
        if (!withoutParent.has(index)) withoutParent.set(index, why);
      }
      const heldForParents: ParentNotWritten[] = [];
      /** Hold back the rows `without` names, counted and said; whether that ends the object. */
      const holdBack = (found: ReadonlyMap<number, ParentNotWritten>): boolean => {
        if (found.size === 0) return false;
        const without = state.notWritten.explain(toWrite, found);
        for (const why of without.values()) heldForParents.push(why);
        // Those waiting for a row never sent go in with it, by the run that
        // takes this one up: read past, it left them out and ended a success.
        if ([...without.values()].some((why) => state.cutShort.has(why.parentObject))) {
          noteCutShort(state, node.objectApiName);
        }
        // What hangs from a row held back is held back with it.
        if (config.stream?.everything === true) {
          toWrite.forEach((row, index) => {
            if (without.has(index)) state.heldInTheOrg.set(String(row['Id']), 'held');
          });
        }
        toWrite = toWrite.filter((_, index) => !without.has(index));
        state.failedCount += without.size;
        if (page) {
          // Reported once for all the object's pages, as the object ends.
          page.withoutParent += without.size;
          groupsOfParentsNotWritten(without.values(), page.withoutParentGroups);
          carryHeld(page, heldByTheirWhy(without.values(), WITHOUT_THEIR_PARENT));
        } else {
          state.errors.push({
            objectApiName: node.objectApiName,
            stage: 'scope',
            failedCount: without.size,
            attemptedCount: 0,
            samples: parentNotWrittenSamples(without, state.failedObjects),
          });
        }
        // Every row held back, the object failed — but for a team whose other
        // rows the target holds already, which its line says with these.
        if (toWrite.length === 0 && team.linked === 0) {
          if (page) return true;
          // Its last rows held once their contact came along, others left to the platform.
          if (state.privateContacts.leftAnyToThePlatform() || alone.size > 0) return false;
          state.failedObjects.add(node.objectApiName);
          // Ending the node, the line counts the rows an exclusion held back
          // as they were read with these; the emails waiting for their task
          // end it later, on the line that says them.
          const excluded = waiting === 0 ? heldForExclusionsOf(state, node.objectApiName) : [];
          onProgress({
            objectName: node.objectApiName,
            status: 'error',
            progress: 100,
            message:
              `${heldBackWhole(node.objectApiName, heldForParents.length, excluded)}: ` +
              `${everyRecordHeldBack(heldForParents)} Objects that cannot be written ` +
              'without it will be skipped.',
          });
          return true;
        }
        return false;
      };
      if (holdBack(withoutParent)) return;
      // And the direct relations the platform writes with their contact: see `PrivateContacts`.
      toWrite = state.privateContacts.withoutWhatThePlatformWrites(
        toWrite,
        state.leftToThePlatform,
      );

      // Single-hop orphan parent expansion. Runs before the
      // clean stage so expanded parents land in the remapper and children
      // pick up the new target ID instead of orphan-nullifying.
      const upserts = config.upsertMode === 'auto' && this.deps.upsertRecords !== undefined;
      const { privateContacts } = state;
      const lacking = privateContacts.lackingTheirContact(node.objectApiName, toWrite, remapper);
      await state.orphanExpander.expandForNode({
        node,
        upserts,
        fieldInfos,
        records: toWrite,
        sourceOrgId,
        targetOrgId,
        remapper,
        scopeCache: state.scopeCache,
        recordTypeMappings: config.recordTypeMappings,
        recordTypeMapper: state.recordTypeMapper,
        enabled: config.expandOrphanParents,
        maxExpansions: config.maxOrphanParentExpansions,
        anonymize: state.anonymize
          ? async (name, payload, source, fields, map, write) => {
              await state.names?.parentsOf(name, [source], fields);
              return this.anonymizeRows(state, name, [payload], [source], fields, map, write)[0];
            }
          : undefined,
        writtenByTheRun: (objectApiName) => state.anonymizedAsWritten.fieldsOf(objectApiName),
        contactPoints: state.contactPoints ?? undefined,
        withoutFileContent: (objectApiName, parentFields) =>
          this.withoutFileContent(state, objectApiName, parentFields, true),
        // A parent order or contract past Draft takes the path the node's own
        // records do: in as a draft, its status given back — or reported —
        // with theirs.
        startAsDraft: async (objectApiName, payload) =>
          (await this.startAsDrafts(state, objectApiName, [payload])).get(0),
        oweStatus: (objectApiName, id, status) => this.oweStatus(state, objectApiName, id, status),
        objectOf: (id, candidates) => this.objectOfSourceId(state, id, candidates),
        leftToThePlatform: state.leftToThePlatform,
        // A parent goes in on the rules the node's rows go in on: its
        // picklist values checked for the record type it gets, read once a
        // run with theirs; written once more without the fields a validation
        // rule or a restricted picklist refused it on; the contact of a person
        // account linked to the one the platform wrote with it. Each counted
        // where theirs are.
        recordTypePicklists: state.recordTypePicklists,
        onRecordTypeNote: (objectApiName, note) =>
          this.sayRecordTypeNote(state, objectApiName, note),
        picklistChanges: state.picklistChanges,
        currencies: () => this.runCurrencies(state),
        currencyChanges: state.currencyChanges,
        currencyChangesById: state.currencyChangesById,
        onCreated: (name, source, sent) => {
          countOrphanParentCopied(state, name, source);
          state.privateContacts.noteParent(name, source, sent, state.simulated !== null);
        },
        onWrittenWithoutFields: (objectApiName, written) =>
          this.countWrittenWithoutFields(state, objectApiName, written),
        linkPersonContacts: (accounts) => this.mapContactsOfPersonAccounts(state, accounts),
        personAccountsInTarget: () => this.personAccountsInTarget(state),
        // And on the user's choices for its object: a field excluded is never
        // written, one renamed goes under the name the target has; a person
        // account the target takes as a business account goes as one, and
        // the contact of one goes on its own.
        fieldExclusions: config.fieldExclusions,
        fieldMappings: config.fieldMappings,
        // Whose it goes in as, counted with the rows' owners.
        ownerOf: async (objectApiName, parent, field) => {
          const found = await ownerOfAParent(objectApiName, parent, field, {
            config,
            remapper,
            sameOwners: state.sameOwners,
            neverCopied: (name) => neverCopiedIn(state, name),
            lacking: (fields, rows) => this.idsTheTargetLacks(state, fields, rows, () => true),
            inactive: (rows) => this.inactiveOwnersToLeaveOut(state, rows, true),
          });
          state.ownersRead.add([parent]);
          countOwners(state.ownersSent, [found]);
          noteOwnersInactive(state, objectApiName, [found]);
          return found;
        },
        // Nor are the encrypted fields the source's user reads masked: named
        // on the run's result with the rows'.
        maskedFieldsOf: (objectApiName) => state.maskedSourceFields(objectApiName),
        onMaskedLeftOut: (objectApiName, fields) =>
          this.noteEncryptedLeftOut(state, objectApiName, fields),
        businessAccountsAmong: (rows, recordTypeWritten) =>
          this.takenAsBusinessAccounts(state, rows, recordTypeWritten),
        contactOnItsOwn: (sourceId) => state.contactsOnTheirOwn.has(sourceId),
        onRefused: (sourceId, why) => state.notWritten.noteOne(sourceId, why),
        heldBack: (rows) =>
          this.rowsWithoutTheirParent(node, state, fieldInfos, rows, targetFields, carried),
        refusedRelations: (rows) =>
          privateContacts.withoutTheirContact(node.objectApiName, rows, state, this.deps),
        // Each parent's insert kept before it goes, as the node's own calls are.
        ...(state.store ? { calls: insertCallsIn(state.store) } : {}),
      });
      // A parent the expansion found to be one the platform writes itself was
      // not sent: the rows that cannot go in without it go with it.
      toWrite = this.leaveWhatHangsFromThePlatform(state, node, fieldInfos, toWrite);
      // And those that need a parent the target just refused.
      if (
        config.expandOrphanParents &&
        holdBack(
          await this.rowsWithoutTheirParent(
            node,
            state,
            fieldInfos,
            toWrite,
            targetFields,
            carried,
          ),
        )
      ) {
        return;
      }
      // And a relation whose contact just came along without its account: see `PrivateContacts`.
      if (holdBack(await privateContacts.heldOf(lacking, toWrite, state))) return;

      // Per-node field exclusions and renames are record-invariant —
      // resolved once per node rather than per record.
      const fieldRename = config.fieldMappings[node.objectApiName] ?? {};
      const excludedFields = await this.withMaskedLeftOut(
        state,
        node.objectApiName,
        new Set(config.fieldExclusions[node.objectApiName] ?? []),
        toWrite,
        (field) => effectiveCreatableSet.has(field) || fieldRename[field] !== undefined,
      );
      const sentAsNamed = (field: string): boolean =>
        effectiveCreatableSet.has(field) &&
        !excludedFields.has(field) &&
        fieldRename[field] === undefined;
      // What the record type each row goes in with allows of the object's
      // restricted picklists, read once a run per record type. One that could
      // not be read is said once, and its rows are checked as before, against
      // the values of each field.
      const recordTypes = targetPicklistFields
        ? await state.recordTypePicklists.forRows({
            objectApiName: node.objectApiName,
            rows: toWrite,
            fields: targetPicklistFields,
            written: sentAsNamed,
            recordTypeMappings: config.recordTypeMappings,
            withoutRecordTypes:
              targetFields !== undefined && !targetFields.some((f) => f.name === 'RecordTypeId'),
          })
        : undefined;
      for (const note of recordTypes?.notes ?? []) {
        this.sayRecordTypeNote(state, node.objectApiName, note);
      }
      // Whether the write sends a record type at all: excluded or renamed, the
      // field is the user's way of leaving it to the target.
      const recordTypeWritten = sentAsNamed('RecordTypeId');
      // A person account goes in as one only where the target takes it so: one
      // without person accounts, or a business record type there, takes it as
      // a business account, which needs its name.
      const businessAccounts =
        node.objectApiName === ACCOUNT
          ? await this.takenAsBusinessAccounts(state, toWrite, recordTypeWritten)
          : undefined;
      // Both orgs' currencies, read once a run when these rows carry one the
      // run writes: a currency the target does not hold active is replaced,
      // and the amounts converted into the one written.
      // A quote takes its opportunity's currency, whatever it is sent: see
      // `parentCurrenciesFor`.
      const currencies = followsItsParentsCurrency(node.objectApiName)
        ? undefined
        : await this.currenciesFor(state, targetFields, toWrite, sentAsNamed);
      // Rows whose currency is their parent's, which the target will not take
      // one of their own for: when a parent went in another currency, their
      // amounts go with it.
      const parentCurrencies = currencies
        ? undefined
        : await this.parentCurrenciesFor(state, node.objectApiName, targetFields, toWrite);
      // A line goes on the price written in its record's currency, which the
      // platform refuses another of.
      toWrite = this.pricedInTheirRecordsCurrency(state, node.objectApiName, toWrite);
      const pricedIn = isPricebookEntry(node.objectApiName)
        ? (row: Readonly<Record<string, unknown>>) =>
            state.prices.convertedInto.get(String(row['Id']))
        : undefined;
      // The users and queues a run that carries such ids as read names that
      // the target holds no record of, and the records outside the run it
      // holds none of: a row goes without the lookup, rather than be refused
      // for it. One a field map writes to a lookup of the target is asked of
      // as one kept under its name.
      const targetLookups = new Set(
        targetFields?.flatMap((field) => (field.isReference ? [field.name] : [])),
      );
      const targetLacks =
        config.referenceFallback === 'keep'
          ? await this.idsTheTargetLacks(
              state,
              fieldInfos,
              toWrite,
              (field) =>
                !excludedFields.has(field) &&
                (fieldRename[field] === undefined
                  ? effectiveCreatableSet.has(field)
                  : targetLookups.has(fieldRename[field])),
              node.objectApiName,
            )
          : undefined;
      // Under `same`, of those, the users and queues looked for under their
      // username or their developer name, the target not asked again under
      // their Id: each id the target holds goes as read, and between two
      // sandboxes of one production, which share them, nothing more is read.
      // One the target holds inactive is not here: it is `inactiveOwners`'s,
      // below.
      if (targetLacks !== undefined && targetLacks.size > 0) {
        await state.sameOwners?.learn(
          [...ownersNamed(toWrite, fieldInfos, config.ownerMappings)].filter((id) =>
            targetLacks.has(id),
          ),
          { absentById: true },
        );
      }
      // Of the owners the target holds, those it holds inactive, which the
      // user the run writes as may not give a record: a row goes without its
      // owner, rather than be refused for it with every record under it.
      const inactiveOwners =
        config.referenceFallback === 'keep'
          ? await this.inactiveOwnersToLeaveOut(
              state,
              toWrite,
              effectiveCreatableSet.has('OwnerId') &&
                !excludedFields.has('OwnerId') &&
                fieldRename['OwnerId'] === undefined,
            )
          : undefined;
      const readNotWritten = (id: string): boolean =>
        remapper.get(id) === undefined && state.idsRead.has(id);
      const cleanedRecords = cleanNodeRecords({
        objectApiName: node.objectApiName,
        records: toWrite,
        // Or one the run may still read, by the object its id is of.
        readNotWritten: (id, named = []) => {
          if (readNotWritten(id)) return true;
          if (remapper.get(id) !== undefined) return false;
          const objects = objectsNamedBy(id, named, state.sourceKeyPrefixes);
          return (
            objects.length > 0 &&
            objects.every((o) => state.writtenObjects.has(o) && !this.readOf(state, o))
          );
        },
        ...(pricedIn ? { pricedIn } : {}),
        fieldInfos,
        remapper,
        ...(tiedEmails ? { tiedEmails } : {}),
        referenceFallback: config.referenceFallback,
        failedObjects: state.failedObjects,
        writtenObjects: state.writtenObjects,
        neverCopied: (objectApiName) => neverCopiedIn(state, objectApiName),
        ownerMappings: config.ownerMappings,
        ...(team.lookups.size > 0 ? { resolvedLookups: team.lookups } : {}),
        ...(targetLacks && targetLacks.size > 0 ? { targetLacks } : {}),
        ...(inactiveOwners ? { inactiveOwners } : {}),
        // Whose the rows go in as past the owner mappings, and what became
        // of each row's owner, counted below.
        owners: {
          choice: config.owners,
          ...(state.sameOwners
            ? {
                sameOwner: (sourceId: string) =>
                  state.sameOwners?.owner(node.objectApiName, sourceId),
                sameUser: (sourceId: string) => state.sameOwners?.userId(sourceId),
              }
            : {}),
        },
        // Of a clone of the whole org, a record the run holds back or leaves
        // aside is never written: a lookup at it goes empty. Of a sample, it
        // is outside the sample, as its plan says (`leftEmpty`).
        ...(state.sample
          ? {
              outsideTheSample: (field: FieldInfo, value: string) =>
                this.outsideTheSample(state, field.referenceTo ?? [], value) ||
                state.heldInTheOrg.has(value),
            }
          : config.stream?.everything === true
            ? { heldByTheRun: (value: string) => state.heldInTheOrg.has(value) }
            : {}),
        excludedFields,
        fieldRename,
        upserts,
        targetLookups,
        creatableFields: effectiveCreatableSet,
        updatableFields: targetUpdatableSet,
        picklistValuesByField: targetPicklistValuesByField,
        picklistFields: targetPicklistFields,
        recordTypeValues: recordTypes?.byRecordType,
        businessAccounts,
        contactPoints: state.contactPoints ?? undefined,
        targetFields,
        // The user's decisions on the row's values, for the record type it
        // goes in with in the target.
        decide: (row, recordTypeId, kind) =>
          config.decisions.applyToRow(
            node.objectApiName,
            row,
            targetRecordTypeOf(config, recordTypeId),
            state.decisionsApplied,
            targetTypes,
            kind,
          ),
        chosenFor: (field) => config.decisions.defaultOf(node.objectApiName, field),
        ...(currencies || parentCurrencies
          ? { currencyFields: currencyFieldsOf(targetFields ?? []) }
          : {}),
        ...(currencies ? { currencies } : {}),
        ...(parentCurrencies ? { parentCurrencies } : {}),
      });
      // An email's relation goes tied to a record the target holds, or not at all.
      await leaveUntied(node.objectApiName, cleanedRecords, state, {
        query: (soql) => this.deps.queryRecords(targetOrgId, soql),
        readNotWritten,
        carries: sentAsNamed,
        ...(state.sameOwners ? { sameUsers: state.sameOwners } : {}),
      });
      if (node.objectApiName === EMAIL_RELATION) {
        state.emailTasks.wouldTie(state, cleanedRecords);
        await state.emailTasks.tiedLate.about(state, cleanedRecords);
      }
      countOwners(state.ownersSent, cleanedRecords);
      // The currencies this write does not send as read: said on the object's
      // line, and counted for the run's result.
      const currenciesChanged = new CurrencyReplacementTally();
      for (const { currencyChange, source } of cleanedRecords) {
        currenciesChanged.add(node.objectApiName, currencyChange);
        state.currencyChanges.add(node.objectApiName, currencyChange);
        page?.currencies.add(node.objectApiName, currencyChange);
        // Kept for the rows whose currency is this row's.
        const sourceId = source['Id'];
        if (currencyChange && typeof sourceId === 'string') {
          state.currencyChangesById.set(sourceId, currencyChange);
        }
      }
      // The prices replaced by the source's own in the currency written are
      // said once, at the end of the object's write.
      const notAsRead =
        currencyReplacementsNote(currenciesChanged.list()) +
        lookupsNotCarriedNote(countLookupsNotCarried(new Map(), cleanedRecords)) +
        ownersInactiveNote(countOwnersInactive(cleanedRecords)) +
        lookupsOutsideTheRunNote(countLookupsOutsideTheRun(new Map(), cleanedRecords)) +
        lookupsHeldBackNote(countLookupsHeldBack(new Map(), cleanedRecords)) +
        (page ? '' : pricesSwappedNote(state, node.objectApiName));
      // Said on the line that ends an object read page by page, for all its pages.
      if (page) {
        countLookupsNotCarried(page.lookupsNotCarried, cleanedRecords);
        countLookupsOutsideTheRun(page.lookupsOutsideTheRun, cleanedRecords);
        countLookupsHeldBack(page.lookupsHeldBack, cleanedRecords);
        page.ownersInactive += countOwnersInactive(cleanedRecords);
      }
      // And among the run's reports, once per object.
      this.noteLookupsOutsideTheRun(state, node.objectApiName, fieldInfos, cleanedRecords);
      await this.noteLookupsHeldBack(state, node.objectApiName, fieldInfos, cleanedRecords);
      for (const cleaned of cleanedRecords) {
        for (const field of cleaned.lookupsOutsideTheSample ?? []) {
          this.noteLeftOutsideTheSample(state, node.objectApiName, field);
        }
      }
      noteOwnersInactive(state, node.objectApiName, cleanedRecords);
      let recordsToInsert = cleanedRecords.map((b) => b.cleaned);
      if (state.recordTypeMapper && config.recordTypeMappings) {
        recordsToInsert = state.recordTypeMapper.apply(
          recordsToInsert,
          config.recordTypeMappings,
          (recordTypeId) => warnUnmappedRecordType(node.objectApiName, recordTypeId),
        );
      }
      // The record types the user decided to write as others, or as the
      // object's default; and, for a simulation, those the target has no
      // counterpart of, which a real run sends as read and the target refuses.
      const unmapped = this.applyRecordTypeDecisions(
        state,
        node.objectApiName,
        cleanedRecords,
        recordsToInsert,
      );

      // Step 2b: anonymize the fields selected on the node, each with the
      // method Review holds for its category. After the rename, under the
      // name the field is written by. The key of an upsert is chosen first.
      const upsert = state.keysAsRead.page(node.objectApiName, {
        upserts,
        creatable: effectiveCreatableSet,
        cut: config.decisions.truncatedFieldsOf(node.objectApiName),
        ...(page?.tableKeys ? { table: page.tableKeys } : {}),
      });
      const sources = cleanedRecords.map((c) => c.source);
      await state.names?.parentsOf(node.objectApiName, sources, fieldInfos);
      recordsToInsert = this.anonymizeRows(
        state,
        node.objectApiName,
        recordsToInsert,
        sources,
        fieldInfos,
        config.fieldMappings[node.objectApiName] ?? {},
        { upsert, targetFields, recordTypes: recordTypes?.byRecordType },
      );

      // The texts the user chose to cut, cut to the target's length: last, on
      // what is sent, once anonymization has written what it writes.
      const lengths = new Map(
        (targetFields ?? []).flatMap((f) =>
          f.length !== undefined && f.length > 0 ? [[f.name, f.length] as const] : [],
        ),
      );
      if (config.decisions.truncatedFieldsOf(node.objectApiName).size > 0) {
        for (const payload of recordsToInsert) {
          config.decisions.truncate(node.objectApiName, payload, lengths, state.decisionsApplied);
        }
      }
      for (const row of recordsToInsert) {
        state.pricesWritten.leaveListPrice(node.objectApiName, row);
      }
      // The fields whose value the run writes itself: see `WriteNodeInput.writtenByTheRun`.
      const written = writtenByTheRun(state, node.objectApiName, upsert);
      // The values given in place of others, but over one the target holds.
      const upsertedBy = upsert.writerKey(fieldInfos, recordsToInsert, cleanedRecords);
      const notGiven = await leaveWhatIsHeld({
        objectApiName: node.objectApiName,
        key: upsertedBy,
        rows: recordsToInsert,
        built: cleanedRecords,
        fields: targetFields,
        writtenByTheRun: written,
        decisions: state.decisionsApplied,
        query: (soql) => this.deps.queryRecords(targetOrgId, soql),
      });
      sayHeldUnread(onProgress, node.objectApiName, notGiven.unread, 'without-values-given');
      // The picklist values this write does not send as read, said and counted the same way.
      const changed = new PicklistChangeTally();
      for (const { picklistChanges = [] } of cleanedRecords) {
        changed.add(node.objectApiName, picklistChanges);
        config.decisions.countGiven(node.objectApiName, picklistChanges, state.decisionsApplied);
        state.picklistChanges.add(node.objectApiName, picklistChanges);
        page?.picklists.add(node.objectApiName, picklistChanges);
      }
      const picklists = picklistChangesNote(changed.list()) + notAsRead;

      // What a simulation finds the target would refuse or change in these
      // rows, as a real run would send them, and the rows it would link to a
      // record it holds under a unique value of theirs.
      let linkedByTheirValue: ReadonlyMap<Record<string, unknown>, string> = new Map();
      if (state.gaps) {
        linkedByTheirValue = await this.findGaps(state, node, {
          cleanedRecords,
          recordsToInsert,
          targetFields,
          targetObject,
          picklistValuesByField: targetPicklistValuesByField,
          picklistFields: targetPicklistFields,
          recordTypes: recordTypes?.byRecordType,
          unmapped,
          written,
        });
      }
      // The contacts without their account, and those a simulation links or would upsert by a
      // value: see `PrivateContacts`.
      const upsertKey = state.simulated && upsertedBy;
      const simulation = state.simulated && {
        linkedByTheirValue,
        ...(upsertKey ? { upsertKey } : {}),
        fields: targetFields ?? [],
      };
      state.privateContacts.note(node, cleanedRecords, recordsToInsert, simulation ?? undefined);
      if (simulation) state.batchWriter.simulated(node.objectApiName, recordsToInsert);
      state.simulatedPrices.note(node, cleanedRecords, recordsToInsert, simulation);

      // A quote line the platform copied from one of the run's products, under
      // the quote the product's opportunity syncs with, is the source's line:
      // taken, and out of what the write sends. See `takeTheSyncCopies`.
      const fromTheSync =
        node.objectApiName === QUOTE_LINE_OBJECT
          ? await this.takeTheSyncCopies(state, cleanedRecords, recordsToInsert, writtenBefore, {
              fields: targetFields,
              updatable: targetUpdatableSet,
              keyPrefix: targetObject?.keyPrefix,
            })
          : { taken: 0, given: 0 };
      // The contact an opportunity goes in with gets a role of the platform's
      // as the opportunity is taken: noted for the roles' turn, where the
      // source's role of that contact is linked to it rather than written a
      // second time. See `linkTheRolesThePlatformWrote`.
      if (node.objectApiName === OPPORTUNITY_OBJECT) {
        noteContactsSentWith(state, cleanedRecords, recordsToInsert);
      }
      const rolesOfTheirOpportunity =
        node.objectApiName === OPPORTUNITY_CONTACT_ROLE
          ? await this.linkTheRolesThePlatformWrote(state, cleanedRecords, recordsToInsert, {
              fields: targetFields,
              updatable: targetUpdatableSet,
              keyPrefix: targetObject?.keyPrefix,
            })
          : { linked: 0, given: 0 };
      // The task Salesforce wrote with one of the run's emails, or as it tied
      // it to its contacts, is the one read from the source: linked to, given
      // what the source's holds, and never sent a second time.
      const withTheirEmail =
        node.objectApiName === TASK
          ? await this.linkTheTasksOfTheEmails(state, cleanedRecords, recordsToInsert, {
              fields: targetFields,
              updatable: targetUpdatableSet,
              keyPrefix: targetObject?.keyPrefix,
            })
          : { linked: 0, given: 0 };
      if (page) {
        page.withTheirEmail += withTheirEmail.linked;
        page.emailTasksGiven += withTheirEmail.given;
      }

      // An upsert over a record the target holds is an update, which refuses
      // what only an insert sets: see `fitToTheRecordsHeld`.
      const fitted = config.dryRun
        ? undefined
        : await fitToTheRecordsHeld({
            objectApiName: node.objectApiName,
            key: upsertedBy,
            rows: recordsToInsert,
            fields: targetFields,
            statuses: () => this.lifecycleOf(state, node.objectApiName),
            query: (soql) => this.deps.queryRecords(targetOrgId, soql),
          });
      sayHeldUnread(onProgress, node.objectApiName, fitted?.unread);
      // An order past Draft goes in as a draft, and gets its status back once
      // every node is written: see `restoreStatuses`.
      const startedAsDrafts = await this.startAsDrafts(
        state,
        node.objectApiName,
        recordsToInsert,
        fitted?.statusAsSent,
      );
      await draftsAgainFor(state, this.statusOrg(state), node.objectApiName, cleanedRecords);
      /**
       * The rows written as drafts whose status is not owed yet, by the row
       * the writer is handed: owed as the target takes each, with its record
       * (`WriteNodeInput.onWritten`), when the run keeps its journal.
       */
      const draftsToOwe = new Map<CleanedRecord, string>();
      if (state.store) {
        for (const [index, status] of startedAsDrafts) {
          const built = cleanedRecords[index];
          if (built) draftsToOwe.set(built, status);
        }
      }

      // Step 3: Running — batch and insert into target.
      //
      // Price book entries go in two rounds, standard book first: Salesforce
      // refuses a custom price for a product that has no standard one, and
      // one request cannot be relied on to settle its own rows in order. The
      // two arrays are index-aligned all the way from `cleanNodeRecords`
      // (record-type translation and anonymization both map in place), so the
      // split is made on positions and applied to both.
      const rounds: Array<{ records: Record<string, unknown>[]; cleaned: typeof cleanedRecords }> =
        [];
      if (isPricebookEntry(node.objectApiName) && state.standardPricebookId) {
        const positions = cleanedRecords.map((_, index) => index);
        const { standard, custom } = splitStandardPricebookEntries(
          positions.map((index) => ({
            index,
            [PRICEBOOK_ENTRY_BOOK_FIELD]: cleanedRecords[index].source[
              PRICEBOOK_ENTRY_BOOK_FIELD
            ] as unknown,
          })),
          state.standardPricebookId,
        );
        for (const group of [standard, custom]) {
          if (group.length === 0) continue;
          rounds.push({
            records: group.map((g) => recordsToInsert[g.index as number]),
            cleaned: group.map((g) => cleanedRecords[g.index as number]),
          });
        }
      }
      // Every row taken from the copies, or linked to the platform's roles or
      // tasks, there is nothing left to send.
      if (
        rounds.length === 0 &&
        (recordsToInsert.length > 0 ||
          (fromTheSync.taken === 0 &&
            rolesOfTheirOpportunity.linked === 0 &&
            withTheirEmail.linked === 0))
      ) {
        rounds.push({ records: recordsToInsert, cleaned: cleanedRecords });
      }
      // What the target takes none of in the rows sent: named at the run's end.
      if (targetSets.ok) {
        state.fieldsNotWritten.note(node.objectApiName, rowsSentIn(rounds), {
          source: createableSet,
          creatable: targetSets.sets.creatable,
          described: targetSets.sets.fields,
          leftOut: (field) => excludedFields.has(field) || fieldRename[field] !== undefined,
          asBusiness: businessAccounts,
        });
      }

      // The records created without a record type, counted as each goes in —
      // or, by a simulation, would —: what the run says the target gave them.
      const createdWithoutType = await this.recordTypeCounter(
        state,
        node.objectApiName,
        targetObject,
        recordTypeWritten,
      );

      // One tally for every round, filled as each call is answered. The lines
      // taken from the copies are created records of the run's, as the
      // inserted ones are.
      const writeResult = emptyBatchWriteResult();
      writeResult.successCount += fromTheSync.taken;
      /** The cancel that stopped the node at the checkpoint before one of its calls, if one did. */
      let stoppedBy: ForgeAbortedError | undefined;
      await state.secondPass?.readFor(node.objectApiName, rounds, targetFields, targetObject);
      try {
        for (const round of rounds) {
          if (state.simulated) {
            this.simulateWrite(
              state,
              node,
              round,
              targetObject?.keyPrefix,
              writeResult,
              onProgress,
              createdWithoutType,
              targetFields,
              linkedByTheirValue,
              written,
              fieldInfos,
              (await state.batchWriter.directRelations.simulated(node, round, state)) ??
                (await state.batchWriter.emailRelations.simulated(node, round, state)) ??
                (await state.simulatedPrices.linked(node, round, simulation, onProgress)),
            );
            continue;
          }
          await takeStandardAmounts(node.objectApiName, round, targetFields, {
            amounts: state.standardAmounts,
            prices: state.pricesWritten,
            remapper,
            onProgress,
          });
          await state.batchWriter.writeNode(
            {
              node,
              records: round.records,
              cleanedRecords: round.cleaned,
              fieldInfos,
              creatableFields: effectiveCreatableSet,
              upsertMode: config.upsertMode,
              own: this.ownRecords(state),
              writtenByTheRun: written,
              renamed: config.fieldMappings[node.objectApiName],
              // One key for every page of an object read page by page.
              ...(page?.tableKeys ? { tableKeys: page.tableKeys } : {}),
              ...upsert.writes(),
              goesWithTheRun: (sourceId) => isWithTheirRecord(state, sourceId),
              createdEarlier: (sourceId) => takesFiles(state, sourceId),
              onRelationsFilled: (filled) => state.store?.filled(filled),
              onRelationsNotFilled: (refused) => state.store?.notFilled(refused),
              onRelationsGivenShort: (writes) => state.store?.givenShort(writes),
              onUntied: (untied) => leaveUntiedOfTheRound(round, untied, state),
              targetOrgId,
              targetKeyPrefix: targetObject?.keyPrefix,
              // What tells the writer which picklists' refused values it may
              // keep from the rows after: see `WriteNodeInput.picklistFields`.
              picklistFields: targetPicklistFields,
              remapper,
              // Owed to the journal with the records that owe them, as each
              // call is answered: see `WriteNodeInput.oweLookups`.
              ...(state.store
                ? { oweLookups: (updates) => this.oweToTheSecondPass(state, updates) }
                : {}),
              // Each insert call kept before it goes, and closed once its
              // answer is counted: see `WriteNodeInput.calls`.
              ...(state.store ? { calls: insertCallsIn(state.store) } : {}),
              ...(draftsToOwe.size > 0
                ? {
                    onWritten: (built: CleanedRecord, targetId: string) => {
                      const status = draftsToOwe.get(built);
                      if (status === undefined) return;
                      draftsToOwe.delete(built);
                      this.oweStatus(state, node.objectApiName, targetId, status);
                    },
                  }
                : {}),
              ...(createdWithoutType ? { onCreatedWithoutRecordType: createdWithoutType } : {}),
              // The owners the user chose, which a row never goes without:
              // see `WriteNodeInput.ownersMapped`.
              ...(Object.keys(config.ownerMappings).length > 0
                ? {
                    ownersMapped: new Set(
                      Object.values(config.ownerMappings).map((user) => user.slice(0, 15)),
                    ),
                  }
                : {}),
              // A run that writes through the Bulk API: see `WriteNodeInput.bulk`.
              ...(state.bulk ? { bulk: state.bulk } : {}),
              // The fields it made unreachable, which a rule refusing their
              // form has go again in another: see `WriteNodeInput.contactPoints`.
              ...(state.contactPoints
                ? {
                    contactPoints: {
                      fieldOf: unreachableFieldsOf(fieldInfos, fieldRename),
                      wrote: ({ cleaned: row }, sent, refused) =>
                        state.contactPoints?.wrote(node.objectApiName, row, { sent, refused }),
                    },
                  }
                : {}),
              waitIfPaused: () => this.waitIfPaused(),
              stopped: () => this.isAborted,
              onProgress,
            },
            writeResult,
          );
        }
      } catch (err) {
        if (!(err instanceof ForgeAbortedError)) throw err;
        stoppedBy = err;
      } finally {
        // Noted however the node ends: a call that throws, or a cancel between
        // two, stops it after the calls before had written drafts, and those
        // are owed their status like the rest. Every record the run wrote gets
        // it back. One linked to was never written and keeps its own; one an
        // upsert matched by its external id went over as a draft all the same,
        // and gets back the status the upsert would have written.
        for (const [index, status] of startedAsDrafts) {
          const built = cleanedRecords[index];
          // Owed already, as the target took it.
          if (built && state.store && !draftsToOwe.has(built)) continue;
          const sourceId = built?.source['Id'];
          if (typeof sourceId !== 'string') continue;
          const targetId = remapper.get(sourceId);
          if (!targetId || remapper.isExisting(sourceId)) continue;
          this.oweStatus(state, node.objectApiName, targetId, status);
        }
        // Counted however the node ends, for the same reason. Counted only
        // once it was through, a node a cancel stopped between two calls left
        // what the calls before had created in the remap table — the removal
        // takes them back — and out of what the run said it created, with
        // the rows they had refused out of what it said it lost.
        explainRefusedUnread(writeResult.errorSamples, node.objectApiName, {
          'as-read': fitted?.unread,
          'without-values-given': notGiven.unread,
        });
        this.countWrites(state, node.objectApiName, writeResult);
        state.notWritten.noteWrite(rounds, remapper, writeResult.refusedRows);
        if (node.objectApiName === EMAIL_RELATION) await this.settleTheEmailsTiedLate(state);
        noteOrderPrices(state.pricesWritten, node.objectApiName, rounds, remapper);
        if (upsertKey)
          state.wouldUpsertCount = (state.wouldUpsertCount ?? 0) + writeResult.successCount;
      }

      const nodeSuccess = writeResult.successCount;
      const nodeUpdated = writeResult.updatedCount;
      const nodeLinked = writeResult.linkedExistingCount;
      const { failureCount: nodeFailure, neverSent } = writeResult;
      const nodeUnidentified = writeResult.unidentifiedExistingCount;

      if (page) {
        const handed = rounds.reduce((sum, round) => sum + round.records.length, 0);
        const handedOver = rounds.flatMap((round) => round.cleaned);
        page.sent += handed;
        page.succeeded += nodeSuccess;
        if (upsertKey)
          page.upserted.set(upsertKey, (page.upserted.get(upsertKey) ?? 0) + nodeSuccess);
        page.updated += nodeUpdated;
        page.linked += nodeLinked;
        page.linkedToCreated += writeResult.linkedToCreatedCount ?? 0;
        page.linkedByThePlatform += writeResult.writtenByThePlatformCount ?? 0;
        page.failed += nodeFailure;
        page.neverSent = withNeverSent(page.neverSent, writeResult.neverSent);
        page.alreadyExists += writeResult.alreadyExistsCount;
        page.unidentified += nodeUnidentified;
        page.rolesOfTheirOpportunity += rolesOfTheirOpportunity.linked;
        page.rolesGiven += rolesOfTheirOpportunity.given;
        page.writtenWithoutFields = writeResult.writtenWithoutFields
          ? addWrittenWithoutFields(page.writtenWithoutFields, writeResult.writtenWithoutFields)
          : page.writtenWithoutFields;
        if (writeResult.flagsNotKept) {
          page.flagsNotKept = withFlagsNotKept(page.flagsNotKept, writeResult.flagsNotKept);
        }
        const notSentOfPage = stoppedBy
          ? handed - (nodeSuccess + nodeUpdated + nodeLinked + nodeFailure)
          : 0;
        const ownSent = handedOver
          .slice(0, handed - notSentOfPage)
          .filter((row) => onTheirOwn.rows.has(row.source)).length;
        page.sentOnTheirOwn += ownSent;
        if (ownSent > 0) page.onTheirOwnWhy = onTheirOwn.why;
        const held = [...heldOfCarry(page), ...heldForExclusionsOf(state, node.objectApiName)];
        if (stoppedBy) {
          this.stopStreamedNode(node, state, page, notSentOfPage, stopped);
          throw stoppedBy;
        }
        // A step, not the end: the line that ends the node says the pages
        // together.
        onProgress({
          objectName: node.objectApiName,
          status: 'running',
          progress: 0,
          message: `${node.objectApiName}, page ${page.pages}: ${pagedCounts(config, node.objectApiName, page, held)}`,
        });
        return;
      }

      // Fail-fast on partial-but-mostly-failure: if >50% of records
      // failed, mark the node as failed so the objects that cannot be
      // written without it skip, and a lookup at it elsewhere is left empty
      // and reported rather than written as if its rows were there.
      // A row linked to the record the target already held is not a failure:
      // its children have a parent to point at. Nor is one the run retried
      // wrote, nor a person account's contact linked to the platform's, nor
      // a contact role linked to the one the platform wrote.
      const settled =
        nodeSuccess +
        nodeUpdated +
        nodeLinked +
        writtenBefore.length +
        withTheirAccount.linked +
        team.linked +
        rolesOfTheirOpportunity.linked;
      const total = settled + nodeFailure;
      const failureRate = total > 0 ? nodeFailure / total : 0;
      // A node whose every failure was the target already holding the row has
      // not orphaned anything: what its children point at is there, it simply
      // was not this run that put it there. Marking it failed took whole
      // subtrees down for nothing — a `ProductSellingModel` the target
      // already had cost every price book entry and every line item behind
      // them. Reported as failed, because the rows were not written; not
      // counted as a failed parent, because nothing is missing.
      const onlyAlreadyExists = nodeFailure > 0 && writeResult.alreadyExistsCount === nodeFailure;
      const failedNode =
        nodeFailure > 0 && !onlyAlreadyExists && (settled === 0 || failureRate > 0.5);

      // The rows the target already held are named apart: linked is neither
      // written nor failed, and a duplicate the run could not identify is a
      // failure whose children lose their lookup — worth saying on its own.
      const linked = linkedNote(config, nodeLinked, writeResult.linkedToCreatedCount ?? 0, {
        objectApiName: node.objectApiName,
        rows: writeResult.writtenByThePlatformCount ?? 0,
      });
      const updated = updatedNote(nodeUpdated);
      const unidentified =
        nodeUnidentified > 0
          ? ` (${nodeUnidentified} already in the target without Salesforce naming the record — their children lose the link)`
          : '';
      // Held back before the write — for want of their parent, or of a record
      // of an object the user excluded — the rows failed all the same: the
      // run's totals and its audit entry count them so. Said apart from the
      // failures, as not written, they made the line's count disagree with
      // both; they are counted with the rows the target refused, and the line
      // says how many of them each reason held back. Those an exclusion held
      // back as they were read are said once, on the line that ends the node,
      // as its other notes are: a cancel's line always ends it.
      const heldBeforeTheWrite = (endsTheNode: boolean): HeldBackReason[] => [
        ...heldWithoutParentWhy(heldForTheirType),
        ...heldByTheirWhy(heldForParents, WITHOUT_THEIR_PARENT),
        ...withTheirAccount.notSent,
        ...(endsTheNode ? heldForExclusionsOf(state, node.objectApiName) : []),
      ];
      const held = heldBeforeTheWrite(waiting === 0);
      const saidWritten = writtenIn(config);
      const writtenWithTheirEmail = tasksWithTheirEmailNote(
        saidWritten,
        withTheirEmail.linked,
        withTheirEmail.given,
      );
      const writtenWithTheirAccount = withTheirAccountNote(
        saidWritten,
        withTheirAccount.linked,
        outsideTheSampleSaid(state, node.objectApiName),
      );
      const writtenWithTheirOpportunity =
        teamLinkedNote(saidWritten, team.owners, team.linked - team.owners) +
        rolesWithTheirOpportunityNote(
          saidWritten,
          rolesOfTheirOpportunity.linked,
          rolesOfTheirOpportunity.given,
        );
      // Counted with the rows written or refused, as any contact is: which of
      // them were person accounts' contacts the target wrote none for. Only
      // those the write sent — the first rows it handed over, where a cancel
      // stopped it between two calls — are said to be.
      const handedOver = rounds.flatMap((round) => round.cleaned);
      const sentOwn = (sent: number): number =>
        handedOver.slice(0, sent).filter((row) => onTheirOwn.rows.has(row.source)).length;
      const ownNote = (count: number): string =>
        count > 0
          ? `, ${count} ${count === 1 ? "person account's contact" : "person accounts' contacts"} ` +
            'sent on their own: the target wrote none with their account'
          : '';
      const sentOnTheirOwn = ownNote(sentOwn(handedOver.length));
      const already =
        writtenBefore.length > 0 ? `, ${writtenBeforeNote(config, writtenBefore.length)}` : '';
      const waitForTheirTask = waiting > 0 ? `, ${waitingForTheirTask(waiting)}` : '';
      // A relation linked to without a flag its row carried, or a field of
      // the answer that goes with it: the who the event also invites, and
      // how it answered, which the platform's relation leaves out. And a row
      // of a team linked to without a value it gave a field the run writes.
      const flagsNotKept = [flagsNotKeptNote(writeResult.flagsNotKept), teamValuesNote(team.values)]
        .flatMap((note) => (note ? [`, ${note}`] : []))
        .join('');
      // A row written without the fields the target refused it on: which
      // field it went without, what refused it — a validation rule, or a
      // restricted picklist refusing its value — and the refusal's words.
      const withoutFields =
        writtenWithoutFieldsNote(writeResult.writtenWithoutFields) +
        listPricesNote(state.pricesWritten, node.objectApiName);
      // Its rows sent in smaller calls after a limit of the target's automation.
      const sentSmaller = sentSmallerNote(state, node.objectApiName);
      // What else became of the object's rows, said once, on the line that
      // ends the node: after the emails that waited for their task, if any,
      // or on the line a cancel ends the node with before them.
      const leftToThePlatform = leftToThePlatformNote(state, node.objectApiName);
      // The rows read by id for the rows that cannot be written without them,
      // said once, on the node's first line: what brought an object the graph
      // does not hold into the run, or more of one it holds.
      const readById =
        afterTheirTask === undefined ? readAsParentsNote(state, node.objectApiName) : '';
      const succeeded = config.dryRun ? wouldBeWritten(upsertKey || undefined) : 'succeeded';
      // Counted with the rows created, as the run's records they are: how many
      // of them the platform's copies were.
      const takenFromTheSync =
        fromTheSync.taken > 0
          ? ` (${syncCopiesNote(fromTheSync.taken, fromTheSync.given, config.dryRun)})`
          : '';
      const counts = (reasons: readonly HeldBackReason[]): string =>
        `${nodeSuccess} ${succeeded}${takenFromTheSync}${updated}${linked}${writtenWithTheirEmail}` +
        `${writtenWithTheirAccount}${writtenWithTheirOpportunity}${already}, ` +
        `${nodeFailure + heldBackCount(reasons)} failed${unidentified}${ofThemNeverSent(neverSent)}${ofThemHeldBack(reasons)}`;
      const rest = `${sentOnTheirOwn}${waitForTheirTask}${flagsNotKept}${picklists}${withoutFields}${sentSmaller}${waiting === 0 ? leftToThePlatform : ''}${readById}`;

      if (stoppedBy) {
        /*
         * A node the cancel stopped before one of its calls ends on a line of
         * its own, then the run stops: what it wrote, what it linked, what it
         * held back or left to the platform, the flags it could not give back,
         * and the rows the cancel kept from the target. Stopped before its
         * first call — the cancel came as the relations it links were looked
         * up or given their flags back, or as its rows were made ready — its
         * last word was that it was inserting them, and all of that was lost
         * with it. The emails of a first write end the node: the ones waiting
         * for their task are never written once the run stops, and are counted
         * with the rows the cancel kept from the target, how many of them
         * waited said after the count. Counted apart as waiting, beside the
         * rows not sent, they read as emails still to go in. What it held back
         * or left to the platform goes on this line too: kept for the line of
         * the emails that waited, which never comes, it went unsaid.
         *
         * Stopped, not done: ended `done`, the node was drawn and counted as
         * finished beside the nodes that were, the rows it never sent aside.
         * One whose calls mostly failed stays a failure, which is what there
         * is to act on; its line says it was stopped.
         */
        const handed = rounds.reduce((sum, round) => sum + round.records.length, 0);
        const notSent = handed - (nodeSuccess + nodeUpdated + nodeLinked + nodeFailure) + waiting;
        countNotSent(state, node.objectApiName, notSent);
        const ofThemWaiting = waiting > 0 ? ` (${waitingForTheirTask(waiting)})` : '';
        const ownSent = sentOwn(handed - notSent + waiting);
        this.saySentOnTheirOwn(state, ownSent, onTheirOwn.why);
        (afterTheirTask === undefined ? state.onProgress : onProgress)({
          objectName: node.objectApiName,
          status: failedNode ? 'error' : 'stopped',
          progress: 100,
          message: `${stopped}: ${counts(heldBeforeTheWrite(true))}, ${notSent} not sent${ofThemWaiting}${ownNote(ownSent)}${flagsNotKept}${picklists}${withoutFields}${sentSmaller}${leftToThePlatform}`,
        });
        throw stoppedBy;
      }
      this.saySentOnTheirOwn(state, sentOwn(handedOver.length), onTheirOwn.why);

      if (failedNode) {
        state.failedObjects.add(node.objectApiName);
        if (settled > 0) state.failedInPart.add(node.objectApiName);
        // The rows held back are among the failures, as the run counts them:
        // left out of this line, they read as rows the node never had. The
        // rate that made it fail is that of the rows sent. A write that failed
        // every row says how many, as the other lines do: "Failed all" said
        // none, and how many of them it held back was said of no total.
        const heldCount = heldBackCount(held);
        onProgress({
          objectName: node.objectApiName,
          status: 'error',
          progress: 100,
          message:
            settled === 0
              ? noneWrittenWords(node.objectApiName, nodeFailure, heldCount, neverSent) +
                `${ofThemHeldBack(held)}${sentOnTheirOwn}${picklists}${readById}`
              : `${nodeFailure + heldCount}/${total + heldCount} ${node.objectApiName} records ` +
                `failed (>50%)${ofThemNeverSent(neverSent)}${ofThemHeldBack(held)}${sentOnTheirOwn}${picklists}${withoutFields}${sentSmaller}${readById}${PART_FAILED}`,
        });
      } else {
        onProgress({
          objectName: node.objectApiName,
          status: 'done',
          progress: 100,
          message: `${completed}: ${counts(held)}${rest}`,
        });
      }
    } catch (err) {
      // An abort is a control-flow signal, not a node failure. Recording it as
      // one and continuing is what let a cancelled run carry on writing.
      if (err instanceof ForgeAbortedError) {
        throw err;
      }
      // A call that throws is settled by the batch writer, which keeps what
      // the calls before it wrote; what reaches here stopped the node before
      // any of its rows went out. Those are the rows read, not the graph's
      // count, which is discovery's: zero on a template, and the whole table
      // for an object a scoped clone reads a few rows of — less the rows held
      // back for want of their parent, already counted.
      state.failedObjects.add(node.objectApiName);
      state.failedCount += toWrite.length;
      if (whatTheWriteLeft(err) !== 'not-written') noteCutShort(state, node.objectApiName);
      state.errors.push({
        objectApiName: node.objectApiName,
        stage: 'query',
        failedCount: toWrite.length,
        attemptedCount: toWrite.length,
        samples: [
          { recordSummary: '(stage failed before insert)', messages: [extractErrorMessage(err)] },
        ],
      });
      onProgress({
        objectName: node.objectApiName,
        status: 'error',
        progress: 100,
        message: `Error on ${node.objectApiName}: ${extractErrorMessage(err)}`,
      });
    }
  }
}
