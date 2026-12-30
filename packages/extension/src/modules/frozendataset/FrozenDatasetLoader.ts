/**
 * Frozen dataset loader: replays a frozen dataset into a fresh
 * sandbox, REPLAYABLY — reload without refresh reuses the reference data
 * by identity keys and purges, children-before-parents, what earlier loads
 * created and it does not reuse.
 *
 * Pipeline (every divergence is listed in the report, nothing is silent):
 *   1. entry guards (LoadGuards.ts) — development orgs only, protected envs,
 *      mocked callouts, non-empty dataset;
 *   2. what the target already holds is matched: on a reload the records its
 *      identity keys find, then the catalog — the standard price book, a
 *      selling model by its natural key, the option joining a product and a
 *      model both matched;
 *   3. schema alignment (SchemaAligner.ts) incl. RecordType resolution by
 *      DeveloperName and picklist RecordType-gap checks; an object the
 *      target lacks, or takes no insert of, is left out, listed, and its
 *      records to write counted as failed; what the platform never deletes —
 *      business hours — is linked, on every load, to the record the target
 *      holds under its identity key, by the name the load would write; every
 *      required field the dataset leaves empty is settled against the
 *      configuration, and all the gaps are refused at once;
 *   4. a reload purges what earlier loads created and it did not match,
 *      children-before-parents (undeletable objects are DEACTIVATED, and
 *      what the platform never deletes is left in place, counted), and
 *      never a record they only linked — a person account's contact among
 *      them, which goes with its account;
 *   5. technical placeholders for required lookups absent from the records
 *      it writes — named, correctly record-typed, never an exclusion;
 *   6. insert pass 1 in topological order — cycle FKs are nullified and
 *      queued, then patched in pass 2 (pattern of forge CycleFkPatcher). At
 *      the contact object's turn, which comes after the accounts', a person
 *      account's contact is linked to the one the platform wrote with its
 *      account, and what points at it is written against that one — at
 *      insert, or by pass 2 for a lookup inside a cycle; where the platform
 *      wrote none — a business account in the target — it goes as a contact
 *      of that account, as any contact does;
 *   7. person contacts: what became of each — linked, sent as a contact of
 *      its own, or why neither — said once the passes are done;
 *   8. the referenceId→real-ID mapping is persisted in
 *      the sas — with what the load created, the target's dates of it, and
 *      the loads before it that it did not purge — and the counting contract
 *      (files minus exclusions, and the load it counts) is written for the
 *      PostLoadVerifier.
 *
 * Native anti-duplicate rejections of the target are an EXPLICIT degraded
 * mode: the record is skipped and listed, never an opaque error.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  SELLING_MODEL_OPTION_OBJECT,
  STANDARD_PRICEBOOK_SOQL,
  exclusiveFieldsToDrop,
  isPricebookEntry,
  picklistValuesRewritten,
} from '@sandforge/shared';
import type {
  ForgeLastModified,
  ForgeWrittenBetween,
  FrozenKeysLeftEmpty,
  FrozenLeftToThePlatform,
  FrozenLoadPlanInfo,
  FrozenLoadPlanObject,
  FrozenOthersUnderKept,
  FrozenWrittenWithoutFields,
  GuardDecision,
  RecordTypeGiven,
  RecordTypeGivenBasis,
  RecordTypeNamed,
  SentAgainForALock,
  SyncValidationRule,
  WithoutRecordTypeWhy,
} from '@sandforge/shared';
import type { OperationRequest } from '../../core/precheck/ProductionGuard.js';
import type { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { directRelationsFell } from '../../core/common/directRelations.js';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { asThePlatformLeft, type AsLeft } from '../../core/common/fillWhereLeft.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { OwnRecords, type OwnRecordUpdated } from '../../core/common/ownRecords.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { refusedForALock } from '../../core/engine/lockedRows.js';
import { fillingIn } from '../../core/engine/sameSentTwice.js';
import {
  parseRecordTypeInfos,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import {
  predictedRecordTypeOf,
  recordTypeGivenOf,
  recordTypeReadBackSoql,
  recordTypesReadBack,
  type GivenRecordType,
} from '../../core/metadata/recordTypeGiven.js';
import {
  ambiguousRecordTypeReason,
  findRecordTypeByName,
  qualifiedRecordTypeName,
  type RecordTypeNameParts,
} from '../../core/metadata/recordTypeNames.js';
import {
  addWrittenWithoutFields,
  writtenWithoutFieldsNote,
} from '../../core/common/refusedFields.js';
import { ChangedBefore } from '../forge/changedBefore.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import {
  TIMES_SENT_AGAIN,
  errorsOfTheRefused,
  howSentAgain,
  recordsSentAgain,
  type RecordRefused,
  type RecordSentAgain,
} from './recordsSentAgain.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  ACTIVITY_OF_RELATION,
  CONTACT,
  CONTACT_FIELD,
  DELETED_PAST_DRAFT,
  EMAIL_MESSAGE,
  NATURAL_KEYS,
  OPPORTUNITY_CONTACT_ROLE,
  PERSON_CONTACT_FIELD,
  RowsLeftToThePlatform,
  STATUS_LIFECYCLES,
  TASK,
  contactRolesOf,
  draftStartOf,
  emailOnACase,
  emailWriteEdges,
  existingActivityRelations,
  existingSellingModelOptions,
  giveLinkedRelationsTheirFlags,
  isPersonAccountRow,
  leftToThePlatformNote,
  linkedWithoutNote,
  lookupsThePlatformFills,
  personContactsOfAccounts,
  platformRolesOf,
  recordsByNaturalKey,
  rolesMadeAlikeWords,
  rolesThePlatformWrites,
  standardPriceIds,
  statusCategories,
  waitsForItsTask,
  withTheRelationItIs,
  writtenWithWords,
  type AccountKind,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { RunningCallsOrg } from '../sync/unansweredCalls.js';
import { leftToThePlatformCoverage } from './manifest.js';
import { insertionGroups, orderWithinGroup } from '../../core/common/insertionOrder.js';
import { catalogWriteEdges } from '../forge/stages/ScopeResolver.js';
import { CLOCK_LEEWAY_MS, takenAlong } from '../forge/ForgeRunRemoval.js';
import { SasPathGuard } from './SasPathGuard.js';
import { assertLoadGuards, datasetRecordCount, LoadGuardError } from './LoadGuards.js';
import { SchemaAligner } from './SchemaAligner.js';
import { defaultValueWords } from './defaultValueWords.js';
import { CreatedKeys } from './createdKeys.js';
import { LockResentWrites } from './lockResentWrites.js';
import {
  OPPORTUNITY_OBJECT,
  QUOTE_LINE_OBJECT,
  SYNCED_QUOTE_FIELD,
  quotesLeftUnsynced,
  quotesLeftUnsyncedNote,
} from './syncedQuotes.js';
import {
  keepOnePricePerProduct,
  pricesStoodForNote,
  pricesStoodForOf,
  type PricesStoodFor,
} from './oneCurrencyPrices.js';
import {
  writeCountingContract,
  countingContractPath,
  type CountingContractEntry,
} from './CountingContract.js';
import type { FrozenManifest } from './manifest.js';
import {
  directRelationsNoteOf,
  linkDirectRelationsOfTheLoad,
  relationCurrencyOf,
  relationsHeldOfTheLoad,
  relationsToGiveOf,
} from './loadDirectRelations.js';
import { linkDuplicatesHeld } from './duplicatesHeld.js';
import { LoadLateTies } from './loadLateTies.js';
import {
  loadPricesClauses,
  pricesAtStandardOfTheLoad,
  pricesHeldOfTheLoad,
  pricesPlanned,
  takeStandardAmounts,
  type PricedTarget,
} from './loadPricesHeld.js';
import {
  PLACEHOLDER_KEY_PREFIX,
  defaultGiven,
  heldTo,
  placeholderKeyOf,
  recordsAsSent,
  type PlaceholderPlan,
  type RequiredFieldPlan,
} from './requiredFills.js';
import { journalCallsOf, updateCallsOf } from './loadJournalCalls.js';
import { writtenWithLoads } from './loadRecords.js';
import { leaveOutUntypedRelation, tiesToSend, takeAsSettled } from './datasetEmailRelations.js';
import { tasksOfTheTied } from '../../core/common/emailTaskLinks.js';
import type { LookBefore } from '../../core/removal/unlessChanged.js';
import {
  emailsTiedBy,
  linkEmailTasksOfTheLoad,
  withoutTheTaskOfTheTied,
} from './loadEmailTasks.js';
import { cancelledBeforeItNamed, mayHaveBeenWrittenPart } from './loadWrote.js';
import { refuseOnEarlierLoadOpen } from './earlierLoadOpen.js';
import { alreadyGoneNote, countPurged, type ReadBeforePurge } from './purgedRecords.js';
import { deactivatedHoldReads, keptUnderDeactivated } from './undeletableHold.js';
import { OthersUnderKept, othersUnderKeptLines } from './othersUnderKept.js';
import {
  PersonContactsKept,
  contactsGoneWith,
  type MatchedContacts,
} from './personContactsKept.js';
import { PurgeKept, residualsToGo } from './purgeKept.js';
import {
  asTheirLoadLeft,
  keepDatesMoved,
  keepStamps,
  stampsLeft,
  asTheirLoadsLeft,
  type AsItsLoadLeft,
} from './purgeStamps.js';
import {
  findByKeys as findRecordsByKeys,
  keysSharedOf,
  keysSharedSaid,
  leftEmpty,
  leftToAsk,
  uncomparableKey,
  uncomparableKeyMessage,
  type UncomparableKey,
  type KeyedLookupBy,
  type KeyedRecord,
  type KeysShared,
} from './keyedLookup.js';
import {
  heldForAnExcludedParent,
  heldForExcludedParentsOf,
  heldForExclusionNote,
  lookupsAtExcludedObjects,
  sentAlone,
  untoldNotes,
  untypedFeedItem,
  untypedFeedItemNote,
  type ExcludedParentLookup,
} from './rowsLeftOut.js';
import {
  ReloadTakesAlongError,
  foundUnderThePurge as readUnderThePurge,
  type FoundUnderThePurge,
} from './reloadTakesAlong.js';
import type {
  DeactivatedByReloads,
  FrozenDataset,
  FrozenRecord,
  FrozenRecordTypeRef,
  LoadCreatedRecords,
  LoadJournal,
  PersonContactLink,
  PreviousLoad,
  RecordTypeIdResolver,
  ReferenceIdMappingStore,
} from './types.js';
import {
  DEFAULT_DUPLICATE_ERROR_PATTERNS,
  KEPT_BY_THE_PLATFORM,
  type CalloutMockDetector,
  type FailedRecord,
  type FrozenDmlWriter,
  type FrozenLoadConfig,
  type FrozenLoadProgressEvent,
  type FrozenLoadReport,
  type LoadPlanContext,
  type MissingRequiredField,
  type PerObjectLoadResult,
  type PicklistRule,
  type PlaceholderCreation,
  type PurgeReport,
  type RecordTypeIssue,
  type SafetyTier,
  type SchemaAlignObjectResult,
  type SchemaAlignmentReport,
  type SkippedDuplicate,
  type TargetOrgAccess,
} from './loadTypes.js';
import { ENTRY_GUARDS_STARTED, endOfACheck, sayGuardsRefused } from './loadTierGate.js';

/** Mapping store access required by the loader (engine interface + read). */
export interface LoadMappingStore extends ReferenceIdMappingStore {
  /** The loads the stored mapping records, newest first: what a reload purges. */
  previousLoads(): Promise<PreviousLoad[]>;
  /**
   * Keep, with each load the mapping records, what a reload's purge left on
   * the records of that load it did not delete, by record id: the
   * `LastModifiedDate` the org left on each.
   */
  recordStamps(stamps: Readonly<Record<string, string>>): Promise<boolean>;
  /** What earlier reloads deactivated in place; absent, none is known, and nothing is told by it. */
  deactivatedByReloads?(): Promise<DeactivatedByReloads>;
  readonly filePath: string;
  /**
   * The journal of a load that begins at `startedAt`, which keeps what it
   * creates a batch at a time until its mapping is written: see
   * `LoadJournal`. Absent, a load killed before its end leaves nothing that
   * names what it created.
   */
  journal?(startedAt: Date): LoadJournal;
}

/** Dependencies of {@link FrozenDatasetLoader}. */
export interface FrozenDatasetLoaderDeps {
  orgAccess: Omit<TargetOrgAccess, 'count'>;
  writer: FrozenDmlWriter;
  /**
   * The writer of what a reload gives back on its way out — the statuses its
   * purge set to Draft for deletes that did not come — which a cancel must
   * not stop: `writer` is bound to the load's cancel, and stopped by it,
   * would leave the orders it deactivated as drafts. Absent, `writer` writes
   * it.
   */
  restoringWriter?: FrozenDmlWriter;
  /** What `writer` looks at the records it deletes by: told what a reload's purge has yet to delete. */
  look?: Pick<LookBefore, 'staying' | 'ahead'> & Partial<LookBefore>;
  /**
   * Existing ProductionGuard — tier check on every DML batch, and on the whole
   * load at {@link FrozenDatasetLoader.gateLoad}. Each decision goes to the
   * caller through `onGuardDecision`, and the bridge records the load with it
   * in the audit trail.
   */
  guard: ProductionGuard;
  mockDetector: CalloutMockDetector;
  /** Engine extension point — target RecordType resolution by DeveloperName. */
  recordTypeResolver: RecordTypeIdResolver;
  /**
   * What the target is asked about a record it refused without naming one of
   * its fields (`RefusingRules`). Absent, nothing is, and the record stays refused.
   */
  refusalReads?: RefusalReads;
  /** Engine extension point — referenceId→real-ID persistence (sas). */
  mappingStore: LoadMappingStore;
  config?: FrozenLoadConfig;
  sasGuard?: SasPathGuard;
  /**
   * The target's clock now, as it writes a date. A load the target did not
   * date is dated, by its removal, by this machine's clock read on the
   * target's; a reload's purge reads the target's clock the same way to tell
   * which records of such a load are as it left them. Absent, or unanswered,
   * none of them is, and what the purge leaves on them is not kept as its
   * doing.
   */
  serverTime?: () => Promise<string>;
  /**
   * How a Bulk API job is read back by its id: what an update of an earlier
   * load no answer came for left on its records. Absent, that of a job is
   * read as a change made since.
   */
  ingestJobs?: RunningCallsOrg['ingestJobs'];
  /**
   * For {@link FrozenDatasetLoader.planLoad}: the target's active validation
   * rules on the objects named, as Forge's pre-flight reads them
   * (`readActiveValidationRules`). A preview cannot evaluate a rule, so it
   * lists each beside the object it would insert records of — but for a rule
   * marked `onChangeOnly`, which no insert meets. Without it, none is listed.
   */
  readValidationRules?: (
    objectApiNames: readonly string[],
  ) => Promise<ReadonlyArray<SyncValidationRule & { objectApiName: string; onChangeOnly?: true }>>;
}

/** Options of one load run. */
export interface FrozenLoadOptions {
  orgId: string;
  /** The org's alias, which the English of an entry guard's refusal says (`LoadGuardInput.orgName`). */
  orgName?: string;
  /** Existing safety-tier classification (ProductionGuard). */
  orgTier: SafetyTier;
  /**
   * A replay of a checkpoint the host let into a sandbox marked Staging
   * (`LoadGuardInput.stagingReplay`): the entry guards let its tier through,
   * and Production Guard still judges it as a Staging org.
   */
  stagingReplay?: true;
  dataset: FrozenDataset;
  /** Frozen manifest — its source org is cross-checked by the guards. */
  manifest?: FrozenManifest;
  /** Sas directory (mapping + counting contract). Must be outside the repo. */
  sasDir: string;
  /**
   * Reload without refresh: reuse by identity keys and purge, children
   * before parents, what earlier loads created and this one does not reuse —
   * never a record they linked. Ignored for the purge in pilot mode (a pilot
   * smoke test never reconciles the whole org).
   */
  reload?: boolean;
  /** Pilot mode: load ONE root folder (~2 min smoke test) before the full load. */
  pilot?: { rootReferenceId?: string };
  /**
   * Link, on a first load too, each record the target already holds under
   * the identity keys the configuration names (`identityKeys`), instead of
   * inserting it: what a replay of a checkpoint asked to link records by
   * their fields (`--link Account=AccountNumber`) does from its first load.
   * Only a reload looks records up by them otherwise.
   */
  linkByKeys?: boolean;
  /** By referenceId, what the source held of an identity key the dataset holds otherwise. */
  keysAsHeld?: KeyedLookupBy['asHeld'];
  /**
   * The org the counting contract is filed under in the sas, and names: the
   * load's `orgId` unless given. A replay files it under the Organization Id
   * its target answered with, as it files its mapping, so that the command
   * line and the panel, which register the org under different ids, find it.
   */
  contractOrgId?: string;
  /**
   * Write the fields the target encrypts as the dataset holds them, though
   * its manifest does not say its extraction left out the encrypted fields it
   * read masked (`ManifestCoverage.encryptedNotKept`). Left out otherwise,
   * each listed (`may-hold-masks`): a dataset extracted before SandForge left
   * them out holds the masks a user without View Encrypted Data reads, such
   * as `****1234`, and its load wrote them as values.
   */
  writeEncrypted?: boolean;
  /**
   * The most records the load may insert — the count its preview gave, for
   * one that must write what was previewed and no more. Past it, the load is
   * refused once it has read what it would write, before its first write and
   * a reload's purge: see {@link loadRecordsRefusal}. Absent, no bound.
   */
  maxRecords?: number;
  /** Progress sink — the bridge consumes these callbacks. */
  onProgress?: (event: FrozenLoadProgressEvent) => void;
  /**
   * What Production Guard decided about each DML batch, as it decides it —
   * a refusal included, before the load stops on it. The bridge records the
   * run with the most telling of them.
   */
  onGuardDecision?: (decision: GuardDecision) => void;
  /**
   * The load's cancel. Honoured before each write: the purge of each object,
   * each placeholder, each object of the insert pass — its rows again once
   * its relations were looked up and given their flags back — each pass after
   * it, and in the cycle pass and the statuses, the write of each object. The
   * load then keeps its mapping, once it created or purged a record, and
   * stops with {@link FrozenLoadCancelledError}; nothing after the cancel is
   * written but the statuses a reload's purge set to Draft, given back. The
   * line of what the cancel cut short says what it kept back.
   */
  signal?: AbortSignal;
  /**
   * The lease of the target's automation mute its caller took before the
   * load, which is given back once the last write is through, before the load
   * reads back the record types the target gave: the bypass held no longer
   * than the writes. Its caller gives it back as ever, however the load ends;
   * given back twice, a lease answers the same.
   *
   * Taken before the load, it stands before everything the load reads of the
   * target: a permission set that opens a record type to the user the load
   * writes as is in the describes the load resolves and predicts from, a
   * describe read just after an assignment already saying what it opened.
   */
  lease?: { giveBack: () => Promise<unknown> };
  /**
   * What goes with a reload's purge beside the records the loads before it
   * created: the sweep of what the target's automation made for each of
   * them, as a removal of that load sweeps it, found and judged by its caller
   * before the load and the lease. `first` runs once the purge is planned,
   * before its first delete — what the automation hung under a record of
   * those loads goes before it —, `afterPurge` once its deletes are through,
   * and not after a cancel or a failure. Purged alone, the loads replaced
   * left the tasks a flow had opened on each contact they inserted, one set
   * per load. Ignored for a pilot, which purges nothing.
   *
   * `stillToSweep` names, as the mapping is kept, the loads replaced whose
   * sweep has not taken all it was to: the mapping keeps them once the purge
   * took their records, as a removal keeps the load it took back, for the next
   * sweep of them (`PersistedLoad.earlier`).
   */
  purgeSweep?: {
    first: () => Promise<unknown>;
    afterPurge: () => Promise<unknown>;
    stillToSweep?: () => readonly string[];
  };
  /** Clock injection for deterministic tests. */
  now?: () => Date;
}

/**
 * Options of a preview of a load ({@link FrozenDatasetLoader.planLoad}): a
 * load's, but for what only a write hears — Production Guard's decisions, the
 * cancel, the mute's lease and the sweep around the purge.
 */
export type FrozenLoadPlanOptions = Omit<
  FrozenLoadOptions,
  'onGuardDecision' | 'signal' | 'lease' | 'purgeSweep'
>;

/** What {@link FrozenDatasetLoader.gateLoad} judges of a load, and whom it tells. */
export type FrozenLoadGateOptions = Pick<
  FrozenLoadOptions,
  | 'orgId'
  | 'orgName'
  | 'orgTier'
  | 'stagingReplay'
  | 'dataset'
  | 'manifest'
  | 'reload'
  | 'pilot'
  | 'onProgress'
  | 'onGuardDecision'
>;

/**
 * Two record types of an object the dataset cannot tell apart: one label the
 * source gave two of them, in a dataset whose records kept no name of their
 * record type (`label`), or a name a dataset extracted without namespaces
 * gives two of the target's (`namespace`), each named as the refusal names
 * it. What the panel words the refusal from.
 */
export interface RecordTypesUntold {
  reason: 'label' | 'namespace';
  objectApiName: string;
  /** The label, or the name, the records give their record type. */
  name: string;
  /** The record types that carry it. */
  recordTypes: string[];
}

/** Error thrown when required configuration is missing (actionable). */
export class LoadConfigError extends Error {
  /**
   * What else a preview found a load would be refused for, each under its
   * code, said beside the gaps: set by the preview, which judges the gates
   * that need no plan once the gaps leave it none.
   */
  refusedBeside?: ReadonlyArray<{ code: string; message: string }>;

  constructor(
    message: string,
    /** What the configuration has to declare, each as the message lists it, when it lists any. */
    readonly gaps?: readonly string[],
    /** The record types the dataset cannot tell apart, when that is what refused the load. */
    readonly recordTypesUntold?: RecordTypesUntold,
    /** The identity key no statement compares, when that is what refused the load. */
    readonly uncomparableKey?: UncomparableKey,
  ) {
    super(message);
    this.name = 'LoadConfigError';
  }
}

/**
 * Raised when a load would insert more records than it may
 * (`FrozenLoadOptions.maxRecords`), before anything is written.
 */
export class LoadRecordsExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoadRecordsExceededError';
  }
}

export { ReloadTakesAlongError, type FoundUnderThePurge };

/**
 * The records a load would insert, as its preview counts them: the dataset's
 * records it writes, less those it links, the person accounts' contacts the
 * platform writes with their account apart.
 */
export function loadPlanRecords(plan: Pick<FrozenLoadPlanInfo, 'perObject'>): number {
  return plan.perObject.reduce((sum, object) => sum + object.toInsert, 0);
}

/**
 * Why a load that would insert `records` may not, held to `maxRecords`, or
 * undefined when it may. The bound is a count its preview gave, or one a
 * person typed: whoever knows that a preview counted fewer says that something
 * changed since — run for real, a scope that grew between a count and its run
 * wrote 34,216 records into a client sandbox.
 */
export function loadRecordsRefusal(
  records: number,
  maxRecords: number | undefined,
): string | undefined {
  if (maxRecords === undefined || records <= maxRecords) return undefined;
  return (
    `This load would insert ${records} record(s), more than the ${maxRecords} it may: nothing was ` +
    'written. Its dry run counts them per object: to load them all, give a bound that holds ' +
    'them (--max-total).'
  );
}

/**
 * What a load wrote before a cancel or a failure stopped it, which its error
 * carries, no report following it: per object what it inserted, the
 * placeholders it created, what a reload's purge took, and what its writer
 * sent again for a lock past its inserts — those of the inserts are on each
 * object's result —, and the calls no answer came for, which may have written.
 */
export type LoadWritten = Pick<
  FrozenLoadReport,
  'perObject' | 'placeholders' | 'purge' | 'sentAgainForALock' | 'mayHaveBeenWritten'
> & {
  /** The objects of the dataset it stopped before, with the records it was to insert. Absent when none. */
  notReached?: ReadonlyArray<{ objectApiName: string; records: number }>;
};

/**
 * Raised when the load's cancel stops it between two writes. The mapping is
 * kept by then, so a removal takes back what the load created and a reload
 * finds it — unless it created or purged nothing, and the mapping is left as
 * it was; `written` says what that was, for the audit trail.
 *
 * The message says what the load left and what takes it back, as a failed
 * load's does. It named the reload alone: a cancel that had created 65
 * records read as one only a reload could undo, where a removal took all 65
 * back without loading again.
 */
export class FrozenLoadCancelledError extends Error {
  constructor(
    readonly written: LoadWritten,
    /** Whether the load kept a mapping of its own: false when it created or purged nothing. */
    mappingKept = true,
  ) {
    super(
      mappingKept
        ? `The load was cancelled ${whatTheLoadLeft(written, undefined)}`
        : `The load was cancelled${cancelledBeforeItNamed(written.mayHaveBeenWritten)}`,
    );
    this.name = 'FrozenLoadCancelledError';
  }
}

/**
 * Raised when a load fails once it has created records, or purged some an
 * earlier load created: a Production Guard refusal after some batches, a
 * placeholder the target refused, a write that threw, a pass after the
 * inserts that did. The mapping is kept by then, as at a cancel — with what
 * the load created so far and the target's dates of it — so a removal takes
 * it back and a reload purges it. `written` says what that was, for the audit
 * trail; the cause says why the load failed.
 */
export class FrozenLoadFailedError extends Error {
  /** Whether the mapping names what the load wrote: false when the sas could not be written. */
  readonly mappingKept: boolean;

  constructor(
    cause: unknown,
    readonly written: LoadWritten,
    /** Why the mapping could not be kept, when it could not. */
    notKept?: string,
  ) {
    super(failedLoadMessage(cause, written, notKept), { cause });
    this.name = 'FrozenLoadFailedError';
    this.mappingKept = notKept === undefined;
  }
}

/**
 * What a load that failed once it had written says after why it failed: what
 * it left in the target, and whether the mapping names it. See
 * {@link whatTheLoadLeft}.
 */
function failedLoadMessage(
  cause: unknown,
  written: LoadWritten,
  notKept: string | undefined,
): string {
  return `${extractErrorMessage(cause)}\nThe load failed ${whatTheLoadLeft(written, notKept)}`;
}

/**
 * What a load that stopped once it had written — failed, or cancelled — left
 * in the target: the records it created, per object, and how many of the
 * earlier loads' it purged; and whether the mapping names them, for a removal
 * and a reload, which the panel and the command line both offer. Follows
 * `The load failed ` or `The load was cancelled `.
 */
function whatTheLoadLeft(written: LoadWritten, notKept: string | undefined): string {
  const createdPerObject = new Map<string, number>();
  const count = (objectApiName: string, records: number): void => {
    if (records === 0) return;
    createdPerObject.set(objectApiName, (createdPerObject.get(objectApiName) ?? 0) + records);
  };
  for (const placeholder of written.placeholders) count(placeholder.placeholderObjectApiName, 1);
  for (const object of written.perObject) count(object.objectApiName, object.inserted);
  const created = [...createdPerObject.values()].reduce((sum, n) => sum + n, 0);
  const purged = [
    ...Object.values(written.purge.deleted),
    ...Object.values(written.purge.deactivated),
  ].reduce((sum, n) => sum + n, 0);
  const left = [
    ...(created > 0
      ? [
          `created ${created} record(s) (` +
            [...createdPerObject].map(([object, n]) => `${object}: ${n}`).join(', ') +
            ')',
        ]
      : []),
    ...(purged > 0 ? [`deleted ${purged} record(s) that earlier loads created`] : []),
  ].join(' and ');
  let named: string;
  if (notKept !== undefined) {
    named =
      created > 0
        ? `The mapping could not be written, and nothing names what it created — no removal or reload will find it: ${notKept}`
        : `The mapping could not be written: ${notKept}`;
  } else {
    named =
      created > 0
        ? 'What it created is kept in the mapping: a removal deletes it, and a reload deletes it or finds it again.'
        : 'What the earlier loads created and it did not delete is still named in the mapping, for a removal or the next reload.';
  }
  return left === ''
    ? `before it had written the whole dataset. ${named}`
    : `after it had ${left}. ${named}`;
}

/** What `load` is handed of a load as it runs, to end it however it stops. */
interface RunningLoad {
  /** What a failure keeps, from the load's first write on. */
  load?: LoadInProgress;
  /**
   * End the lines the load left open when it stopped: a reload's, while it
   * reads what it reuses; the alignment's, while it aligns the schema; and
   * from its insert pass on, the line of the object it was writing, when a
   * write of that object's own threw, and the email object's, whose first
   * write is said as a step while some of its emails wait for their task.
   * See `emailsWrittenFirst`.
   */
  endOpenLine?: (stoppedBy: unknown) => void;
}

/**
 * What a load has read before its first write, and what a preview of it
 * reports from: see `prepare`.
 */
interface PreparedLoad {
  /** The loads before it into the target, as the sas mapping records them: what a reload purges. */
  previousLoads: PreviousLoad[];
  /** The dataset, a pilot's root folder only for a pilot. */
  working: FrozenDataset;
  /** The object of each record, by referenceId. */
  refIndex: Map<string, string>;
  /** The person accounts' contacts, each with its account: see `personContactsOf`. */
  personContacts: Map<string, string>;
  /** The objects by insertion group, parents first. */
  groups: string[][];
  /** The objects in insertion order. */
  groupOrder: string[];
  /** The records the platform writes itself, left out. */
  leftToThePlatform: RowsLeftToThePlatform;
  /** The feed items whose type the dataset does not carry, left out. */
  untypedFeedItems: RowsLeftToThePlatform;
  /**
   * The records that cannot be loaded without a record of an object
   * `excludedObjects` leaves out, and what cannot go in without them, left
   * out: see {@link heldForAnExcludedParent}.
   */
  heldForExclusions: RowsLeftToThePlatform;
  /** The dataset without the records left out. */
  loading: FrozenDataset;
  /** What the target already holds of the dataset, by referenceId: found, never written. */
  mapping: Map<string, string>;
  /** The records the load links rather than writes. */
  reused: Set<string>;
  /**
   * Of those, the ones identity keys found — a reload's, and those of an
   * object the platform never deletes, on every load; the others are the
   * catalog's.
   */
  reusedByKeys: ReadonlySet<string>;
  /** Each record's rank among the records of its object in the dataset, 1 first: what `{n}` stands for. */
  ranks: ReadonlyMap<string, number>;
  recordTypeIssues: SchemaAlignmentReport['recordTypeIssues'];
  alignment: SchemaAlignmentReport;
  /** Per object, the records as the target takes them, those hanging from a record left out gone. */
  alignedByObject: Map<string, Array<{ referenceId: string; fields: Record<string, unknown> }>>;
  /** Lookups the target will not take empty, per object. */
  requiredLookups: Map<string, Set<string>>;
  /** Fields no update can set, per object. */
  fixedAtInsert: Map<string, Set<string>>;
  /** The lookups the target filters, per object, with the objects each looks up — from its describe. */
  filteredLookups: Map<string, Array<{ field: string; referenceTo: string[] }>>;
  /** The objects the load sends nothing of, counted as their insert would have counted them. */
  lostObjects: Map<string, PerObjectLoadResult>;
  /** Whether the target has person accounts; unknown when the dataset holds no account. */
  targetHasPersonAccounts: boolean | undefined;
  /** The kind each account of the dataset goes in as, by referenceId: see `personAccountsOf`. */
  accountKindOf: (referenceId: string) => AccountKind;
  /** The placeholders and defaults the required fields take. */
  plans: RequiredFieldPlan[];
  /** Per object of the target with a record type besides Master, what it gives a record sent without one. */
  givenRules: ReadonlyMap<string, GivenRule>;
  /**
   * Why a record the dataset named a record type for, or held on Master, goes
   * without one, by referenceId. A record that holds no `RecordTypeId` at all
   * is not here, and reads `notRead`.
   */
  withoutRecordType: ReadonlyMap<string, WithoutRecordTypeWhy>;
  /** Per object whose identity keys the load looks records up by, the records it does not: see {@link KeysLeftEmpty}. */
  keysLeftEmpty: KeysLeftEmpty[];
  /** Per object, the records sharing a key the target holds fewer of: see {@link KeysShared}. */
  keysShared: KeysShared[];
  /** The prices left out for one a target of one currency takes: see `oneCurrencyPrices.ts`. */
  pricesStoodFor: PricesStoodFor | undefined;
}

/**
 * Records of one object a load does not look up in the target by its identity
 * keys, a key field staying empty in what it writes: the key fields so left,
 * and how many records.
 */
interface KeysLeftEmpty {
  objectApiName: string;
  fields: string[];
  count: number;
}

/**
 * What a load matches records by in the target, of one object: its key
 * fields, the records as the load writes them, what the alignment says a
 * default fills, and the ranks and kinds of account those defaults go by.
 */
interface KeysAsWritten {
  objectApiName: string;
  keyFields: readonly string[];
  records: ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>;
  missingRequired: readonly MissingRequiredField[];
  ranks: ReadonlyMap<string, number>;
  accountKindOf: (referenceId: string) => AccountKind;
}

/** What identity keys matched, as the alignment's line says it, and what they did not ask about. */
interface KeyedLinks {
  /** The records linked, by referenceId. */
  linked: string[];
  /** What the alignment's line says, per object. */
  said: string[];
  /** Per object, the records whose key stays empty in what the load writes. */
  leftEmpty: KeysLeftEmpty[];
  /** Per object, the records sharing a key the target holds fewer of. */
  shared: KeysShared[];
}

/**
 * What the target gives a record of one object created without a record type,
 * as the load holds it: the object's types, named, and the one the describe of
 * the user it writes as says it gives, absent for Master.
 */
interface GivenRule {
  types: readonly RecordTypeAvailability[];
  predicted?: RecordTypeNamed & { basis: RecordTypeGivenBasis };
}

/** What a load says of one object's records without a record type, and the keys they go by. */
interface RecordsGivenAType {
  given: RecordTypeGiven;
  rule: GivenRule;
  keys: string[];
}

/**
 * Of the records `counted` keeps, those that go in without a record type,
 * into an object of the target with a type besides Master: per object, how
 * many and why. A record that goes with a type gets it; one of an object with
 * none besides Master has nothing to say. Told from the rows the load sends,
 * not from what the dataset named: a field the alignment left out goes too.
 */
function recordsGivenAType(
  prepared: Pick<PreparedLoad, 'alignedByObject' | 'givenRules' | 'withoutRecordType'>,
  counted: (referenceId: string) => boolean,
): RecordsGivenAType[] {
  const entries: RecordsGivenAType[] = [];
  for (const [objectApiName, rule] of prepared.givenRules) {
    const keys: string[] = [];
    const why: RecordTypeGiven['why'] = {};
    for (const { referenceId, fields } of prepared.alignedByObject.get(objectApiName) ?? []) {
      if (!leftEmpty(fields.RecordTypeId) || !counted(referenceId)) continue;
      keys.push(referenceId);
      const reason = prepared.withoutRecordType.get(referenceId) ?? 'notRead';
      why[reason] = (why[reason] ?? 0) + 1;
    }
    if (keys.length === 0) continue;
    const { predicted } = rule;
    entries.push({
      given: { objectApiName, rows: keys.length, why, ...(predicted ? { predicted } : {}) },
      rule,
      keys,
    });
  }
  return entries;
}

/** A dataset's record type by its namespace and DeveloperName, as `findRecordTypeByName` reads one. */
function partsOfRef(ref: FrozenRecordTypeRef): RecordTypeNameParts {
  return { namespacePrefix: ref.namespacePrefix, developerName: ref.developerName };
}

/**
 * What the target gives a record whose record type was dropped, as an issue
 * says it: the type by name, and why that one.
 */
function givenRecordTypeWords(given: GivenRecordType | undefined): string {
  if (!given) return "the user's default record type applies";
  if (given.kind === 'master') return 'the target leaves it on Master for that user';
  const { developerName } = given.info;
  return given.basis === 'userDefault'
    ? `the target gives it ${developerName}, the user's default record type`
    : `the target gives it ${developerName}, the only other record type open to the user`;
}

/** What a load that fails part way has to keep, handed over by the load before its first write. */
interface LoadInProgress {
  /** Keep its mapping, with what it created so far and the target's dates of it. */
  keepMapping(): Promise<void>;
  /** Whether its mapping was kept already: as it ended, or at a cancel. */
  mappingKept(): boolean;
  /** Whether it created a record, or purged one an earlier load created. */
  wroteSome(): boolean;
  /** What it wrote so far, for the audit trail. */
  written: LoadWritten;
}

/**
 * Whether a reload's purge counts a record of an object purged: one still
 * among its failures was not; any other it sent was, deleted, found gone, or
 * taken along.
 */
function purgeCounts(purge: PurgeReport): (objectApiName: string, id: string) => boolean {
  return (objectApiName, id) =>
    !purge.failures.some(
      (failure) =>
        failure.objectApiName === objectApiName && recordKey(failure.recordId) === recordKey(id),
    );
}

/**
 * Keep the mapping of a load that failed once it had written — unless its end
 * kept it already — and the error it then ends with.
 */
async function keptAfterFailure(
  cause: unknown,
  load: LoadInProgress,
): Promise<FrozenLoadFailedError> {
  if (!load.mappingKept()) {
    try {
      await load.keepMapping();
    } catch (err: unknown) {
      return new FrozenLoadFailedError(cause, load.written, extractErrorMessage(err));
    }
  }
  return new FrozenLoadFailedError(cause, load.written);
}

/**
 * The refusal of a dataset whose records of `objectApiName` name their record
 * type by `label`, which the record types `sharing` carry in the source: which
 * one each record had cannot be told.
 */
function labelSharedBy(
  objectApiName: string,
  label: string,
  sharing: readonly FrozenRecordTypeRef[],
): LoadConfigError {
  const names = sharing.map((rt) => qualifiedRecordTypeName(rt.namespacePrefix, rt.developerName));
  return new LoadConfigError(
    `The dataset's ${objectApiName} records name record type "${label}" by its label, ` +
      `which ${names.join(' and ')} ` +
      `share in the source: which one each record had cannot be told, the dataset having ` +
      `been extracted before SandForge kept each record's record type by its name. Extract ` +
      `the dataset again. Nothing was written.`,
    undefined,
    { reason: 'label', objectApiName, name: label, recordTypes: names },
  );
}

/**
 * The first record of `dataset` that names its record type by a label two
 * record types of its object share in the source, and keeps no name of it:
 * the load's refusal of it ({@link labelSharedBy}). Read from the dataset
 * alone, before anything is asked of the target.
 */
function recordTypeLabelUntold(dataset: FrozenDataset): LoadConfigError | undefined {
  for (const { objectApiName, records } of dataset.objects) {
    const types = dataset.recordTypes[objectApiName] ?? [];
    if (types.length < 2) continue;
    for (const record of records) {
      const label = record.fields.RecordTypeId;
      if (typeof label !== 'string' || label === '') continue;
      if (record.recordTypeDeveloperName !== undefined) {
        const named = findRecordTypeByName(record.recordTypeDeveloperName, types, partsOfRef);
        if (named && 'found' in named) continue;
      }
      const sharing = types.filter((rt) => rt.name === label);
      if (sharing.length > 1) return labelSharedBy(objectApiName, label, sharing);
    }
  }
  return undefined;
}

/** A cycle FK nullified at pass 1, to patch at pass 2. */
interface PendingFk {
  objectApiName: string;
  /** referenceId of the CHILD record carrying the FK. */
  referenceId: string;
  field: string;
  /** referenceId carried by the FK at pass 1. */
  targetReferenceId: string;
}

/** The object a contact role is of, whose insert with its contact writes one. */
const OPPORTUNITY = 'Opportunity';

/** Recover the object API name from a mapping key (record or placeholder). */
function objectFromMappingKey(referenceId: string): string {
  if (referenceId.startsWith(PLACEHOLDER_KEY_PREFIX)) {
    // Format: placeholder:<targetObject>:<Object.field>
    return referenceId.split(':')[1] ?? 'Unknown';
  }
  const dash = referenceId.lastIndexOf('-');
  return dash > 0 ? referenceId.slice(0, dash) : 'Unknown';
}

/** Ids per `IN` list in the load's own reads of the target. */
const ID_IN_CHUNK = 200;

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** The audit dates a target may let the running user set on the records it creates. */
const AUDIT_DATE_FIELDS = ['CreatedDate', 'LastModifiedDate'] as const;

/**
 * The columns the dates of the load's records are read back by, tried in
 * turn, as a Forge run reads its own: when each was created and last
 * modified, and its system stamp; or, for an object that keeps no
 * `LastModifiedDate`, the system stamp alone.
 */
const WRITTEN_DATE_COLUMNS: readonly (readonly string[])[] = [
  ['CreatedDate', 'LastModifiedDate', 'SystemModstamp'],
  ['SystemModstamp'],
];

/** A date the org wrote, in epoch milliseconds; NaN when there is none to read. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/**
 * What a reload does with the records the loads before it created: purges
 * the ones it does not reuse, and keeps as created by its own chain the ones
 * it does.
 */
interface PurgePlan {
  /** Per object, the ids to purge. */
  residuals: Map<string, string[]>;
  /**
   * Per record to purge, by record key: the latest `LastModifiedDate` it may
   * carry and still be as its load left it — the target's date of that load's
   * last write, or a later one a removal or a reload of it left on the record.
   * Absent for a record of a load the target did not date.
   */
  datedBy: Map<string, number>;
  /** Per record to purge of a load with an update no answer came for, that load. */
  updatedBy: Map<string, PreviousLoad>;
  /** The keys of this load's mapping that name a record an earlier load created. */
  carried: LoadCreatedRecords[];
  /** Per object, records of a mapping that does not say what its load created, left in place. */
  leftUnrecorded: Record<string, number>;
  /**
   * Per object, records earlier loads created that this one does not find
   * again, left in place: the platform does not delete them.
   */
  keptByThePlatform: Record<string, number>;
  /** Per object, records left in place under records the purge deactivates: see {@link keptUnderDeactivated}. */
  keptUnderDeactivated?: Record<string, number>;
  /** What hangs from those and no load of the sas wrote: see {@link OthersUnderKept}. */
  othersUnderKept?: FrozenOthersUnderKept;
  /** Of the contacts to deactivate, a person account's by id, with that account's: see {@link PersonContactsKept}. */
  personAccounts: ReadonlyMap<string, string>;
  /** The keys of those, and of the contacts that go with a person account it deletes. */
  personContacts: ReadonlySet<string>;
}

/** A record of an earlier load the purge set to Draft for its delete, and the status it had. */
interface DraftedResidual {
  objectApiName: string;
  id: string;
  /** The Draft status it was set to. */
  draft: string;
  /** The status it had, and gets back if it stays in the org. */
  status: string;
  /**
   * Whether it was as its load left it when the purge set it to Draft: only
   * then is what the purge leaves on it stamped as the purge's doing. A change
   * someone made stays a change.
   */
  unchanged: boolean;
}

/** Whether a delete's answer purged the record: deleted, or already gone. */
function purgedBy(outcome: OperationOutcome): boolean {
  return outcome.success || outcome.errors.some((e) => e.includes('ENTITY_IS_DELETED'));
}

/** What a reload's purge did when it sent again what the target had refused. */
interface PurgeSecondTry {
  /** Records sent again. */
  tried: number;
  /** Of those, the ones deleted, or found gone, by that try. */
  went: number;
}

/**
 * What the purge's line says of its second try: how many records the target
 * refused at first were sent again, and how many of them went. Nothing when
 * none was.
 */
function secondTryNote(secondTry: PurgeSecondTry): string {
  if (secondTry.tried === 0) return '';
  const refusedAgain = secondTry.tried - secondTry.went;
  const parts = [
    secondTry.went > 0 ? `${secondTry.went} went` : '',
    refusedAgain > 0 ? `${refusedAgain} refused again` : '',
  ].filter(Boolean);
  return ` — ${secondTry.tried} refused at first, sent again once the rest had gone: ${parts.join(', ')}`;
}

/**
 * List among the purge's failures a record it set to Draft and leaves there:
 * with the delete the target refused it, when it did, or on its own.
 */
function leftAtDraft(purge: PurgeReport, record: DraftedResidual, reason: string): void {
  const detail =
    `Status set to ${record.draft} for the purge, and left there: ${record.status} could ` +
    `not be given back — ${reason}`;
  const refused = purge.failures.find(
    (failure) =>
      failure.objectApiName === record.objectApiName &&
      recordKey(failure.recordId) === recordKey(record.id),
  );
  if (refused) refused.errors = [...refused.errors, detail];
  else {
    purge.failures.push({
      objectApiName: record.objectApiName,
      recordId: record.id,
      errors: [detail],
    });
  }
}

/** A status set aside at insert, to apply once the record is in. */
interface DeferredStatus {
  objectApiName: string;
  referenceId: string;
  /** The status it went in at. */
  draft: string;
  status: string;
}

/** One object's results, from two insert calls made for it. */
function mergeResults(
  first: PerObjectLoadResult,
  second: PerObjectLoadResult,
): PerObjectLoadResult {
  const notInserted = (first.notInserted ?? 0) + (second.notInserted ?? 0);
  const writtenWithoutFields = [first.writtenWithoutFields, second.writtenWithoutFields].reduce<
    FrozenWrittenWithoutFields | undefined
  >((sum, written) => (written ? addWrittenWithoutFields(sum, written) : sum), undefined);
  const sentAgainForALock = [first.sentAgainForALock, second.sentAgainForALock].reduce<
    SentAgainForALock | undefined
  >(
    (sum, sent) =>
      sent
        ? {
            rows: (sum?.rows ?? 0) + sent.rows,
            written: (sum?.written ?? 0) + sent.written,
            stillLocked: (sum?.stillLocked ?? 0) + sent.stillLocked,
          }
        : sum,
    undefined,
  );
  return {
    objectApiName: second.objectApiName,
    fromFiles: first.fromFiles + second.fromFiles,
    inserted: first.inserted + second.inserted,
    reused: first.reused + second.reused,
    skippedDuplicates: [...first.skippedDuplicates, ...second.skippedDuplicates],
    failed: [...first.failed, ...second.failed],
    ...(writtenWithoutFields ? { writtenWithoutFields } : {}),
    ...(notInserted > 0 ? { notInserted } : {}),
    ...(sentAgainForALock ? { sentAgainForALock } : {}),
    // Of the prices, those that use the standard one are all in the second.
    ...(second.pricesAtStandard ? { pricesAtStandard: second.pricesAtStandard } : {}),
  };
}

/**
 * What became of the records of one object's insert the target refused
 * because it could not lock a record their write needed, which the writer
 * sent again on their own (`OperationOutcome.lockResends`): each by its last
 * answer, the one a write of it again without a refused field gave when it
 * went so. Undefined when none met the lock. The writer said them in the log
 * alone, and a load that met the lock and wrote every record read as one
 * that never met it.
 *
 * @param last - Each such record's last answer, by its key.
 */
function sentAgainForALockOf(
  last: ReadonlyMap<string, OperationOutcome>,
): SentAgainForALock | undefined {
  if (last.size === 0) return undefined;
  let written = 0;
  let stillLocked = 0;
  for (const outcome of last.values()) {
    if (outcome.success) written++;
    else if (refusedForALock(outcome.errors, outcome.errorDetails)) stillLocked++;
  }
  return { rows: last.size, written, stillLocked };
}

/**
 * Per object and field, the referenceIds of the records the target took once
 * written again without the field: what the counting contract names for the
 * verification (`CountingContractEntry.writtenWithout`).
 */
type WrittenWithout = Map<string, Map<string, string[]>>;

/**
 * What a line says of the writes a cancel kept from the target: an object's
 * rows not inserted, or what a step of the load did not do — `done` names it:
 * the residuals not purged, the links not resolved, the statuses not applied.
 */
function keptBackByTheCancel(count: number, done = 'inserted'): string {
  return count > 0 ? `, ${count} not ${done}: the load was cancelled first` : '';
}

/**
 * What a line says of the writes a failure of the load kept from the target:
 * an object's rows not inserted, or what a step of the load did not do —
 * `done` names it, as for {@link keptBackByTheCancel}.
 */
function keptBackByTheFailure(count: number, done = 'inserted'): string {
  return count > 0 ? `, ${count} not ${done}: the load failed` : '';
}

/**
 * How a step of the load ends — a reload's purge, the placeholders, a pass
 * after the inserts: failed when the target refused one of its writes, which
 * is what there is to act on; stopped when the cancel kept some of them from
 * the target; done otherwise. Ended done, a step the cancel cut short read as
 * one that had done all it had to.
 */
function endOfAStep(refused: number, keptBack: number): FrozenLoadProgressEvent['status'] {
  if (refused > 0) return 'error';
  return keptBack > 0 ? 'stopped' : 'done';
}

/**
 * A step of the load — a reload's purge, the placeholders, a pass after the
 * inserts — as the line that ends it says it.
 */
interface StepEnd {
  phase: FrozenLoadProgressEvent['phase'];
  progress: number;
  /** What it did, and what it could not: `Pass 2: 1 resolved, 0 unresolved`. */
  did: string;
  /** How many of its writes the target refused, or it could not make. */
  refused: number;
  /** How many of its writes no answer came for: the cancel, or a failure, kept them back. */
  notDone: number;
  /** What those would have done, as its line says it: `resolved`, `purged`. */
  done: string;
  /** What it says last, of the records it left alone. */
  notes?: string;
}

/**
 * The line that ends a step of the load: what it did, the writes it did not
 * make — kept from the target by the cancel, or, when a write of its own
 * threw (`failedOn`), by the failure the load ends on — and, for a failure,
 * why, as an object whose write threw ends. Left at the step that began it, a
 * step that threw read as one still going beside the failure, and what it had
 * done went unsaid.
 */
function endOfTheStep(step: StepEnd, failedOn?: { cause: unknown }): FrozenLoadProgressEvent {
  const { phase, progress, did, refused, notDone, done, notes = '' } = step;
  if (failedOn) {
    return {
      phase,
      status: 'error',
      progress,
      message:
        `${did}${keptBackByTheFailure(notDone, done)}${notes}` +
        ` — ${extractErrorMessage(failedOn.cause)}`,
    };
  }
  return {
    phase,
    status: endOfAStep(refused, notDone),
    progress,
    message: `${did}${keptBackByTheCancel(notDone, done)}${notes}`,
  };
}

/**
 * A pass after the inserts as it goes: its report, filled write by write, and
 * how many of its writes no answer came for yet — the links, statuses or
 * records it had to write, all of them until its first answer. Handed to the
 * pass rather than returned by it: a pass that threw returned nothing, and
 * its line could say neither what it had done nor what it had not.
 */
interface PassSoFar<Report> {
  report: Report;
  /**
   * Once the pass ends, the writes the load's cancel kept from the target —
   * the load's writer answers every other; once it throws, the ones of the
   * write that threw and of the writes after it.
   */
  unanswered: number;
}

/** What looking up one object of the catalog in the target found. */
interface CatalogLookup {
  objectApiName: string;
  /** How many of the dataset's records of it the load links to the target's. */
  linked: number;
  /** Why the target could not be asked, when it could not: it lacks the object, say. */
  notAsked?: string;
}

/**
 * What became of the person accounts' contacts a load holds: each linked to
 * the contact the platform wrote with its account, sent as a contact of its
 * own where the target wrote none, or not sent at all, and why.
 */
interface PersonContactOutcome {
  /** The contacts linked, by their referenceId, each with its account's. */
  linked: Map<string, string>;
  /** The contacts sent as contacts of their own, by their referenceId, each with why. */
  own: Map<string, FrozenLoadReport['personContact']['sent'][number]>;
  /** The contacts never sent — their account is not in the target — each with why. */
  unlinked: FrozenLoadReport['personContact']['unresolved'];
}

/** What a person account's contact became, as its link says it, when it was not linked. */
const PERSON_CONTACT_FATE = {
  accountNotInDataset: 'its person account is not in the dataset',
  accountNotLoaded: 'person account was not loaded (see perObject failures/skips)',
  noPersonAccounts:
    'the target org has no person accounts: it holds the account as a business account, ' +
    'which takes the contact as one of its own',
  businessAccount:
    'the target holds the account as a business account, which takes the contact as one of its own',
} as const;

/**
 * Why a person account's contact the load did not send was not written, as
 * the contact object's failures say it: the same words for each contact of
 * one cause, which the Load tab counts under one reason.
 */
function personContactNotWritten(link: PersonContactOutcome['unlinked'][number]): string {
  return link.accountReferenceId === ''
    ? "Not written: a person account's contact goes in with its account, which the dataset does not hold"
    : "Not written: a person account's contact goes in with its account, which the load did not write";
}

/**
 * The contacts of the person accounts the dataset holds, by referenceId, each
 * with the referenceId of its account — `''` when the dataset does not hold
 * it: the contacts the sidecar names, and any contact the dataset flags a
 * person account's (`isPersonAccountRow`), by its `AccountId`.
 *
 * The platform writes a person account's contact itself as it takes the
 * account, and links the two by the account's `PersonContactId`, which no
 * insert and no update sets (`personAccountWriteEdges`). The load inserted
 * the contact's row as any other, then sent the account an update of that
 * field, which the platform refuses whoever sends it: no link could be made,
 * and the verification found every person account without it. Sent beside
 * the platform's, the row would be refused by the account it names: the
 * platform's contact "is the only contact record that can be associated
 * directly with the person account" (SOAP API Developer Guide, "Person
 * Account Record Types"). So each is linked to the platform's contact where
 * its account got one, and sent as a contact of its own where the target
 * holds its account as a business account, which takes it as it takes any
 * contact (`linkPersonContacts`). A link whose contact the dataset does not
 * hold — out of a pilot's root folder — is not this load's: no record it
 * writes names that contact.
 */
function personContactsOf(
  dataset: FrozenDataset,
  refIndex: ReadonlyMap<string, string>,
): Map<string, string> {
  const contacts = new Map<string, string>();
  for (const { accountReferenceId, contactReferenceId } of dataset.personContactSidecar ?? []) {
    if (refIndex.get(contactReferenceId) !== CONTACT) continue;
    contacts.set(contactReferenceId, accountReferenceId);
  }
  for (const record of dataset.objects.find((o) => o.objectApiName === CONTACT)?.records ?? []) {
    if (contacts.has(record.referenceId) || !isPersonAccountRow(record.fields)) continue;
    const account = record.fields.AccountId;
    contacts.set(
      record.referenceId,
      typeof account === 'string' && refIndex.get(account) === ACCOUNT ? account : '',
    );
  }
  return contacts;
}

/**
 * The person accounts of a dataset, by referenceId: the accounts the sidecar
 * names with their contact, the accounts the dataset flags a person
 * account's, and the accounts that hold a last name.
 *
 * The flag (`IsPersonAccount`) is cleared by the rules unless one keeps it,
 * as every field no rule names is: a frozen dataset of an org with person
 * accounts held it empty on every account. A last name tells them apart all
 * the same: a business account holds none — null in the source, and null in
 * the dataset, which leaves nulls as they are — and a person account always
 * holds one, which the rules clear to an empty value or make up.
 */
function personAccountsOf(dataset: FrozenDataset): Set<string> {
  const persons = new Set<string>();
  for (const { accountReferenceId } of dataset.personContactSidecar ?? []) {
    if (accountReferenceId !== '') persons.add(accountReferenceId);
  }
  for (const record of dataset.objects.find((o) => o.objectApiName === ACCOUNT)?.records ?? []) {
    const lastName = record.fields.LastName;
    if (isPersonAccountRow(record.fields) || (lastName !== null && lastName !== undefined)) {
      persons.add(record.referenceId);
    }
  }
  return persons;
}

export class FrozenDatasetLoader {
  private readonly config: FrozenLoadConfig;
  /** The validation rules of the target that refuse the load's records, read when one does. */
  private readonly refusingRules: RefusingRules;
  private readonly sasGuard: SasPathGuard;
  /**
   * Where the load under way keeps what it creates, a batch at a time, until
   * its mapping is written (`LoadMappingStore.journal`): its mapping was kept
   * at its end, a cancel or a failure only, and a load whose process was
   * killed left its records in the target with nothing naming them.
   */
  private journal: LoadJournal | undefined;
  /**
   * What the updates and the purge's deletes of the load under way met of
   * the target's record locks, as {@link updateRecords} and
   * {@link deleteRecords} hand it their answers: what its report says of
   * them (`sentAgainForALock`).
   */
  private lockResent: LockResentWrites | undefined;
  /** The load's updates of its own records, and what someone set of them meanwhile: see {@link updateOwn}. */
  private own: OwnRecords | undefined;
  private targetClock = new OrgClock({});

  constructor(private readonly deps: FrozenDatasetLoaderDeps) {
    this.config = deps.config ?? {};
    this.refusingRules = new RefusingRules(deps.refusalReads);
    this.sasGuard = deps.sasGuard ?? new SasPathGuard();
  }

  /**
   * What stands in a load's way before anything is taken for it, for its host
   * to pass before the checkpoint asked first and the mute's lease: the entry
   * guards, then Production Guard's question about the whole load, once.
   *
   * Both came after them, inside the load. A sandbox marked Staging, which the
   * entry guards refuse, had a checkpoint of the tables it would have written
   * taken and the bypass assigned, for a load that wrote nothing. And the
   * guard, consulted batch by batch, would have asked under the lease. It
   * judges every batch still, and a load refuses what it refuses; a question
   * answered here is answered for them, by the host (`withGivenAnswer`).
   *
   * A stock guard asks nothing here: the entry guards let through only the
   * tiers it asks nothing of. The question is for a guard a host injects.
   *
   * @returns What the guard decided: told to `onGuardDecision` too.
   * @throws {LoadGuardError} When an entry guard or the guard refuses the
   *   load, or its question is declined: nothing was taken, nothing written.
   */
  async gateLoad(options: FrozenLoadGateOptions): Promise<GuardDecision> {
    try {
      await this.passEntryGuards(options);
    } catch (err: unknown) {
      // Said here, a load that passes its guards says them once, as it starts.
      sayGuardsRefused(options.onProgress, err);
      throw err;
    }
    // What the dataset alone refuses, before the mute and the checkpoint are
    // taken for it, on the line the load would have said it on. Run for real
    // on a trap org, a load refused for a record type label two types shared
    // had assigned the bypass first, and taken it back, for a load that wrote
    // nothing; refused three times, three times.
    let scoped = options.dataset;
    if (options.pilot) {
      try {
        scoped = this.filterPilotScope(options.dataset, options.pilot.rootReferenceId);
      } catch (err: unknown) {
        options.onProgress?.({
          phase: 'pilot',
          status: 'started',
          progress: 3,
          message: 'Selecting the root folder',
        });
        options.onProgress?.(endOfACheck('pilot', 4, 'Root folder not selected', err));
        throw err;
      }
    }
    const untold = recordTypeLabelUntold(scoped);
    if (untold) {
      options.onProgress?.({
        phase: 'align',
        status: 'started',
        progress: 12,
        message: 'Resolving record types',
      });
      options.onProgress?.(endOfACheck('align', 20, 'Schema not aligned', untold));
      throw untold;
    }
    const purges = options.reload === true && !options.pilot;
    return this.consultGuard(options, {
      orgId: options.orgId,
      orgTier: options.orgTier,
      operation: purges ? 'delete' : 'insert',
      objectName: options.dataset.objects
        .filter((object) => object.records.length > 0)
        .map((object) => object.objectApiName)
        .join(', '),
      recordCount: { atMost: datasetRecordCount(options.dataset) },
      module: 'frozendataset',
    });
  }

  /** The entry guards of a load: refusal is actionable, never a DML on the source. */
  private passEntryGuards(options: FrozenLoadGateOptions): Promise<void> {
    return assertLoadGuards({
      orgId: options.orgId,
      ...(options.orgName !== undefined ? { orgName: options.orgName } : {}),
      orgTier: options.orgTier,
      ...(options.stagingReplay ? { stagingReplay: true } : {}),
      dataset: options.dataset,
      manifest: options.manifest,
      mockDetector: this.deps.mockDetector,
      protectedOrgIds: this.config.protectedOrgIds,
    });
  }

  /**
   * Load (or reload) the frozen dataset into the target sandbox.
   *
   * A load that fails once it has created records, or purged some an earlier
   * load created, keeps its mapping as a cancelled one does and ends with
   * {@link FrozenLoadFailedError}. Kept only at its end and at a cancel, a
   * load that failed part way was named nowhere: no reload purged what it
   * wrote, no removal could take it back, and the next load did not know it.
   * One that fails before it created or purged a record leaves the mapping as
   * it was, and ends with what it failed on.
   */
  async load(options: FrozenLoadOptions): Promise<FrozenLoadReport> {
    const running: RunningLoad = {};
    try {
      return await this.loadKeeping(options, running);
    } finally {
      // Gone once the mapping holds what it named; kept when it names
      // records no mapping does, which are then read as a load that stopped.
      await this.journal?.close().catch(() => undefined);
      this.journal = undefined;
      this.lockResent = undefined;
      this.own = undefined;
    }
  }

  /** {@link load}, a failure once it wrote keeping what it wrote. */
  private async loadKeeping(
    options: FrozenLoadOptions,
    running: RunningLoad,
  ): Promise<FrozenLoadReport> {
    try {
      return await this.loadInto(options, running);
    } catch (err: unknown) {
      // A read of a reload's reuse, or of the alignment, that threw left its
      // line at the step that began it, as a write of an object's own that
      // threw left the object's line at the step that began its turn; and a
      // failure between the email object's first write and the task object's
      // turn left that object's line open, its last word the step its first
      // write said: what it inserted, and what it held back, went unsaid.
      // Each ends on its line.
      running.endOpenLine?.(err);
      const load = running.load;
      if (err instanceof FrozenLoadCancelledError || !load?.wroteSome()) throw err;
      throw await keptAfterFailure(err, load);
    }
  }

  /**
   * What a load with these options would do, read from the target and the
   * sas with nothing written: the entry guards, what the target already holds
   * — what a reload's identity keys find, the catalog — the schema alignment,
   * the required fields, and on a reload, what its purge would take of the
   * loads before it. Per object: the records it would insert, those it would
   * link, the fields it would drop, the picklist values it would rewrite, the
   * records it would not send, and what it would purge or deactivate.
   *
   * It reads what the load reads before its first write, through the same
   * code (`prepare`), so a preview and the load that follows it count alike —
   * but for what only a write tells: a record the target refuses, a duplicate
   * it skips, a relation the platform writes with the record it goes with.
   * Of what refuses records, it lists the target's active validation rules on
   * each object it would insert records of, which it cannot evaluate, or says
   * why the target would not list them.
   *
   * @throws What the load would be refused before its first write, as it
   *   would be: an entry guard, a required field the configuration leaves
   *   uncovered, a read of the target that fails.
   */
  async planLoad(options: FrozenLoadPlanOptions): Promise<FrozenLoadPlanInfo> {
    const now = options.now ?? (() => new Date());
    const emit = (event: FrozenLoadProgressEvent): void => options.onProgress?.(event);
    const prepared = await this.prepare(options, emit, {});
    // A pilot's reload purges nothing, as its load does not.
    const purge =
      options.reload && !options.pilot
        ? await this.planPurge(options.orgId, prepared.previousLoads, prepared)
        : undefined;
    if (purge) {
      const along = await this.foundUnderThePurge(
        options.orgId,
        purge,
        prepared.mapping,
        prepared.refIndex,
      );
      if (along.length > 0) throw new ReloadTakesAlongError(along);
    }
    const held = await this.withRecordsHeld(options, prepared);
    const sent = recordsAsSent(held, this.config.requiredFieldDefaults);
    const plan = loadPlanOf(held, purge, {
      orgId: options.orgId,
      mode: { pilot: options.pilot !== undefined, reload: options.reload === true },
      plannedAt: now().toISOString(),
      undeletableObjects: this.config.undeletableObjects ?? {},
      requiredFieldDefaults: this.config.requiredFieldDefaults ?? {},
      excludedObjects: this.config.excludedObjects ?? [],
      relationCurrency: await relationCurrencyOf(prepared.alignedByObject, {
        runningUser: () => this.runUserIdOf(options.orgId),
        query: (soql) => this.deps.orgAccess.query(options.orgId, soql),
      }),
      pricesAtStandard: await pricesAtStandardOfTheLoad(
        held,
        sent,
        this.pricedTarget(options.orgId),
      ),
      sent,
    });
    return this.withValidationRules(plan);
  }

  /** The target as the prices of a load ask it: see `loadPricesHeld.ts`. */
  private pricedTarget(orgId: string): PricedTarget {
    return {
      query: (soql) => this.deps.orgAccess.query(orgId, soql),
      describe: () => this.deps.orgAccess.describe(orgId, PRICEBOOK_ENTRY_OBJECT),
      runningUser: () => this.runUserIdOf(orgId),
    };
  }

  /**
   * `prepared`, the relations the target holds already of the contacts the
   * load reuses, and the prices it holds of its products, counted among the
   * records it found: see `relationsHeldOfTheLoad`, `pricesHeldOfTheLoad`.
   * Those an earlier load wrote are not, of a reload, whose purge takes them
   * first.
   */
  private async withRecordsHeld(
    options: Pick<FrozenLoadOptions, 'orgId' | 'reload' | 'pilot'>,
    prepared: PreparedLoad,
  ): Promise<PreparedLoad> {
    const { alignedByObject, mapping, reused, reusedByKeys, previousLoads } = prepared;
    const relations = alignedByObject.get(ACCOUNT_CONTACT_RELATION) ?? [];
    const prices = alignedByObject.get(PRICEBOOK_ENTRY_OBJECT) ?? [];
    if (relations.length + prices.length === 0) return prepared;
    const purged = new Set<string>();
    for (const previous of options.reload && !options.pilot ? previousLoads : []) {
      const created = previous.created && new Set(previous.created.flatMap((o) => o.referenceIds));
      for (const [key, id] of previous.mapping) {
        const of = objectFromMappingKey(key);
        if (of !== ACCOUNT_CONTACT_RELATION && of !== PRICEBOOK_ENTRY_OBJECT) continue;
        if (created?.has(key) !== false) purged.add(id.slice(0, 15));
      }
    }
    const { refIndex } = prepared;
    const { query, describe } = this.pricedTarget(options.orgId);
    const inTheTarget = { mapping, reused, purged, query };
    const held = await relationsHeldOfTheLoad({ relations, ...inTheTarget });
    const priced = await pricesHeldOfTheLoad({ prices, refIndex, describe, ...inTheTarget });
    if (held.size + priced.size === 0) return prepared;
    return {
      ...prepared,
      reused: new Set([...reused, ...held, ...priced]),
      reusedByKeys: new Set([...reusedByKeys, ...held]),
    };
  }

  /**
   * The plan with the target's active validation rules on each object it
   * would insert records of, or why the target would not list them. Run on a
   * client sandbox, three loads in a row were refused by three rules of the
   * accounts, one after the other — a required business family, then a
   * country, then an industry — each fixed rule showing the next: a preview
   * cannot evaluate them, but it can name them all before the first load.
   *
   * Every record it lists them for is inserted: a rule whose formula holds
   * only on a change of a record is named apart, not listed — run on a large
   * client sandbox, the preview listed fourteen rules of the invoices, most of
   * them `ISCHANGED` and `PRIORVALUE` guards. And the objects that receive
   * only a placeholder have theirs listed with it: a placeholder goes in with
   * its name alone, and one refused stops the load.
   */
  private async withValidationRules(plan: FrozenLoadPlanInfo): Promise<FrozenLoadPlanInfo> {
    const read = this.deps.readValidationRules;
    const inserted = plan.perObject.filter((o) => o.toInsert > 0).map((o) => o.objectApiName);
    const asked = [
      ...new Set([...inserted, ...plan.placeholders.map((p) => p.placeholderObjectApiName)]),
    ];
    if (!read || asked.length === 0) return plan;
    const byObject = new Map<string, SyncValidationRule[]>();
    const onChange = new Map<string, string[]>();
    try {
      for (const { objectApiName, onChangeOnly, ...rule } of await read(asked)) {
        if (onChangeOnly) {
          onChange.set(objectApiName, [...(onChange.get(objectApiName) ?? []), rule.name]);
        } else {
          byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), rule]);
        }
      }
    } catch (err: unknown) {
      return { ...plan, validationRulesUnread: extractErrorMessage(err) };
    }
    const listedWithTheirObject = new Set(inserted);
    return {
      ...plan,
      perObject: plan.perObject.map((o) => {
        if (o.toInsert === 0) return o;
        const rules = byObject.get(o.objectApiName) ?? [];
        const leftOut = onChange.get(o.objectApiName) ?? [];
        return {
          ...o,
          ...(rules.length > 0 ? { validationRules: rules } : {}),
          ...(leftOut.length > 0 ? { validationRulesOnChange: leftOut } : {}),
        };
      }),
      placeholders: plan.placeholders.map((p) => {
        const rules = listedWithTheirObject.has(p.placeholderObjectApiName)
          ? []
          : (byObject.get(p.placeholderObjectApiName) ?? []);
        return rules.length > 0 ? { ...p, validationRules: rules } : p;
      }),
    };
  }

  /**
   * What a load reads before its first write, and all a preview of it reads:
   * the entry guards, the mapping of the loads before it, a pilot's root
   * folder, what the target already holds — what a reload's identity keys
   * find, then the catalog — the record types and the schema alignment, and
   * the required fields the configuration has to cover. Writes nothing: a
   * load's first write, and its cancel's first check, come after it.
   */
  private async prepare(
    options: FrozenLoadOptions,
    emit: (event: FrozenLoadProgressEvent) => void,
    running: RunningLoad,
  ): Promise<PreparedLoad> {
    const { orgId } = options;

    // 1. Entry guards — refusal is actionable, never a DML on the source.
    //    One that refuses the load ends their line failed, with why.
    emit(ENTRY_GUARDS_STARTED);
    try {
      await this.passEntryGuards(options);
    } catch (err: unknown) {
      emit(endOfACheck('guards', 2, 'Safety checks not passed', err));
      throw err;
    }
    emit({ phase: 'guards', status: 'done', progress: 2, message: 'Safety checks passed' });

    // What the loads before it wrote, as the sas's mapping records them — what
    // a reload purges — read on a line of its own, which a mapping the load
    // cannot read ends failed, with why. Read with no line open, such a
    // mapping showed only in the error banner, the Load tab's last line
    // saying the entry guards had passed.
    emit({
      phase: 'mapping',
      status: 'started',
      progress: 2,
      message: 'Reading the mapping of earlier loads',
    });
    const previousLoads = await this.deps.mappingStore.previousLoads().catch((err: unknown) => {
      emit(endOfACheck('mapping', 3, 'Mapping not read, nothing written', err));
      throw err;
    });
    emit({
      phase: 'mapping',
      status: 'done',
      progress: 3,
      message: `Mapping read: ${previousLoads.length} earlier load(s)`,
    });

    // 2. Pilot scope — one root folder: its descendants plus the reference
    //    records it (transitively) points at — on a line of its own, which
    //    ends failed, with why, when the configuration cannot scope the
    //    pilot. Selected with no line open, such a pilot showed only in the
    //    error banner.
    let working = options.dataset;
    if (options.pilot) {
      emit({
        phase: 'pilot',
        status: 'started',
        progress: 3,
        message: 'Selecting the root folder',
      });
      try {
        working = this.filterPilotScope(options.dataset, options.pilot.rootReferenceId);
      } catch (err: unknown) {
        emit(endOfACheck('pilot', 4, 'Root folder not selected', err));
        throw err;
      }
      const inScope = working.objects.reduce((sum, o) => sum + o.records.length, 0);
      emit({
        phase: 'pilot',
        status: 'done',
        progress: 4,
        message: `Root folder selected: ${inScope} record(s)`,
      });
    }
    const refIndex = buildReferenceIndex(working);
    // Ranked in the whole dataset, a pilot's root folder included: a record
    // gets the same value of a default from one load to the next.
    const ranks = ranksOf(options.dataset);
    // The person accounts' contacts: each linked to the one the platform
    // writes with its account, or sent as a contact of its own where it
    // writes none. See `personContactsOf`.
    const personContacts = personContactsOf(working, refIndex);
    const dependencies = buildObjectDependencies(working, refIndex, personContacts);
    const groups = insertionGroups(dependencies);
    const groupOrder = groups.flat();

    // What the platform writes itself is never sent: see
    // `writtenByThePlatform`. A dataset frozen before extractions left them
    // out can carry a tracked change, whose type its rules kept, and the
    // platform refuses one from a copy — "Cannot directly insert FeedItem with
    // type TrackedChange". Its reference stays known, so a lookup that names
    // it is told apart from a value; what cannot go in without it goes with
    // it once the target says which lookups a record may not leave empty. A
    // task relation whose `IsWhat` the rules cleared is told by what it names.
    const leftToThePlatform = new RowsLeftToThePlatform(undefined, 'never');
    // Nor is a feed item whose type the dataset does not carry: see
    // `UNTYPED_FEED_ITEMS`. What hangs from one goes with it, the same way.
    const untypedFeedItems = new RowsLeftToThePlatform(untypedFeedItem);
    const sendable: FrozenDataset = {
      ...working,
      objects: working.objects.map((objectData) => ({
        ...objectData,
        records: objectData.records.filter(
          (r) =>
            !leftToThePlatform.leaveOut(
              objectData.objectApiName,
              r.referenceId,
              withTheRelationItIs(
                objectData.objectApiName,
                r.fields,
                typeof r.fields.RelationId === 'string'
                  ? refIndex.get(r.fields.RelationId)
                  : undefined,
              ),
            ) &&
            !leaveOutUntypedRelation(objectData.objectApiName, r, leftToThePlatform) &&
            !untypedFeedItems.leaveOut(objectData.objectApiName, r.referenceId, r.fields),
        ),
      })),
    };
    const { dataset: loading, stoodFor: pricesStoodFor } = await keepOnePricePerProduct(
      sentAlone(sendable),
      this.deps.orgAccess,
      orgId,
    );

    // 3. What the target already holds, found before anything is written: on
    //    a reload what the identity keys find, then the catalog — the
    //    standard price book, what the platform keeps one of, the options
    //    joining what the load links.
    const mapping = new Map<string, string>();
    const reused = new Set<string>();
    /**
     * What identity keys found — a reload's, then those of an object the
     * platform never deletes — apart from what the catalog finds.
     */
    const reusedByKeys = new Set<string>();
    const keysShared: KeysShared[] = [];
    /** The records not looked up, their key naming one not matched yet: see `reuseByKeysAsWritten`. */
    const unasked = new Set<string>();
    /** The record the loads before it wrote for each record, by referenceId. */
    const earlier = new Map(previousLoads.flatMap((previous) => [...previous.mapping]));
    const keyed = this.keyedParentsFirst(groupOrder);

    if (options.reload || options.linkByKeys) {
      emit({ phase: 'reload', status: 'started', progress: 5, message: 'Reusing reference data' });
      // Open until its reads are done: one that throws ends it failed, with
      // why. See `running.endOpenLine`.
      running.endOpenLine = (stoppedBy) =>
        emit(endOfACheck('reload', 10, 'Reference data not reused', stoppedBy));
      await this.reuseByIdentityKeys(orgId, loading, mapping, reused, keyed, {
        earlier,
        shared: keysShared,
        unasked,
        asHeld: options.keysAsHeld,
      });
      for (const key of reused) reusedByKeys.add(key);
      // Ended here, with what it reused, before the catalog is looked up; the
      // purge has a line of its own once the required fields are checked.
      // Ended by the purge's line alone, it held the alignment and the check:
      // a load that stopped at either, or at a read of its own, left it at
      // the step that began it.
      emit({
        phase: 'reload',
        status: 'done',
        progress: 10,
        message: [`Reference data: ${reused.size} reused`, ...keysSharedSaid(keysShared)].join(
          ' — ',
        ),
      });
      running.endOpenLine = undefined;
    }

    // What the target already holds of the catalog is linked on every load
    // that has some: after what a reload reuses by its identity keys, since
    // an option joins a product they may find, and before a reload purges —
    // the purge never reaches for the standard book, and a model an earlier
    // load created and this one finds again is kept, as its own. On a line of
    // its own, which a read that throws ends failed, with why. The standard
    // book was read with no line open, and so were the selling models and
    // their options on a load without Reload: a read that threw left the Load
    // tab's last line at the step before it, ended done, and said why only in
    // the error banner. A reload read them on the line of what it reuses,
    // which a read of theirs that threw ended failed as its own.
    if (loading.standardPricebook || catalogObjectsOf(loading).length > 0) {
      emit({
        phase: 'catalog',
        status: 'started',
        progress: 10,
        message: 'Looking up the catalog the target already holds',
      });
      let found: string[];
      try {
        found = await this.lookUpTheCatalog(orgId, loading, mapping, reused);
      } catch (err: unknown) {
        emit(endOfACheck('catalog', 11, 'Catalog not looked up', err));
        throw err;
      }
      emit({
        phase: 'catalog',
        status: 'done',
        progress: 11,
        message: `Catalog looked up: ${found.join('; ')}`,
      });
    }

    // 4. RecordType resolution by DeveloperName + PersonContactId strip
    //    (the platform sets it as it takes a person account: no write does).
    emit({ phase: 'align', status: 'started', progress: 12, message: 'Resolving record types' });
    // Open until the schema is aligned: a read of the target that throws — a
    // record type looked up — ends it failed, with why. See `running.endOpenLine`.
    running.endOpenLine = (stoppedBy) =>
      emit(endOfACheck('align', 20, 'Schema not aligned', stoppedBy));
    const recordTypeIssues: SchemaAlignmentReport['recordTypeIssues'] = [];
    const rtResolved = new Map<string, FrozenRecord[]>();
    const resolvedRecordTypes = new Map<string, string>();
    const withoutRecordType = new Map<string, WithoutRecordTypeWhy>();
    for (const objectData of loading.objects) {
      const records: FrozenRecord[] = [];
      for (const record of objectData.records) {
        records.push(
          await this.resolveRecordType(
            options,
            working,
            objectData.objectApiName,
            record,
            resolvedRecordTypes,
            recordTypeIssues,
            withoutRecordType,
          ),
        );
      }
      rtResolved.set(objectData.objectApiName, records);
    }

    // 5. Schema alignment per object.
    const aligner = new SchemaAligner(this.deps.orgAccess);
    const alignment: SchemaAlignmentReport = {
      objectResults: [],
      excludedObjects: [],
      removals: [],
      adjustments: [],
      recordTypeIssues,
    };
    const alignedByObject = new Map<
      string,
      Array<{ referenceId: string; fields: Record<string, unknown> }>
    >();
    /** Lookups the target will not take empty, per object — from its describe. */
    const requiredLookups = new Map<string, Set<string>>();
    /** Fields no update can set, per object — from its describe. */
    const fixedAtInsert = new Map<string, Set<string>>();
    /** The lookups the target filters, per object — from its describe. */
    const filteredLookups = new Map<string, Array<{ field: string; referenceTo: string[] }>>();
    /**
     * Objects the load sends nothing of — the target lacks them, or takes no
     * insert of them — counted as the insert would have counted them: the
     * records the load links as reused, the ones it had to write as failed.
     */
    const lostObjects = new Map<string, PerObjectLoadResult>();
    /**
     * Whether the target has person accounts, as its describe of the accounts
     * says — only an org with them describes their lookup at their contact.
     * Unknown until the accounts are described.
     */
    let targetHasPersonAccounts: boolean | undefined;
    /**
     * The kind each account of the dataset goes in as: a person account as a
     * business one where the target has none.
     */
    const personAccounts = personAccountsOf(working);
    const accountKindOf = (referenceId: string): AccountKind =>
      personAccounts.has(referenceId)
        ? targetHasPersonAccounts === false
          ? 'personAsBusiness'
          : 'person'
        : 'business';
    /** Per object, its required lookups at an object `excludedObjects` names: see `heldForAnExcludedParent`. */
    const lookupsAtExcluded = new Map<string, ExcludedParentLookup[]>();
    /** What the target gives a record sent without a record type, from each describe it reads here. */
    const givenRules = new Map<string, GivenRule>();
    // A manifest written since the extraction left out what it read masked
    // names those fields, or none; one written before has no such list, and
    // the dataset may hold the masks of the fields the target encrypts.
    const leaveOutEncrypted =
      options.writeEncrypted !== true && options.manifest?.coverage?.encryptedNotKept === undefined;
    for (const objectData of loading.objects) {
      const objectApiName = objectData.objectApiName;
      // An extraction writes a file for every object of the graph, and most
      // hold nothing for the dossiers kept: of a real Opportunity dataset's 69
      // objects, 56 were empty. With nothing to write there is nothing to
      // describe, align or satisfy — and asking, the load stopped on the
      // first required field of the first empty object, demanding a default
      // for records that did not exist.
      if (objectData.records.length === 0) continue;
      // A record the load only links is no insert; one it has to write is
      // lost with its object, and that is an error, as Forge counts it.
      const toWrite = objectData.records.filter((r) => !reused.has(r.referenceId));
      /*
       * Leave the object out, listed with `reason` and with `cause`, from
       * which the panel writes the steps it copies for the target's admin, and
       * count its records as the insert would have, each lost one with
       * `error`. Listed and nothing
       * more, an object the target lacks ended the load completed, its
       * records lost all the same; and of one it takes no insert of, the
       * records the load links were counted nowhere, and those it could not
       * write were missing from the audit trail.
       */
      const leaveOut = (
        reason: string,
        error: string,
        why: { cause: 'notInTarget'; detail: string } | { cause: 'notCreateable'; records: number },
      ): void => {
        // With what the reason says that changes from one load to the next —
        // the target's words, how many records — apart: the panel writes the
        // reason in its language from them, where it showed the English.
        alignment.excludedObjects.push({ objectApiName, reason, ...why });
        lostObjects.set(objectApiName, {
          objectApiName,
          fromFiles:
            working.objects.find((o) => o.objectApiName === objectApiName)?.records.length ??
            objectData.records.length,
          inserted: 0,
          reused: objectData.records.length - toWrite.length,
          skippedDuplicates: [],
          failed: toWrite.map((r) => ({
            objectApiName,
            referenceId: r.referenceId,
            errors: [error],
          })),
        });
        if (toWrite.length === 0) return;
        emit({
          phase: 'align',
          objectName: objectApiName,
          status: 'error',
          progress: 12,
          message: `Skipped ${objectApiName} — ${reason}`,
        });
      };
      let describe;
      try {
        describe = await this.deps.orgAccess.describe(orgId, objectApiName);
      } catch (err) {
        // Said with the way on: the object deployed, or seen by the user
        // the load writes as. The org's words alone named none.
        const detail = err instanceof Error ? err.message : String(err);
        const reason =
          `Not present in target org: ${detail}. ` +
          'Deploy it to the target, or give the loading user Read on it, then load again; or ' +
          'leave it out of the configuration (excludedObjects) and extract again';
        leaveOut(reason, reason, { cause: 'notInTarget', detail });
        continue;
      }
      if (objectApiName === ACCOUNT) {
        targetHasPersonAccounts = describe.fields.some((f) => f.name === PERSON_CONTACT_FIELD);
      }
      // An object the target takes no insert of is not sent. Run for real, a
      // load sent the error log one of the dossier's quotes had, and the
      // target refused it — "entity type cannot be inserted" — as its describe
      // said it would.
      if (describe.createable === false && toWrite.length > 0) {
        leaveOut(
          `Not createable in target org: ${toWrite.length} record${toWrite.length === 1 ? '' : 's'} ` +
            'of the dataset not loaded. Give the loading user Create on it in a permission set, ' +
            'where the platform lets a user create it; otherwise leave it out of the ' +
            'configuration (excludedObjects) and extract again',
          'Not createable in target org: the running user may not insert it',
          { cause: 'notCreateable', records: toWrite.length },
        );
        continue;
      }
      fixedAtInsert.set(
        objectApiName,
        new Set(describe.fields.filter((f) => f.updateable === false).map((f) => f.name)),
      );
      const filters = describe.fields
        .filter(
          (f) => f.lookupFilter !== undefined && f.createable && (f.referenceTo?.length ?? 0) > 0,
        )
        .map((f) => ({ field: f.name, referenceTo: [...(f.referenceTo ?? [])] }));
      if (filters.length > 0) filteredLookups.set(objectApiName, filters);
      const types = parseRecordTypeInfos(describe.recordTypeInfos);
      if (types.some((type) => !type.master)) {
        const predicted = predictedRecordTypeOf(recordTypeGivenOf(types));
        givenRules.set(objectApiName, { types, ...(predicted ? { predicted } : {}) });
      }
      const atExcluded = lookupsAtExcludedObjects(objectApiName, describe, this.config);
      if (atExcluded.length > 0) lookupsAtExcluded.set(objectApiName, atExcluded);
      requiredLookups.set(
        objectApiName,
        new Set(
          describe.fields
            .filter(
              (f) =>
                f.createable &&
                !f.nillable &&
                !f.defaultedOnCreate &&
                (f.referenceTo?.length ?? 0) > 0,
            )
            .map((f) => f.name),
        ),
      );
      const result = await aligner.alignObject({
        orgId,
        objectApiName,
        records: rtResolved.get(objectApiName) ?? [],
        describe,
        resolvedRecordTypes,
        ruleFor: (obj, field) => this.picklistRuleFor(obj, field),
        defaultFor: (obj, field) => this.config.requiredFieldDefaults?.[`${obj}.${field}`],
        linked: reused,
        ...(objectApiName === ACCOUNT ? { accountKindOf } : {}),
        ...(leaveOutEncrypted ? { leaveOutEncrypted } : {}),
      });
      alignment.objectResults.push(result);
      alignment.removals.push(...result.removals);
      for (const adjustment of result.adjustments) alignment.adjustments.push(adjustment);
      alignedByObject.set(
        objectApiName,
        result.alignedRecords.map((fields, i) => ({
          referenceId: (rtResolved.get(objectApiName) ?? [])[i].referenceId,
          fields,
        })),
      );
    }
    // What the platform never deletes is linked, on every load, to the record
    // the target holds under its identity key; and on a reload, what its
    // identity keys could not ask about before the alignment, by the value
    // the load writes in a key field the dataset leaves empty: read on the
    // alignment's line, which a read that throws ends failed, with why.
    const kept = await this.linkWhatThePlatformKeeps(
      orgId,
      alignment.objectResults,
      alignedByObject,
      ranks,
      mapping,
      reused,
      accountKindOf,
      earlier,
    );
    const asWritten =
      options.reload || options.linkByKeys
        ? await this.reuseByKeysAsWritten(
            orgId,
            loading,
            alignment.objectResults,
            alignedByObject,
            ranks,
            mapping,
            reused,
            accountKindOf,
            keyed,
            { earlier, unasked, asHeld: options.keysAsHeld },
          )
        : { linked: [], said: [], leftEmpty: [], shared: [] };
    for (const key of [...kept.linked, ...asWritten.linked]) reusedByKeys.add(key);
    const said = [
      ...kept.said,
      ...asWritten.said,
      ...keysSharedSaid([...kept.shared, ...asWritten.shared]),
    ];
    emit({
      phase: 'align',
      status: 'done',
      progress: 20,
      message: `Schema aligned${said.length > 0 ? ` — ${said.join('; ')}` : ''}`,
    });
    running.endOpenLine = undefined;
    // A record the target will not take without a parent the configuration
    // excludes cannot be loaded: left out, with what hangs from it, rather
    // than asked a placeholder for. Run for real, the extraction said
    // "cannot be loaded without the InsurancePolicy, which excludedObjects
    // leaves out", and the load then refused to start until a placeholder
    // was declared for every such lookup.
    const heldForExclusions = new RowsLeftToThePlatform(heldForAnExcludedParent(lookupsAtExcluded));
    leaveWhatHangsFrom(alignedByObject, requiredLookups, [
      leftToThePlatform,
      untypedFeedItems,
      heldForExclusions,
    ]);
    // What a record left out leaves empty is asked of no one: a required
    // field is missing only while a record the load writes still leaves it so.
    const sent = new Set<string>();
    for (const result of alignment.objectResults) {
      const written = (alignedByObject.get(result.objectApiName) ?? []).filter(
        (r) => !reused.has(r.referenceId),
      );
      for (const { referenceId } of written) sent.add(referenceId);
      result.missingRequired = result.missingRequired.filter((missing) =>
        heldTo(missing, written, accountKindOf).some((r) => leftEmpty(r.fields[missing.field])),
      );
    }
    // And a value the target's list does not take is said of the records the
    // load writes: one it only links keeps what the target holds.
    alignment.adjustments = alignment.adjustments.filter((a) => sent.has(a.referenceId));

    // 6. Placeholders for required lookups absent from the dataset.
    emit({
      phase: 'placeholders',
      status: 'started',
      progress: 22,
      message: 'Checking required fields',
    });
    // Everything the dataset needs is settled before the first write: a
    // reload's purge, the first placeholder. One at a time, a load created the
    // placeholders it could, then stopped on the first default nobody had
    // declared: technical records left in the target for a load that did not
    // happen, and one missing entry reported per attempt.
    const plans = await this.planRequiredFields(options, alignment.objectResults).catch(
      (err: unknown) => {
        emit(endOfACheck('placeholders', 22, 'Required fields not covered', err));
        throw err;
      },
    );
    // The check's line ends here, before a reload's purge, which waits for
    // it; the placeholders it planned have a line of their own once the purge
    // is done. Ended after them, the check's line held the purge: a purge
    // that failed or was cancelled left it at the step that began it.
    emit({
      phase: 'placeholders',
      status: 'done',
      progress: 22,
      message: 'Required fields checked',
    });

    return {
      previousLoads,
      working,
      refIndex,
      personContacts,
      groups,
      groupOrder,
      leftToThePlatform,
      untypedFeedItems,
      heldForExclusions,
      loading,
      mapping,
      reused,
      reusedByKeys,
      ranks,
      recordTypeIssues,
      alignment,
      alignedByObject,
      requiredLookups,
      fixedAtInsert,
      filteredLookups,
      lostObjects,
      targetHasPersonAccounts,
      accountKindOf,
      plans,
      givenRules,
      withoutRecordType,
      keysLeftEmpty: [...kept.leftEmpty, ...asWritten.leftEmpty],
      keysShared: [...keysShared, ...kept.shared, ...asWritten.shared],
      pricesStoodFor,
    };
  }

  /**
   * {@link load}, handing `running` what a failure keeps before its first
   * write, and the line it leaves open from its insert pass on.
   */
  private async loadInto(
    options: FrozenLoadOptions,
    running: RunningLoad,
  ): Promise<FrozenLoadReport> {
    const now = options.now ?? (() => new Date());
    const startedAt = now();
    const emit = (event: FrozenLoadProgressEvent): void => options.onProgress?.(event);
    const { orgId } = options;
    // Begun with the load's first batch: one that writes nothing leaves none.
    this.journal = this.deps.mappingStore.journal?.(startedAt);
    const lockResent = new LockResentWrites();
    this.lockResent = lockResent;
    this.own = undefined;
    this.targetClock = new OrgClock({ serverTime: this.deps.serverTime });
    this.ownRecords(orgId, startedAt);

    const prepared = await this.prepare(options, emit, running);
    const {
      previousLoads,
      working,
      refIndex,
      personContacts,
      groups,
      groupOrder,
      leftToThePlatform,
      untypedFeedItems,
      heldForExclusions,
      mapping,
      reused,
      ranks,
      recordTypeIssues,
      alignment,
      alignedByObject,
      requiredLookups,
      fixedAtInsert,
      lostObjects,
      targetHasPersonAccounts,
      accountKindOf,
      plans,
    } = prepared;
    // The load's own count gate, before its first write and a reload's purge:
    // counted as its preview counts, from what it has just read.
    const counted =
      options.maxRecords === undefined ? prepared : await this.withRecordsHeld(options, prepared);
    const tooMany = loadRecordsRefusal(
      loadPlanRecords(
        loadPlanOf(counted, undefined, {
          orgId,
          mode: { pilot: options.pilot !== undefined, reload: options.reload === true },
          plannedAt: startedAt.toISOString(),
          undeletableObjects: this.config.undeletableObjects ?? {},
          requiredFieldDefaults: this.config.requiredFieldDefaults ?? {},
          excludedObjects: this.config.excludedObjects ?? [],
        }),
      ),
      options.maxRecords,
    );
    if (tooMany) throw new LoadRecordsExceededError(tooMany);
    await refuseOnEarlierLoadOpen(this.deps.mappingStore, options.orgName ?? orgId);

    // The user the load writes as, asked before its first write and kept with
    // what it creates: what a removal and its sweep hold what the target's
    // automation made to. Asked of the records instead, it went with them.
    const runUserId = await this.runUserIdOf(orgId);
    if (runUserId) this.journal?.writtenAs(runUserId);

    const purge: PurgeReport = { deleted: {}, deactivated: {}, failures: [] };
    const placeholders: PlaceholderCreation[] = [];
    const perObject: PerObjectLoadResult[] = [];
    const created = new CreatedKeys();
    /** The records the target took once written again without a field, for the contract. */
    const writtenWithout: WrittenWithout = new Map();
    /** Records earlier loads created that this load reuses, by the keys it maps them under. */
    let carried: LoadCreatedRecords[] = [];
    /**
     * Records of the earlier loads that are no longer theirs, by id: the ones
     * this load purged, and the ones it reuses and keeps as its own. What is
     * left of those loads is kept with this one's mapping, so a removal still
     * takes it and the next reload still purges it.
     */
    const settled = new Set<string>();
    /** The records the purge deactivates instead of deleting, by id: those it did are settled. */
    const toDeactivate: string[] = [];
    /**
     * What became of the person accounts' contacts, from the contact
     * object's turn on: see `linkPersonContacts`. Unset until then.
     */
    let personContactOutcome: PersonContactOutcome | undefined;
    /**
     * The other records the load links to one the platform wrote with
     * another, by their key, each with the key of that record: a contact's
     * direct relation, with the contact (`matchDirectRelations`); an email's
     * task, with the email, `created` too (`linkEmailTasksOfTheLoad`).
     */
    const withTheirRecord = new Map<string, string>();
    /** The emails the target held that the load ties: see `loadLateTies.ts`. */
    const tiedLate = new LoadLateTies({
      query: (soql) => this.deps.orgAccess.query(orgId, soql),
      fields: async () => (await this.deps.orgAccess.describe(orgId, TASK)).fields,
      judge: (operation, records) => this.checkGuard(options, operation, TASK, records),
      writes: {
        insert: (records) => this.deps.writer.insert(orgId, TASK, records),
        update: (records, asLeft) => this.updateOwn(orgId, TASK, records, asLeft),
        remove: (ids) => this.deleteRecords(orgId, TASK, ids),
      },
    });

    /**
     * Whether the mapping was kept. Kept a second time, the load would also
     * read as one of the loads before it, and be offered for removal twice.
     */
    let mappingKept = false;

    /*
     * Keep the mapping of what this load wrote — with what it created, the
     * target's dates of it, the person accounts' contacts it linked, which go
     * with their accounts, the relations and tasks it linked, which go with
     * their contact or email, and the loads before it with what they still
     * have in the org — at its end, at a cancel, and at a failure once it
     * wrote.
     */
    const persistMapping = async (): Promise<void> => {
      const writtenBetween = await this.readWrittenBetween(orgId, created, mapping);
      const linkedContacts = personContactOutcome?.linked ?? new Map<string, string>();
      const stillToSweep = options.pilot ? undefined : options.purgeSweep?.stillToSweep?.();
      await this.deps.mappingStore.persist(mapping, {
        created: created.list(carried),
        startedAt,
        ...(writtenBetween ? { writtenBetween } : {}),
        earlier: {
          settled: [...settled],
          deactivated: toDeactivate.filter((id) => settled.has(recordKey(id))),
          ...(stillToSweep && stillToSweep.length > 0 ? { stillToSweep: [...stillToSweep] } : {}),
        },
        ...(linkedContacts.size > 0 ? { personContacts: Object.fromEntries(linkedContacts) } : {}),
        ...(withTheirRecord.size > 0
          ? { withTheirRecord: Object.fromEntries(withTheirRecord) }
          : {}),
        ...(runUserId ? { runUserId } : {}),
      });
      mappingKept = true;
    };

    /**
     * Whether this load created a record, or purged one an earlier load
     * created: known from the moment the target answers the write.
     */
    const wroteSome = (): boolean =>
      created.list().length > 0 ||
      Object.keys(purge.deleted).length > 0 ||
      Object.keys(purge.deactivated).length > 0;

    /*
     * Stop at a cancel, before the next write. A load read no cancel: once
     * started it purged, inserted and patched to its end. The mapping is kept
     * first, with the loads before it and what they still have in the org: a
     * reload then finds and purges what this load wrote, and the records of
     * those loads it had not purged yet; a removal takes either. Kept as this
     * load's alone, the mapping would lose them.
     *
     * A load that created and purged nothing keeps no mapping of its own, as
     * one that fails before its first write keeps none. Cancelled at its first
     * purge, a reload kept one with nothing in it: the load before it read as
     * an earlier one, and a verification refused the last load as one that
     * stopped part way.
     */
    const checkpoint = async (): Promise<void> => {
      if (!options.signal?.aborted) return;
      const wrote = wroteSome();
      if (wrote) await persistMapping();
      throw new FrozenLoadCancelledError(writtenSoFar(), wrote);
    };

    /*
     * What the load wrote so far, as a cancel or a failure says it: with what
     * its writer sent again for a lock past its inserts, judged by what the
     * purge counts so far. Its error carried its inserts, placeholders and
     * purge alone, and what met the lock before it stopped was in the
     * writer's log alone: a load stopped part way has no report.
     */
    const writtenSoFar = (): LoadWritten => {
      const sentAgainForALock = lockResent.list(purgeCounts(purge));
      // Without them, what went in read as the whole dataset. Nothing written, there is no part of it.
      const notReached = [...alignedByObject].flatMap(([objectApiName, rows]) => {
        const records = rows.filter((r) => !reused.has(r.referenceId)).length;
        const reached = perObject.some((o) => o.objectApiName === objectApiName);
        return !reached && records > 0 && wroteSome() ? [{ objectApiName, records }] : [];
      });
      return {
        perObject,
        placeholders,
        purge,
        ...(notReached.length > 0 ? { notReached } : {}),
        ...(sentAgainForALock.length > 0 ? { sentAgainForALock } : {}),
        ...mayHaveBeenWrittenPart(this.journal),
      };
    };

    // What a failure keeps from here on, as the cancel does.
    running.load = {
      keepMapping: persistMapping,
      mappingKept: () => mappingKept,
      wroteSome,
      get written() {
        return writtenSoFar();
      },
    };

    const requiredDefaults: FrozenLoadReport['requiredDefaults'] = [];

    // 6b. Reload: purge what earlier loads created and this one does not
    //     reuse (children before parents — reverse insertion order; unknown
    //     objects last), once nothing the load can know in advance refuses
    //     it. Purged before the required fields were settled, a reload the
    //     configuration then refused had deleted what the earlier loads
    //     created, for a load that never wrote a record.
    if (options.reload) {
      /** What the reload's line says of the records it left in place, when it left some. */
      let leftInPlace = '';
      /** The residuals no write of the purge answered for: see `purgeResiduals`. */
      const notReached = { residuals: 0 };
      /** What the purge's second try did: see `purgeAgain`. */
      const secondTry: PurgeSecondTry = { tried: 0, went: 0 };
      /*
       * The line of a purge that did not do all it had to: what it purged,
       * what the target refused, and how many residuals it did not reach —
       * kept from the target by the cancel, or, when a write of its own threw
       * (`failedOn`), by the failure the load ends on, said with why. Ended
       * "Reload pass done", a purge the target refused records of read as one
       * that had done all it had to. Stopped between two of its writes, or at
       * one that threw, the reload's line was left at the step that began the
       * purge; stopped as its last write went out, it said the pass was done,
       * and the residuals past the writer's answer were counted nowhere.
       */
      const purgeLine = (failedOn?: { cause: unknown }): FrozenLoadProgressEvent => {
        const total = (counts: Record<string, number>): number =>
          Object.values(counts).reduce((sum, n) => sum + n, 0);
        return endOfTheStep(
          {
            phase: 'reload',
            progress: 24,
            did:
              `Purge: ${total(purge.deleted)} deleted, ${total(purge.deactivated)} deactivated, ` +
              `${purge.failures.length} failed${alreadyGoneNote(purge)}`,
            refused: purge.failures.length,
            notDone: notReached.residuals,
            done: 'purged',
            notes: `${secondTryNote(secondTry)}${leftInPlace}`,
          },
          failedOn,
        );
      };
      // A pilot's reload purges nothing, and its line has ended with what it
      // reused: nothing is left to end here.
      if (!options.pilot) {
        emit({
          phase: 'reload',
          status: 'started',
          progress: 23,
          message: 'Deleting what earlier loads created',
        });
        const plan = await this.planPurge(orgId, previousLoads, prepared);
        // What it finds hanging from what it purges would go with it: refused
        // before the purge's first delete, as its dry run is.
        const along = await this.foundUnderThePurge(orgId, plan, mapping, refIndex);
        if (along.length > 0) {
          const refused = new ReloadTakesAlongError(along);
          emit(purgeLine({ cause: refused }));
          throw refused;
        }
        carried = plan.carried;
        for (const key of carried.flatMap((object) => object.referenceIds)) {
          const id = mapping.get(key);
          if (id) settled.add(recordKey(id));
        }
        this.deps.look?.ahead.deletes(() =>
          residualsToGo(plan.residuals, settled, this.config.undeletableObjects),
        );
        const left = Object.values(plan.leftUnrecorded).reduce((sum, n) => sum + n, 0);
        if (left > 0) {
          purge.leftUnrecorded = plan.leftUnrecorded;
          leftInPlace =
            ` — ${left} record(s) left in place of a load recorded before loads kept what ` +
            'they created: it may have linked them';
        }
        // Never sent to be deleted: refused, they were counted as failures,
        // and the reload as one with errors, at every reload.
        const keptObjects = Object.entries(plan.keptByThePlatform);
        if (keptObjects.length > 0) {
          purge.keptByThePlatform = plan.keptByThePlatform;
          leftInPlace +=
            ` — kept, the platform does not delete them: ` +
            keptObjects.map(([objectApiName, count]) => `${objectApiName} (${count})`).join(', ');
        }
        const underDeactivated = Object.entries(plan.keptUnderDeactivated ?? {});
        if (underDeactivated.length > 0) {
          purge.keptUnderDeactivated = plan.keptUnderDeactivated;
          leftInPlace +=
            ' — kept, as records of an object it deactivates hang from them: ' +
            underDeactivated
              .map(([objectApiName, count]) => `${objectApiName} (${count})`)
              .join(', ');
          purge.othersUnderKept = plan.othersUnderKept;
          for (const line of othersUnderKeptLines(plan.othersUnderKept)) leftInPlace += `; ${line}`;
        }
        // Named by the mapping once deactivated: what tells, at the next
        // reload, a record this one deactivated from one someone did.
        for (const objectApiName of Object.keys(this.config.undeletableObjects ?? {})) {
          for (const id of plan.residuals.get(objectApiName) ?? []) toDeactivate.push(id);
        }
        // The person accounts it keeps, as they stand before anything of the
        // purge goes: the deactivation of a contact dates its account, and so
        // does the delete of a record the account counts, one its sweep takes
        // included. Read once some were gone, an account nobody had touched
        // was one changed since its load, and that load's removal kept it.
        const read = this.readRecords.bind(this, orgId);
        const { serverTime, ingestJobs, orgAccess } = this.deps;
        const asLeft = await asTheirLoadsLeft(
          plan.datedBy,
          plan.updatedBy,
          {
            query: async (soql) => {
              const records = await orgAccess.query(orgId, soql);
              return { totalSize: records.length, records };
            },
            ...(serverTime ? { serverTime } : {}),
            ...(ingestJobs ? { ingestJobs } : {}),
          },
          () => this.targetClockAheadMs(),
          () => this.runUserIdOf(orgId),
        );
        const people = await asTheirLoadLeft(
          read,
          ACCOUNT,
          [...plan.personAccounts.values()],
          asLeft,
        );
        // Dated by what goes under them, and none of them deleted: what
        // someone changes there is told all the same.
        this.deps.look?.ahead.deletes(() => new Map([[ACCOUNT, people.size]]));
        const user = this.runningUser.bind(this, orgId);
        const { mappingStore, look } = this.deps;
        const keepDates = (): Promise<void> =>
          keepDatesMoved(mappingStore, read, ACCOUNT, people, user, look);
        try {
          // What the target's automation made for the loads replaced goes
          // around their records, as a removal's sweep goes around a load's:
          // what hangs under one of them first, what one of them points at
          // once it is gone. A cancel before it stops the reload there.
          if (options.purgeSweep) {
            await checkpoint();
            await options.purgeSweep.first();
          }
          await this.purgeResiduals(
            options,
            { residuals: plan.residuals, asLeft, keepDates },
            [...groupOrder].reverse(),
            purge,
            checkpoint,
            settled,
            notReached,
            secondTry,
          );
          if (options.purgeSweep && !options.signal?.aborted) {
            await options.purgeSweep.afterPurge();
          }
        } catch (err: unknown) {
          emit(purgeLine(err instanceof FrozenLoadCancelledError ? undefined : { cause: err }));
          throw err;
        } finally {
          await keepDates();
          people.clear();
        }
        // Through its purge, the reload has judged every record of a load
        // that does not say what it created: purged, reused or left as one
        // it may have linked. Kept, the load would be judged again at every
        // reload, and its linked records reported as left each time.
        for (const previous of previousLoads) {
          if (previous.created) continue;
          for (const id of previous.mapping.values()) settled.add(recordKey(id));
        }
        emit(
          notReached.residuals > 0 || purge.failures.length > 0
            ? purgeLine()
            : {
                phase: 'reload',
                status: 'done',
                progress: 24,
                message: `Reload pass done${secondTryNote(secondTry)}${leftInPlace}`,
              },
        );
      }
    }

    // What fills a required field goes into the records the load writes. One
    // it only links is never sent; counted with them, the report said a
    // default had gone into the selling model the load had found by its key.
    const written = (objectApiName: string) =>
      (alignedByObject.get(objectApiName) ?? []).filter((r) => !reused.has(r.referenceId));
    /*
     * The placeholders the check planned, on a line of their own: how many
     * went in and, when the cancel or a write of theirs that threw stopped
     * them, how many did not — with why, for a failure. A default writes
     * nothing, and has no line. Stopped part way, the placeholders were said
     * nowhere, their line left at the step that began the check; and a
     * cancel that came as the last one was judged, which kept it from the
     * target, ended that line done, as if they had all gone in.
     */
    const placeholdersPlanned = plans.filter((plan) => plan.kind === 'placeholder').length;
    const endOfThePlaceholders = (failedOn?: { cause: unknown }): FrozenLoadProgressEvent =>
      endOfTheStep(
        {
          phase: 'placeholders',
          progress: 25,
          did: `Placeholders: ${placeholders.length} created`,
          refused: 0,
          notDone: placeholdersPlanned - placeholders.length,
          done: 'created',
        },
        failedOn,
      );
    if (placeholdersPlanned > 0) {
      // A cancel that came before them stops the load before their line, as
      // it stops it before a pass after the inserts.
      await checkpoint();
      emit({
        phase: 'placeholders',
        status: 'started',
        progress: 24,
        message: 'Creating placeholders',
      });
    }
    try {
      for (const plan of plans) {
        if (plan.kind === 'placeholder') {
          await checkpoint();
          await this.createPlaceholder(
            options,
            plan,
            written(plan.missing.objectApiName),
            mapping,
            placeholders,
            created,
          );
        } else {
          this.applyScalarDefault(
            plan.missing,
            heldTo(plan.missing, written(plan.missing.objectApiName), accountKindOf),
            requiredDefaults,
            ranks,
          );
        }
      }
    } catch (err: unknown) {
      emit(
        endOfThePlaceholders(err instanceof FrozenLoadCancelledError ? undefined : { cause: err }),
      );
      throw err;
    }
    if (placeholdersPlanned > 0) emit(endOfThePlaceholders());

    // 7. Insert pass 1 (topological order; cycle FKs nullified, queued).
    // Inside a cycle, a lookup the target requires cannot wait for pass 2,
    // so the object it points at goes first — the accounts, for a lookup at a
    // person account's contact.
    const insertOrder = groups.flatMap((group) =>
      group.length > 1
        ? orderWithinGroup(
            group,
            requiredDependencies(alignedByObject, requiredLookups, refIndex, personContacts),
          )
        : group,
    );
    const pendingFk: PendingFk[] = [];
    const deferredStatuses: DeferredStatus[] = [];
    const duplicatePatterns =
      this.config.duplicateErrorPatterns ?? DEFAULT_DUPLICATE_ERROR_PATTERNS;
    // An email on a case names its task, which the tasks inserted after the
    // emails would leave without an id in the target: it waits for them, and
    // goes in once the task object has had its turn. See `waitsForItsTask`.
    const tasksToInsert = new Set(
      insertOrder.includes(TASK) ? (alignedByObject.get(TASK) ?? []).map((r) => r.referenceId) : [],
    );
    const emailsAfterTheirTask: Array<{ referenceId: string; fields: Record<string, unknown> }> =
      [];
    /**
     * How the email object's first write ended while some of its emails
     * waited for their task, and the object's notes: said as a step, and
     * again in the line the write of those ends the object with. Said as each
     * write ended, an email on a case beside another ended the object in two
     * lines, the second with the emails that had waited alone. `waiting` is
     * how many of those the load has to insert — the ones it does not link.
     */
    let emailsWrittenFirst: {
      status: 'done' | 'error';
      message: string;
      notes: string;
      waiting: number;
    } | null = null;
    let objectIndex = 0;
    let taskTurnOver = false;
    /** What the email object's line says of its emails that wait for their task, when some do. */
    const waitingForTheirTask = (objectApiName: string): string =>
      objectApiName === EMAIL_MESSAGE && emailsAfterTheirTask.length > 0
        ? `, ${emailsAfterTheirTask.length} on a case waiting for ${emailsAfterTheirTask.length === 1 ? 'its task' : 'their tasks'}`
        : '';
    /**
     * The person accounts' contacts the contact object's turn does not send,
     * by referenceId: their account is not in the target, and no contact the
     * target held was found for them by their keys. Set as their turn begins.
     */
    let personContactsNotSent = new Set<string>();
    /**
     * Link the person accounts' contacts, once: at the contact object's turn,
     * which comes after the accounts' — before any contact is written, and
     * before the records that point at one, but inside a cycle, whose lookup
     * pass 2 sets. A contact linked is no row the turn sends: it is counted as
     * a linked record, as a contact the target held is, which the verification
     * counts among the contacts in the target. See `linkPersonContacts`.
     */
    const linkThePersonContacts = async (): Promise<PersonContactOutcome> => {
      if (personContactOutcome) return personContactOutcome;
      const outcome = await this.linkPersonContacts(
        orgId,
        personContacts,
        mapping,
        reused,
        targetHasPersonAccounts,
        recordTypeIssues,
      );
      for (const contact of outcome.linked.keys()) reused.add(contact);
      personContactsNotSent = new Set(
        outcome.unlinked
          .map((link) => link.contactReferenceId)
          .filter((contact) => !reused.has(contact)),
      );
      personContactOutcome = outcome;
      return outcome;
    };
    /**
     * The contact object's result with the person accounts' contacts it did
     * not send counted as failed, with why. Those it linked are counted among
     * its linked records already, and those it sent as contacts of their own
     * as the rows it inserted. Any other object's result as it is.
     */
    const withPersonContacts = (result: PerObjectLoadResult): PerObjectLoadResult => {
      if (result.objectApiName !== CONTACT || !personContactOutcome) return result;
      const notSent = personContactOutcome.unlinked.filter((link) =>
        personContactsNotSent.has(link.contactReferenceId),
      );
      if (notSent.length === 0) return result;
      return {
        ...result,
        failed: [
          ...result.failed,
          ...notSent.map((link) => ({
            objectApiName: CONTACT,
            referenceId: link.contactReferenceId,
            errors: [personContactNotWritten(link)],
          })),
        ],
      };
    };
    /**
     * Once the contact object's rows are in: a person account's contact sent
     * as one of its own that did not go in — refused, a duplicate, kept back
     * by a cancel — has no contact in the target, and its link says so.
     */
    const settleTheContactsSent = (): void => {
      if (!personContactOutcome) return;
      for (const [contact, sent] of personContactOutcome.own) {
        if (mapping.has(contact)) continue;
        personContactOutcome.own.delete(contact);
        personContactOutcome.unlinked.push({
          accountReferenceId: sent.accountReferenceId,
          contactReferenceId: contact,
          cause: 'target-not-loaded',
          detail: `contact ${contact} was not loaded (skipped, failed or excluded)`,
        });
      }
    };
    /** What the contact object's line says of the person accounts' contacts. */
    const personContactNotes = (): string[] => {
      const linked = personContactOutcome?.linked.size ?? 0;
      const own = personContactOutcome?.own.size ?? 0;
      const notSent = personContactsNotSent.size;
      return [
        ...(linked > 0
          ? [
              `${linked} linked to the contact the platform wrote with ` +
                `${linked === 1 ? 'its' : 'their'} person account`,
            ]
          : []),
        ...(own > 0
          ? [
              `${own} sent as ${own === 1 ? 'a contact of its own' : 'contacts of their own'}: ` +
                `the target holds ${own === 1 ? 'its' : 'their'} account as a business account`,
            ]
          : []),
        ...(notSent > 0
          ? [`${notSent} not written: a person account's contact goes in with its account`]
          : []),
      ];
    };
    /**
     * What an object's line says of the rows the load left out of it before
     * sending anything — a person account's contact among them — and of the
     * relations it linked without a flag their row carried (`flagsNotKept`).
     */
    const leftOutNoteOf = (objectApiName: string, flagsNotKept: string | undefined): string =>
      [
        ...(objectApiName === CONTACT ? personContactNotes() : []),
        ...(flagsNotKept ? [flagsNotKept] : []),
        ...leftToThePlatform
          .counts(objectApiName)
          .map(({ why, count }) => leftToThePlatformNote(count, why)),
        ...untoldNotes(objectApiName, untypedFeedItems, prepared.loading),
        ...heldForExclusions
          .counts(objectApiName)
          .map(({ why, count }) => heldForExclusionNote(count, why)),
        ...(isPricebookEntry(objectApiName) && prepared.pricesStoodFor
          ? [pricesStoodForNote(prepared.pricesStoodFor)]
          : []),
      ]
        .map((note) => `, ${note}`)
        .join('');
    /*
     * End, failed, an object a write of its own threw at — a lookup of what
     * the target holds, a flag given back, its insert — on a line that says
     * what the load had of it, the rows the failure kept from the target and
     * why, as the line of an object the cancel stops says what the cancel
     * kept back. Left at the step that began the object's turn, the line read
     * as one still being written beside the failure the load ended on.
     *
     * The object is counted for the audit trail as its line counts it, as one
     * the cancel stops is: the rows the failure kept from the target are the
     * ones no answer came for, neither written nor refused. Left out of what
     * the load wrote, the object the load failed on was missing from the
     * trail, and its rows counted nowhere.
     */
    const endOnItsFailure = (
      objectApiName: string,
      fromFiles: number,
      rows: ReadonlyArray<{ referenceId: string }>,
      flagsNotKept: string | undefined,
      cause: unknown,
    ): void => {
      // What a first write of it put in: the standard prices, when the
      // custom ones threw, and the rows its first write did, when the one
      // that sends again those the target refused on their fields threw.
      const at = perObject.findIndex((o) => o.objectApiName === objectApiName);
      const counted = at >= 0 ? perObject[at] : undefined;
      const linked = rows.filter((r) => reused.has(r.referenceId)).length;
      const inserted = counted?.inserted ?? 0;
      const skippedDuplicates = counted?.skippedDuplicates ?? [];
      const failed = counted?.failed ?? [];
      const writtenWithoutFields = counted?.writtenWithoutFields;
      const sentAgainForALock = counted?.sentAgainForALock;
      const notInserted =
        rows.length - linked - inserted - skippedDuplicates.length - failed.length;
      // The person accounts' contacts are none of the rows it sends: counted
      // as their link came out, whatever stopped the object's own.
      const row = withPersonContacts({
        objectApiName,
        fromFiles,
        inserted,
        reused: linked,
        skippedDuplicates,
        failed,
        ...(writtenWithoutFields ? { writtenWithoutFields } : {}),
        ...(notInserted > 0 ? { notInserted } : {}),
        ...(sentAgainForALock ? { sentAgainForALock } : {}),
      });
      if (counted) perObject[at] = row;
      else perObject.push(row);
      emit({
        phase: 'insert',
        objectName: objectApiName,
        status: 'error',
        progress: 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1)),
        message:
          `${objectApiName}: ${inserted} inserted, ${row.reused} reused, ${skippedDuplicates.length} ` +
          `duplicates skipped, ${row.failed.length} failed${waitingForTheirTask(objectApiName)}` +
          `${keptBackByTheFailure(notInserted)}${writtenWithoutFieldsNote(writtenWithoutFields)}` +
          `${leftOutNoteOf(objectApiName, flagsNotKept)} — ${extractErrorMessage(cause)}`,
      });
    };
    /**
     * End the line of the object the insert pass is writing, when a write of
     * its own throws: set from the line that begins the object's turn until
     * its writes are done. See `running.endOpenLine`.
     */
    let endTheObjectWritten: ((cause: unknown) => void) | undefined;
    /*
     * End the email object on its first write's line: the emails that waited
     * for their task did not go in, and the line says so. Kept from the target
     * by the cancel, they are counted with what it kept back, and the object
     * ends stopped unless its first write failed: ended done, it read as
     * written whole. Kept from it by a failure, the object ends as its first
     * write did — the failure is the load's, which ends on it — unless what
     * threw was the write of those emails, the object's own (`failedOn`): it
     * then ends failed, and says why, as an object whose write threw does.
     * Whichever stopped the load, the audit trail counts them as the line
     * does.
     */
    const endOnTheFirstWrite = (
      first: NonNullable<typeof emailsWrittenFirst>,
      stoppedBy: 'cancel' | 'failure',
      failedOn?: { cause: unknown },
    ): void => {
      if (first.waiting > 0) {
        const row = perObject.find((o) => o.objectApiName === EMAIL_MESSAGE);
        if (row) row.notInserted = (row.notInserted ?? 0) + first.waiting;
      }
      const keptByTheCancel = stoppedBy === 'cancel' && first.waiting > 0;
      let keptBack = '';
      if (keptByTheCancel) keptBack = keptBackByTheCancel(first.waiting);
      else if (first.waiting > 0) keptBack = keptBackByTheFailure(first.waiting);
      let status: FrozenLoadProgressEvent['status'] = first.status;
      if (failedOn) status = 'error';
      else if (keptByTheCancel && first.status !== 'error') status = 'stopped';
      const why = failedOn ? ` — ${extractErrorMessage(failedOn.cause)}` : '';
      emit({
        phase: 'insert',
        objectName: EMAIL_MESSAGE,
        status,
        progress: 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1)),
        message: `${first.message}${keptBack}${first.notes}${why}`,
      });
    };
    /*
     * Stop at a cancel before an object of the insert pass, or once an object
     * whose rows the cancel kept from the target has its line. The email
     * object's first write, when some of its emails wait for their task, ends
     * it first, as it does when the load stops at the task object's turn.
     * Stopped before that turn, the object's last word was the step its first
     * write said: what it inserted, and what it held back, went unsaid.
     */
    const checkpointBetweenObjects = async (): Promise<void> => {
      const first = emailsWrittenFirst;
      if (first && options.signal?.aborted) {
        emailsWrittenFirst = null;
        endOnTheFirstWrite(first, 'cancel');
      }
      await checkpoint();
    };
    // Whatever stops the load from here on, the lines it leaves open end:
    // the line of the object being written, when a write of its own threw —
    // a cancel ends that one as the lines below say — then the email
    // object's, which a failure between its first write and the task
    // object's turn ends as a cancel ends it. See `load`.
    running.endOpenLine = (stoppedBy) => {
      const endTheObject = endTheObjectWritten;
      endTheObjectWritten = undefined;
      if (endTheObject && !(stoppedBy instanceof FrozenLoadCancelledError)) endTheObject(stoppedBy);
      const first = emailsWrittenFirst;
      emailsWrittenFirst = null;
      if (first) {
        endOnTheFirstWrite(
          first,
          stoppedBy instanceof FrozenLoadCancelledError ? 'cancel' : 'failure',
        );
      }
    };
    const insertEmailsAfterTheirTask = async (): Promise<void> => {
      taskTurnOver = true;
      const emails = emailsAfterTheirTask.splice(0, emailsAfterTheirTask.length);
      const first = emailsWrittenFirst;
      emailsWrittenFirst = null;
      if (emails.length === 0) return;
      const progress = 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1));
      let late: PerObjectLoadResult;
      try {
        await checkpoint();
      } catch (err: unknown) {
        // Stopped before the emails that waited went in: the first write
        // ends the object.
        if (first) {
          endOnTheFirstWrite(first, err instanceof FrozenLoadCancelledError ? 'cancel' : 'failure');
        }
        throw err;
      }
      /** What the emails that waited came to: see `countWithTheFirst`. */
      const countsOf = (result: PerObjectLoadResult): string =>
        `${result.inserted} inserted, ${result.reused} reused, ${result.skippedDuplicates.length} duplicates skipped, ${result.failed.length} failed${keptBackByTheCancel(result.notInserted ?? 0)}${writtenWithoutFieldsNote(result.writtenWithoutFields)}`;
      /** Count what the emails that waited came to with what the object's first write put in. */
      const countWithTheFirst = (result: PerObjectLoadResult): void => {
        const at = perObject.findIndex((o) => o.objectApiName === EMAIL_MESSAGE);
        if (at >= 0) perObject[at] = mergeResults(perObject[at], result);
        else perObject.push(result);
      };
      /** What their write came to when the one sending again those refused on their fields threw. */
      const soFar: { result?: PerObjectLoadResult } = {};
      try {
        late = await this.insertObject(
          options,
          EMAIL_MESSAGE,
          0,
          emails,
          refIndex,
          mapping,
          reused,
          pendingFk,
          duplicatePatterns,
          created,
          writtenWithout,
          refusedIn(perObject),
          (result) => {
            soFar.result = result;
          },
        );
      } catch (err: unknown) {
        // The write of the emails that waited threw: the object's own, which
        // the load fails on. The first write's line ends it, failed, and
        // says why — and what they came to, when what threw was the write
        // sending again those the target refused on their fields: the others
        // are in the target, and only the rows no answer came for were kept
        // from it.
        const answered = soFar.result;
        if (answered) countWithTheFirst(answered);
        if (first && answered) {
          const counted =
            answered.inserted + answered.skippedDuplicates.length + answered.failed.length;
          endOnTheFirstWrite(
            {
              ...first,
              waiting: Math.max(first.waiting - counted, 0),
              message: `${first.message}; after their task: ${countsOf(answered)}`,
            },
            'failure',
            { cause: err },
          );
        } else if (first) endOnTheFirstWrite(first, 'failure', { cause: err });
        throw err;
      }
      countWithTheFirst(late);
      // A cancel that came as they were written kept the rest of them from
      // the target: the object ends stopped, and the load at its next check.
      const lateCounts = countsOf(late);
      let status: FrozenLoadProgressEvent['status'] = 'done';
      if (late.failed.length > 0 || first?.status === 'error') status = 'error';
      else if ((late.notInserted ?? 0) > 0) status = 'stopped';
      emit({
        phase: 'insert',
        objectName: EMAIL_MESSAGE,
        status,
        progress,
        message: first
          ? `${first.message}; after their task: ${lateCounts}${first.notes}`
          : `${EMAIL_MESSAGE} after their task: ${lateCounts}`,
      });
    };
    for (const objectApiName of insertOrder) {
      // Looked at before an object left out at alignment is counted, too.
      // Counted ahead of the check, it went into what a cancel that came
      // before its turn said the load had done: its rows, never sent, as
      // failed in the audit trail, and a load cancelled before its first
      // write as a failure.
      await checkpointBetweenObjects();
      const aligned = alignedByObject.get(objectApiName);
      if (!aligned) {
        // Left out at alignment, and listed there: counted where its insert
        // would have been.
        const lost = lostObjects.get(objectApiName);
        if (lost && objectApiName === CONTACT && personContacts.size > 0) {
          // The contacts the platform wrote with the person accounts are in
          // the target all the same: linked, they are counted as linked
          // records, not with the rows lost with the object. One it did not
          // write has no contact there, and its link says so.
          try {
            await linkThePersonContacts();
          } catch (err: unknown) {
            emit({
              phase: 'insert',
              objectName: objectApiName,
              status: 'error',
              progress: 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1)),
              message: `${objectApiName}: person accounts' contacts not linked — ${extractErrorMessage(err)}`,
            });
            throw err;
          }
          settleTheContactsSent();
          const linked = personContactOutcome?.linked ?? new Map<string, string>();
          const failed = lost.failed.filter((f) => !linked.has(f.referenceId));
          perObject.push({
            ...lost,
            reused: lost.reused + lost.failed.length - failed.length,
            failed,
          });
        } else if (lost) perObject.push(lost);
        continue;
      }
      objectIndex++;
      emit({
        phase: 'insert',
        objectName: objectApiName,
        status: 'started',
        progress: 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1)),
        message: `Inserting ${objectApiName}`,
      });
      /**
       * What the object's line says of the relations linked to without a flag
       * their row carried, or a field of the answer that goes with it.
       */
      let flagsNotKept: string | undefined;
      const fromFiles =
        working.objects.find((o) => o.objectApiName === objectApiName)?.records.length ??
        aligned.length;
      /** The rows of the turn: all of them, but the person accounts' contacts it does not send. */
      let rows = aligned;
      // Open until its writes are done: one of them that throws ends it
      // failed. See `running.endOpenLine`.
      endTheObjectWritten = (cause) =>
        endOnItsFailure(objectApiName, fromFiles, rows, flagsNotKept, cause);
      if (objectApiName === CONTACT && personContacts.size > 0) {
        // The accounts are in: each person account's contact is linked to
        // the one the platform wrote with it, before any contact goes. A
        // read that throws ends the object's line, as any read of its own
        // turn does.
        const people = await linkThePersonContacts();
        // One whose account the target does not have is not sent; one whose
        // account it holds as a business account goes as a contact of that
        // account, as any contact does.
        rows = aligned.filter((r) => !personContactsNotSent.has(r.referenceId));
        for (const row of rows) {
          const sent = people.own.get(row.referenceId);
          const account = row.fields.AccountId;
          if (sent && (account === undefined || account === null || account === '')) {
            row.fields.AccountId = sent.accountReferenceId;
          }
        }
      }
      /** What the relations of contacts with their own accounts were given: see `loadDirectRelations.ts`. */
      let directRelations: PerObjectLoadResult['directRelations'];
      let linkedWithout: PerObjectLoadResult['linkedWithout'];
      let emailsTiedLate: PerObjectLoadResult['emailsTiedLate'];
      if (objectApiName === ACCOUNT_CONTACT_RELATION) {
        directRelations = await linkDirectRelationsOfTheLoad({
          relations: aligned,
          contacts: working.objects.find((o) => o.objectApiName === CONTACT)?.records ?? [],
          refIndex,
          mapping,
          reused,
          withTheirRecord,
          pendingFk,
          fixedAtInsert: fixedAtInsert.get(objectApiName) ?? new Set(),
          query: (soql) => this.deps.orgAccess.query(orgId, soql),
          clock: this.targetClock,
          judge: (records) => this.checkGuard(options, 'update', objectApiName, records),
          update: (records, condition) =>
            this.updateRecords(orgId, objectApiName, records, this.deps.writer, condition),
          cancelled: () => options.signal?.aborted === true,
        });
        flagsNotKept = directRelationsNoteOf(directRelations);
      }
      if (objectApiName === TASK) {
        linkedWithout = await linkEmailTasksOfTheLoad({
          tasks: aligned,
          emails: working.objects.find((o) => o.objectApiName === EMAIL_MESSAGE)?.records ?? [],
          relations: alignedByObject.get(EMAIL_RELATION) ?? [],
          refIndex,
          mapping,
          reused,
          withTheirRecord,
          pendingFk,
          fixedAtInsert: fixedAtInsert.get(TASK) ?? new Set(),
          created: (task, id) => {
            created.add(TASK, task);
            this.journal?.created(TASK, [[task, id]]);
          },
          known: tiedLate.free,
          began: startedAt,
          query: (soql) => this.deps.orgAccess.query(orgId, soql),
          judge: (records) => this.checkGuard(options, 'update', TASK, records),
          update: (records, asLeft) => this.updateOwn(orgId, TASK, records, asLeft),
          cancelled: () => options.signal?.aborted === true,
        });
        flagsNotKept = linkedWithoutNote(linkedWithout);
      }
      if (ACTIVITY_OF_RELATION[objectApiName] !== undefined) {
        rows = tiesToSend(objectApiName, aligned, mapping, leftToThePlatform, emailsAfterTheirTask);
        flagsNotKept = await this.matchActivityRelations(
          options,
          objectApiName,
          rows,
          mapping,
          reused,
          fixedAtInsert.get(objectApiName) ?? new Set(),
          leftToThePlatform,
        );
        if (objectApiName === EMAIL_RELATION) await tiedLate.about(rows, mapping, reused);
      }
      if (objectApiName === OPPORTUNITY_CONTACT_ROLE) {
        flagsNotKept = await this.matchContactRolesWrittenWithOpportunities(options, {
          working,
          aligned,
          refIndex,
          mapping,
          reused,
          withTheirRecord,
          pendingFk,
          fixedAtInsert: fixedAtInsert.get(objectApiName) ?? new Set(),
        });
      }
      /** Of its records, those linked to what the platform wrote with one the load inserted. */
      const writtenByThePlatform = aligned.filter(({ referenceId }) => {
        const along = withTheirRecord.get(referenceId);
        return along !== undefined && !reused.has(along);
      }).length;
      const lifecycle = STATUS_LIFECYCLES[objectApiName];
      let startingRecords = lifecycle
        ? await this.startAsDrafts(orgId, objectApiName, lifecycle, rows, deferredStatuses)
        : rows;
      if (objectApiName === EMAIL_MESSAGE && !taskTurnOver && tasksToInsert.size > 0) {
        // One a relation is to tie waits for none: see `loadEmailTasks.ts`.
        startingRecords = withoutTheTaskOfTheTied(
          startingRecords,
          emailsTiedBy(alignedByObject.get(EMAIL_RELATION) ?? [], mapping, startingRecords),
        );
        const waits = (fields: Record<string, unknown>): boolean =>
          waitsForItsTask(fields, (id) => refIndex.get(id)) &&
          tasksToInsert.has(String(fields.ActivityId));
        emailsAfterTheirTask.push(...startingRecords.filter((r) => waits(r.fields)));
        startingRecords = startingRecords.filter((r) => !waits(r.fields));
      }
      /*
       * A cancel that came while the object's relations were looked up or
       * given their flags back, or while its statuses were read, stops the
       * load before its other rows are inserted, as it stops it between two
       * objects. Nothing looked at it there: the rows the target did not hold
       * were inserted after it. The object's line says what it came to — the
       * relations it linked, the flags that did not go back — and how many of
       * its rows the cancel kept from the target. An object whose every row
       * was linked has nothing left to insert, and ends as it would have.
       */
      const leftToInsert = startingRecords.filter((r) => !reused.has(r.referenceId)).length;
      const stoppedBeforeTheInsert = options.signal?.aborted === true && leftToInsert > 0;
      /*
       * Insert rows of the object. When the write sending again the rows the
       * target refused on their fields throws, what the first write put in is
       * counted where the line the failure ends the object on reads it
       * (`endOnItsFailure`) — unless `keepOnFailure` keeps it elsewhere.
       */
      const insert = (
        records: Array<{ referenceId: string; fields: Record<string, unknown> }>,
        count: number,
        keepOnFailure: (soFar: PerObjectLoadResult) => void = (soFar) => perObject.push(soFar),
      ): Promise<PerObjectLoadResult> =>
        this.insertObject(
          options,
          objectApiName,
          count,
          records,
          refIndex,
          mapping,
          reused,
          pendingFk,
          duplicatePatterns,
          created,
          writtenWithout,
          refusedIn(perObject),
          keepOnFailure,
        );
      // A custom price is refused for a product with no standard one, so the
      // standard prices are written first, in a call of their own.
      const standardRef = working.standardPricebook;
      let objectResult: PerObjectLoadResult;
      if (stoppedBeforeTheInsert) {
        objectResult = {
          objectApiName,
          fromFiles,
          inserted: 0,
          reused: startingRecords.length - leftToInsert,
          skippedDuplicates: [],
          failed: [],
          notInserted: leftToInsert,
        };
      } else if (isPricebookEntry(objectApiName) && standardRef) {
        const standardPrices = await insert(
          startingRecords.filter((r) => r.fields[PRICEBOOK_ENTRY_BOOK_FIELD] === standardRef),
          0,
        );
        const custom = startingRecords.filter(
          (r) => r.fields[PRICEBOOK_ENTRY_BOOK_FIELD] !== standardRef,
        );
        /*
         * The custom prices are a write of their own: a cancel that came
         * during the standard ones stops the load before them, as it stops it
         * before any other write, once the object's line has said what it
         * wrote and how many of its prices the cancel kept from the target.
         * Nothing looked at it here, and the custom prices were written after
         * it; then stopped at once, the load counted the standard prices and
         * said nothing of them, the object's last word that it was inserting.
         */
        if (options.signal?.aborted) {
          const linked = custom.filter((r) => reused.has(r.referenceId)).length;
          const counted = { ...standardPrices, fromFiles, reused: standardPrices.reused + linked };
          // The custom prices it does not link, and the standard ones a call
          // it stopped before kept back.
          const notInserted =
            startingRecords.length -
            counted.inserted -
            counted.reused -
            counted.skippedDuplicates.length -
            counted.failed.length;
          objectResult = { ...counted, ...(notInserted > 0 ? { notInserted } : {}) };
        } else {
          /** What the custom prices came to when the write sending some of them again threw. */
          const customSoFar: { result?: PerObjectLoadResult } = {};
          const customPrices = await insert(custom, fromFiles, (soFar) => {
            customSoFar.result = soFar;
          }).catch((err: unknown) => {
            // Counted, as at a cancel: the standard prices are in the target,
            // with the custom ones the first write of theirs put in when what
            // threw was the write sending again those the target refused on
            // their fields. The line that ends the object adds the custom
            // prices the failure kept from it: see `endOnItsFailure`.
            perObject.push(
              customSoFar.result
                ? mergeResults(standardPrices, customSoFar.result)
                : { ...standardPrices, fromFiles },
            );
            throw err;
          });
          objectResult = mergeResults(standardPrices, customPrices);
        }
      } else {
        const written = insert(startingRecords, fromFiles);
        if (objectApiName === EMAIL_RELATION) {
          // However the write ended: the platform rewrote the tasks of those that went.
          const settle = () => tiedLate.settle(mapping, reused);
          emailsTiedLate = await written.then(settle, settle);
          flagsNotKept = [flagsNotKept, ...(emailsTiedLate?.notes ?? [])]
            .filter(Boolean)
            .join(', ');
        }
        objectResult = await written;
      }
      // Its writes are done: the line that ends it follows.
      endTheObjectWritten = undefined;
      if (objectApiName === CONTACT) settleTheContactsSent();
      objectResult = withPersonContacts(objectResult);
      if (writtenByThePlatform > 0) objectResult = { ...objectResult, writtenByThePlatform };
      if (directRelations) objectResult = { ...objectResult, directRelations };
      if (linkedWithout) objectResult = { ...objectResult, linkedWithout };
      if (emailsTiedLate) objectResult = { ...objectResult, emailsTiedLate };
      /*
       * Stopped at the email object — before its insert, or before a call of
       * it — the load stops once its line is said, before the task object's
       * turn: the emails that wait for their task are kept from the target
       * with its other rows, and counted with them.
       */
      const waitingToInsert =
        objectApiName === EMAIL_MESSAGE
          ? emailsAfterTheirTask.filter((r) => !reused.has(r.referenceId)).length
          : 0;
      if ((objectResult.notInserted ?? 0) > 0) {
        objectResult.notInserted = (objectResult.notInserted ?? 0) + waitingToInsert;
      }
      /** The rows the cancel kept from the target, said on the object's line before the load stops. */
      const notInserted = objectResult.notInserted ?? 0;
      // Stopped before its insert, an object that linked nothing is counted
      // all the same, as one whose write the cancel came before is: the rows
      // the cancel kept from the target, which its line says, are what the
      // audit trail counts as not sent. Left out of what the load wrote, as
      // an object it never reached is, they were counted nowhere.
      perObject.push(objectResult);
      const leftOutNote = [
        leftOutNoteOf(objectApiName, flagsNotKept),
        ...loadPricesClauses(objectResult, created.prices),
      ].join(', ');
      const waiting = waitingForTheirTask(objectApiName);
      // Stopped, not done: ended done, an object the cancel cut short read as
      // written whole beside the ones that were. One the target refused a row
      // of stays a failure, which is what there is to act on.
      const failedSome =
        objectResult.failed.length > 0 ||
        directRelationsFell(directRelations) ||
        emailsTiedLate?.short === true ||
        linkedWithout?.some(({ why }) => why !== 'stopped') === true;
      let status: FrozenLoadProgressEvent['status'] = failedSome ? 'error' : 'done';
      if (!failedSome && notInserted > 0) status = 'stopped';
      const progress = 25 + Math.round((55 * objectIndex) / Math.max(insertOrder.length, 1));
      // The rows written again without the fields the target refused them
      // on: which field, how many, what refused it and in what words.
      const message = `${objectApiName}: ${objectResult.inserted} inserted, ${objectResult.reused} reused, ${objectResult.skippedDuplicates.length} duplicates skipped, ${objectResult.failed.length} failed${waiting}${keptBackByTheCancel(notInserted)}${writtenWithoutFieldsNote(objectResult.writtenWithoutFields)}`;
      if (waiting && notInserted === 0) {
        // A step on the way: the write of the emails that wait for their task
        // ends the object, in one line with this one. See `emailsWrittenFirst`.
        emailsWrittenFirst = {
          status: failedSome ? 'error' : 'done',
          message,
          notes: leftOutNote,
          waiting: waitingToInsert,
        };
        emit({ phase: 'insert', objectName: objectApiName, status: 'started', progress, message });
      } else {
        emit({
          phase: 'insert',
          objectName: objectApiName,
          status,
          progress,
          message: `${message}${leftOutNote}`,
        });
      }
      // A task object stopped before its insert still hands on the emails
      // that waited for it: they stop at the checkpoint their write begins
      // with, and the email object ends on its first write's line.
      if (objectApiName === TASK) await insertEmailsAfterTheirTask();
      if (notInserted > 0) await checkpointBetweenObjects();
    }
    // Emails still waiting for their task — the task object never had its
    // turn — go in with what the load could give them.
    await insertEmailsAfterTheirTask();

    // 8. Pass 2: patch nullified cycle FKs (CycleFkPatcher pattern). A cancel
    //    that cuts this pass or the statuses short ends its line stopped,
    //    with what the cancel kept back of it, and the load at the check that
    //    follows. Read against the writer's answers alone, the writes it kept
    //    back were counted nowhere, and the line ended done. A write of the
    //    pass's own that throws ends its line failed, with what it did, what
    //    the failure kept back and why, and the load fails on it: see
    //    `endOfTheStep`.
    await checkpoint();
    emit({ phase: 'pass2', status: 'started', progress: 82, message: 'Patching cycle FKs' });
    const cyclePass: PassSoFar<FrozenLoadReport['pass2']> = {
      report: { resolved: 0, unresolved: [] },
      unanswered: 0,
    };
    // An opportunity's synced quote, set here, makes its products the quote's
    // lines: left unset where the load wrote fewer of these than of those,
    // and said. See `syncedQuotes.ts`.
    const unsynced = quotesLeftUnsynced(alignedByObject, (referenceId) => mapping.has(referenceId));
    const leftUnset = new Set(unsynced.map((left) => left.opportunity));
    const patches = pendingFk.filter(
      (pending) =>
        pending.objectApiName !== OPPORTUNITY_OBJECT ||
        pending.field !== SYNCED_QUOTE_FIELD ||
        !leftUnset.has(pending.referenceId),
    );
    const unsetNote =
      unsynced.length > 0
        ? `, ${unsynced.length} synced quote${unsynced.length === 1 ? '' : 's'} left unset`
        : '';
    const endOfPass2 = (failedOn?: { cause: unknown }): FrozenLoadProgressEvent =>
      endOfTheStep(
        {
          phase: 'pass2',
          progress: 88,
          did: `Pass 2: ${cyclePass.report.resolved} resolved, ${cyclePass.report.unresolved.length} unresolved${unsetNote}`,
          refused: cyclePass.report.unresolved.length,
          notDone: cyclePass.unanswered,
          done: 'resolved',
        },
        failedOn,
      );
    try {
      await this.patchCycleFks(options, patches, mapping, created, cyclePass);
    } catch (err: unknown) {
      emit(endOfPass2({ cause: err }));
      throw err;
    }
    emit(endOfPass2());
    const pass2 = cyclePass.report;

    // 8b. Statuses set aside at insert, now that each record's children are in.
    //     Said nowhere before their write, they have a line only once there is
    //     something to say: what they applied, what the target refused, what
    //     the cancel or a failure kept back.
    await checkpoint();
    const statusPass: PassSoFar<FrozenLoadReport['statuses']> = {
      report: { restored: 0, refused: [] },
      unanswered: 0,
    };
    const endOfTheStatuses = (failedOn?: { cause: unknown }): FrozenLoadProgressEvent =>
      endOfTheStep(
        {
          phase: 'pass2',
          progress: 89,
          did: `Statuses: ${statusPass.report.restored} applied, ${statusPass.report.refused.length} refused`,
          refused: statusPass.report.refused.length,
          notDone: statusPass.unanswered,
          done: 'applied',
        },
        failedOn,
      );
    try {
      await this.applyDeferredStatuses(options, deferredStatuses, mapping, statusPass);
    } catch (err: unknown) {
      emit(endOfTheStatuses({ cause: err }));
      throw err;
    }
    const statuses = statusPass.report;
    if (statuses.restored + statuses.refused.length + statusPass.unanswered > 0) {
      emit(endOfTheStatuses());
    }

    // 9. Person contacts: what became of each person account's contact —
    //    linked at the contact object's turn to the one the platform wrote,
    //    sent as a contact of its own where the target wrote none, or why
    //    neither. Their line says it once the dataset holds some. See
    //    `linkPersonContacts`.
    await checkpoint();
    const people = await linkThePersonContacts();
    const personContact: FrozenLoadReport['personContact'] = {
      restored: people.linked.size,
      sent: [...people.own.values()],
      unresolved: people.unlinked,
    };
    if (personContacts.size > 0) {
      emit({
        phase: 'personcontact',
        status: people.unlinked.length > 0 ? 'error' : 'done',
        progress: 94,
        message:
          `Person contacts: ${people.linked.size} linked to the contact the platform wrote with ` +
          `their account, ${people.own.size} sent as contacts of their own, ` +
          `${people.unlinked.length} not linked`,
      });
    }
    // Nor is the contract written after a cancel that came since: it would
    // count as loaded what the cancel kept from the target.
    await checkpoint();

    // The load's last write is through: the mute's lease goes back now, the
    // bypass held no longer than the writes. A lease never throws as it is
    // given back; should one, the writes stand, and the load's caller gives
    // it back again and says what it left.
    await options.lease?.giveBack().catch(() => undefined);

    // 10. Persist mapping + counting contract (sas).
    emit({
      phase: 'persist',
      status: 'started',
      progress: 96,
      message: 'Persisting mapping and contract',
    });
    await persistMapping();
    const leftOut = leftToThePlatform.counts();
    const untyped = untypedFeedItems.counts();
    const heldForExcluded = heldForExclusions.counts();
    const contractPath = this.writeContract(
      options,
      working,
      perObject,
      placeholders,
      {
        now,
        startedAt,
      },
      new Set(lostObjects.keys()),
      [
        ...leftOut.map(({ objectApiName, count }) => ({
          objectApiName,
          count,
          reason: 'left-to-the-platform',
        })),
        ...untyped.map(({ objectApiName, count }) => ({
          objectApiName,
          count,
          reason: 'untyped-feed-item',
        })),
        ...heldForExcluded.map(({ objectApiName, count }) => ({
          objectApiName,
          count,
          reason: 'excluded-parent',
        })),
        ...(prepared.pricesStoodFor
          ? [
              {
                objectApiName: PRICEBOOK_ENTRY_OBJECT,
                count: prepared.pricesStoodFor.count,
                reason: 'price-stood-for',
              },
            ]
          : []),
      ],
      personContactsNotSent.size,
      writtenWithout,
      pass2.unresolved.filter((link) => link.cause === 'target-not-loaded'),
    );
    emit({ phase: 'persist', status: 'done', progress: 98, message: 'Sas artifacts written' });

    const hasErrors =
      perObject.some(
        (o) =>
          o.failed.length > 0 ||
          directRelationsFell(o.directRelations) ||
          o.linkedWithout ||
          o.emailsTiedLate?.short,
      ) ||
      pass2.unresolved.length > 0 ||
      personContact.unresolved.length > 0 ||
      statuses.refused.length > 0 ||
      purge.failures.length > 0;

    // The record types the target gave what the load created without one,
    // read once the writes are through and the lease given back: what the
    // result says rather than what the describe predicted.
    const createdKeys = new Set(created.list().flatMap(({ referenceIds }) => referenceIds));
    const recordTypesGiven = await this.readBackRecordTypes(
      orgId,
      recordsGivenAType(prepared, (referenceId) => createdKeys.has(referenceId)),
      mapping,
    );

    const sentAgainForALock = lockResent.list(purgeCounts(purge));

    const report: FrozenLoadReport = {
      status: hasErrors ? 'completed-with-errors' : 'completed',
      orgId,
      mode: { pilot: options.pilot !== undefined, reload: options.reload === true },
      startedAt: startedAt.toISOString(),
      durationMs: now().getTime() - startedAt.getTime(),
      alignment,
      placeholders,
      requiredDefaults,
      perObject,
      ...(sentAgainForALock.length > 0 ? { sentAgainForALock } : {}),
      ...mayHaveBeenWrittenPart(this.journal),
      ...this.ownRecords(orgId).said(),
      pass2,
      personContact,
      statuses,
      purge,
      ...(leftOut.length > 0 ? { leftToThePlatform: leftToThePlatformCoverage(leftOut) } : {}),
      ...(untyped.length > 0
        ? {
            untypedFeedItems: untyped.map(({ objectApiName, why, count }) => ({
              objectApiName,
              count,
              note: untypedFeedItemNote(count, why),
            })),
          }
        : {}),
      ...(heldForExcluded.length > 0
        ? { heldForExcludedParents: heldForExcludedParentsOf(heldForExcluded) }
        : {}),
      ...quotesLeftUnsyncedOf(unsynced, this.config),
      ...keysLeftEmptyOf(prepared.keysLeftEmpty),
      ...keysSharedOf(prepared.keysShared),
      ...pricesStoodForOf(prepared.pricesStoodFor),
      ...(recordTypesGiven.length > 0 ? { recordTypesGiven } : {}),
      ...(runUserId ? { runUserId } : {}),
      mappingPath: this.deps.mappingStore.filePath,
      contractPath,
    };
    emit({
      phase: 'done',
      status: report.status === 'completed' ? 'done' : 'error',
      progress: 100,
      message: `Load ${report.status}`,
    });
    return report;
  }

  /**
   * Run one DML batch past the existing ProductionGuard: a tier check, a
   * decision kept in the guard's session log when
   * `sandforge.safety.auditLogging` is on, and handed to the caller.
   */
  private async checkGuard(
    options: FrozenLoadOptions,
    operation: OperationRequest['operation'],
    objectApiName: string,
    recordCount: number,
  ): Promise<void> {
    await this.consultGuard(options, {
      orgId: options.orgId,
      orgTier: options.orgTier,
      operation,
      objectName: objectApiName,
      recordCount,
      module: 'frozendataset',
    });
  }

  /** Consult Production Guard, tell the caller what it decided, and stop on a refusal. */
  private async consultGuard(
    options: Pick<FrozenLoadOptions, 'onGuardDecision'>,
    request: OperationRequest,
  ): Promise<GuardDecision> {
    const { check, decision } = await consultProductionGuard(this.deps.guard, request);
    options.onGuardDecision?.(decision);
    if (decision === 'refused' || decision === 'declined') {
      // What the panel words it from: declined at its question, or refused
      // for the guard's reason, which the guard gives in the user's words.
      throw new LoadGuardError(
        'guard-refused',
        `Production guard refused ${request.operation} on ${request.objectName}: ${check.blockedReason ?? 'confirmation declined'}`,
        {
          decision,
          ...(decision === 'refused' && check.blockedReason !== undefined
            ? { reason: check.blockedReason }
            : {}),
        },
      );
    }
    return decision;
  }

  /** Pilot scope, from the root object the configuration names: see {@link pilotScopeOf}. */
  private filterPilotScope(dataset: FrozenDataset, rootReferenceId?: string): FrozenDataset {
    return pilotScopeOf(dataset, this.config.rootObjectApiName, rootReferenceId);
  }

  /**
   * The objects the configuration gives identity keys, with their key fields,
   * parents first in the load's `order`: a key that is a lookup names the
   * record found for its parent.
   */
  private keyedParentsFirst(order: readonly string[]): Array<[string, string[]]> {
    const rank = (objectApiName: string): number =>
      order.includes(objectApiName) ? order.indexOf(objectApiName) : order.length;
    return Object.entries(this.config.identityKeys ?? {}).sort(([a], [b]) => rank(a) - rank(b));
  }

  /**
   * Reuse existing target records matched by configured identity keys, by the
   * values the dataset holds, or those its source held where they changed
   * (`by.asHeld`). A record leaving a key field empty is asked
   * about once the alignment says what the load writes there, and so is one
   * whose key is a lookup at a record matched since (`by.unasked`): see
   * {@link reuseByKeysAsWritten}.
   */
  private async reuseByIdentityKeys(
    orgId: string,
    working: FrozenDataset,
    mapping: Map<string, string>,
    reused: Set<string>,
    keyed: ReadonlyArray<[string, string[]]>,
    by: KeyedLookupBy,
  ): Promise<void> {
    for (const [objectApiName, keyFields] of keyed) {
      const records = working.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
      for (const [referenceId, realId] of await this.findByKeys(
        orgId,
        objectApiName,
        keyFields,
        records,
        mapping,
        by,
      )) {
        mapping.set(referenceId, realId);
        reused.add(referenceId);
      }
    }
  }

  /**
   * What the target holds of `records` under `keyFields`, each value written
   * as its describe types the field: see {@link findRecordsByKeys}.
   *
   * @throws LoadConfigError before the object is read, for a key field of a
   *   type no statement compares ({@link uncomparableKey}).
   */
  private async findByKeys(
    orgId: string,
    objectApiName: string,
    keyFields: readonly string[],
    records: readonly KeyedRecord[],
    mapping: ReadonlyMap<string, string>,
    by?: KeyedLookupBy,
  ): Promise<Map<string, string>> {
    if (records.length === 0) return new Map();
    const access = this.deps.orgAccess;
    const described = await access.describe(orgId, objectApiName).catch(() => undefined);
    const refused = uncomparableKey(objectApiName, keyFields, described);
    if (refused !== undefined) {
      throw new LoadConfigError(uncomparableKeyMessage(refused), undefined, undefined, refused);
    }
    const reads = { query: (soql: string) => access.query(orgId, soql) };
    return findRecordsByKeys(reads, described, objectApiName, keyFields, records, mapping, by);
  }

  /**
   * Link each record the load would write of an object the platform never
   * deletes ({@link KEPT_BY_THE_PLATFORM}) to the one the target holds under
   * its identity key — the configuration's for the object, or its own — on
   * every load, a reload or not.
   *
   * Such a record, once inserted, is in the target for good: run on a client
   * sandbox, a load inserted business hours that its removal and a reload's
   * purge were then refused, and the reload sent them again, each refused in
   * turn — "The Business Hours Name is already in use". Matched on a reload
   * only, a load after a removal, which keeps them, would meet the same
   * refusal; and every org holds business hours of its own named `Default`,
   * which a dataset whose cases name theirs carries.
   *
   * Matched by what the load would write: a key field the dataset leaves
   * empty — the rules clear a name — takes the value the declared default
   * gives the record, the same from one load to the next. Read after the
   * alignment, which says which fields a default fills, and before the
   * required fields are settled: a record linked needs none.
   *
   * @returns The records it linked, what the alignment's line says of them,
   *   and the records whose key stays empty, per object.
   */
  private async linkWhatThePlatformKeeps(
    orgId: string,
    objectResults: readonly SchemaAlignObjectResult[],
    alignedByObject: ReadonlyMap<
      string,
      ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>
    >,
    ranks: ReadonlyMap<string, number>,
    mapping: Map<string, string>,
    reused: Set<string>,
    accountKindOf: (referenceId: string) => AccountKind,
    earlier: ReadonlyMap<string, string>,
  ): Promise<KeyedLinks> {
    const links: KeyedLinks = { linked: [], said: [], leftEmpty: [], shared: [] };
    for (const [objectApiName, ownKeys] of Object.entries(KEPT_BY_THE_PLATFORM)) {
      const keyFields = this.config.identityKeys?.[objectApiName] ?? ownKeys;
      const toWrite = (alignedByObject.get(objectApiName) ?? []).filter(
        (r) => !reused.has(r.referenceId),
      );
      if (toWrite.length === 0) continue;
      const found = await this.linkByKeysAsWritten(
        orgId,
        {
          objectApiName,
          keyFields,
          records: toWrite,
          missingRequired:
            objectResults.find((r) => r.objectApiName === objectApiName)?.missingRequired ?? [],
          ranks,
          accountKindOf,
        },
        mapping,
        reused,
        links,
        earlier,
      );
      if (found > 0) {
        links.said.push(
          `${objectApiName}: ${found} found by ${keyFields.join(', ')}, which the platform does not delete`,
        );
      }
    }
    return links;
  }

  /**
   * On a reload, link each record its identity keys could not ask about
   * before the alignment — a key field the dataset leaves empty — to the one
   * the target holds under the value the load writes there: the declared
   * default of a name the rules cleared, the same from one load to the next.
   * So is one whose key is a lookup at a record matched since they were asked
   * — the standard price book, a selling model, a parent found here, parents
   * first — by the values the dataset holds, as those were asked: never
   * looked up, a standard price keyed on its book was deleted and inserted
   * again at every reload.
   *
   * Asked about by the dataset's values alone, such a record never was: run
   * on a scratch org, a reload keyed on the name of the quotes, which the
   * rules cleared and a default filled, counted the quote an earlier load had
   * written under that name to purge and to insert again — and the refusal of
   * a purge that would take a found quote along with its opportunity never
   * saw it — while nothing said the key was not looked up. Read once the
   * alignment says which fields a default fills, before the required fields
   * are settled, a record found needing none. The objects the platform never
   * deletes are matched so on every load: see {@link linkWhatThePlatformKeeps}.
   *
   * @returns The records it linked, what the alignment's line says of them,
   *   and the records whose key stays empty even so, per object.
   */
  private async reuseByKeysAsWritten(
    orgId: string,
    loading: FrozenDataset,
    objectResults: readonly SchemaAlignObjectResult[],
    alignedByObject: ReadonlyMap<
      string,
      ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>
    >,
    ranks: ReadonlyMap<string, number>,
    mapping: Map<string, string>,
    reused: Set<string>,
    accountKindOf: (referenceId: string) => AccountKind,
    keyed: ReadonlyArray<[string, string[]]>,
    { earlier = new Map<string, string>(), ...by }: KeyedLookupBy,
  ): Promise<KeyedLinks> {
    const links: KeyedLinks = { linked: [], said: [], leftEmpty: [], shared: [] };
    for (const [objectApiName, keyFields] of keyed) {
      if (Object.prototype.hasOwnProperty.call(KEPT_BY_THE_PLATFORM, objectApiName)) continue;
      const records = leftToAsk(
        (alignedByObject.get(objectApiName) ?? []).filter((r) => !reused.has(r.referenceId)),
        loading.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [],
        keyFields,
        by,
      );
      if (records.length === 0) continue;
      const found = await this.linkByKeysAsWritten(
        orgId,
        {
          objectApiName,
          keyFields,
          records,
          missingRequired:
            objectResults.find((r) => r.objectApiName === objectApiName)?.missingRequired ?? [],
          ranks,
          accountKindOf,
        },
        mapping,
        reused,
        links,
        earlier,
      );
      if (found > 0) {
        links.said.push(
          `${objectApiName}: ${found} found by ${keyFields.join(', ')}, as the load writes ` +
            (found === 1 ? 'it' : 'them'),
        );
      }
    }
    return links;
  }

  /**
   * Link each record of `keyed` to the one the target holds under its key
   * fields, as the load writes them ({@link keysAsWritten}), noting in `links`
   * what it linked and the records whose key stays empty even so: those are
   * not looked up, and the load inserts them.
   *
   * @returns How many it linked.
   */
  private async linkByKeysAsWritten(
    orgId: string,
    keyed: KeysAsWritten,
    mapping: Map<string, string>,
    reused: Set<string>,
    links: KeyedLinks,
    earlier: ReadonlyMap<string, string>,
  ): Promise<number> {
    const { objectApiName, keyFields } = keyed;
    const asWritten = keysAsWritten(keyed, this.config.requiredFieldDefaults ?? {});
    const empty = asWritten.flatMap((r) => {
      const fields = keyFields.filter((f) => leftEmpty(r.fields[f]));
      return fields.length > 0 ? [fields] : [];
    });
    if (empty.length > 0) {
      const fields = keyFields.filter((f) => empty.some((left) => left.includes(f)));
      links.leftEmpty.push({ objectApiName, fields, count: empty.length });
      links.said.push(
        `${objectApiName}: ${empty.length} not looked up, ${fields.join(', ')} left empty`,
      );
    }
    const found = await this.findByKeys(orgId, objectApiName, keyFields, asWritten, mapping, {
      shared: links.shared,
      earlier,
    });
    for (const [referenceId, realId] of found) {
      mapping.set(referenceId, realId);
      reused.add(referenceId);
      links.linked.push(referenceId);
    }
    return found.size;
  }

  /**
   * Link what the target already holds of the catalog, before anything is
   * written: the standard price book, each record of an object the target
   * keeps one of per natural key, then each option joining a product and a
   * model this load links. What it found, as the catalog's line says it: the
   * standard book linked or not found; for each object the dataset holds
   * records of, how many of them it linked; and last, each object the target
   * could not be asked about, with why.
   */
  private async lookUpTheCatalog(
    orgId: string,
    dataset: FrozenDataset,
    mapping: Map<string, string>,
    reused: Set<string>,
  ): Promise<string[]> {
    const found: string[] = [];
    // The standard price book is matched, never inserted: every org has
    // exactly one and none can be created.
    const standardBook = dataset.standardPricebook;
    if (standardBook) {
      const [book] = await this.deps.orgAccess.query(orgId, STANDARD_PRICEBOOK_SOQL);
      if (typeof book?.Id === 'string') {
        mapping.set(standardBook, book.Id);
        reused.add(standardBook);
        found.push('standard price book linked');
      } else {
        found.push('standard price book not found');
      }
    }
    const lookups = await this.matchByNaturalKey(orgId, dataset, mapping, reused);
    const options = await this.matchSellingModelOptions(orgId, dataset, mapping, reused);
    if (catalogObjectsOf(dataset).includes(SELLING_MODEL_OPTION_OBJECT)) {
      lookups.push({ objectApiName: SELLING_MODEL_OPTION_OBJECT, linked: options });
    }
    for (const { objectApiName, linked, notAsked } of lookups) {
      if (notAsked === undefined) found.push(`${objectApiName}: ${linked} linked`);
    }
    for (const { objectApiName, notAsked } of lookups) {
      if (notAsked !== undefined) found.push(`${objectApiName} not looked up — ${notAsked}`);
    }
    return found;
  }

  /**
   * Link each record of an object the platform keeps one of per natural key
   * to the one the target holds under that key (`NATURAL_KEYS`), and say, of
   * each such object the dataset holds records of, how many it linked — or
   * why the target could not be asked.
   *
   * A selling model is one per type, pricing term and unit, and a target that
   * sells under selling models holds the ones it sells under. Inserted again,
   * the model is refused — "a product selling model already exists for this
   * combination" — and the refusal names no record. Skipped as a duplicate,
   * it left every price of the dataset sold under it without its model: a
   * lookup set at insert or never, since the platform takes no update of it,
   * and pass 2 listed each one unresolved. Forge met the refusal on a real
   * clone and links the one record the key finds; this looks the key up
   * before anything is written.
   *
   * A key field the rules cleared — `''`, what the `clear` generator leaves —
   * or did not carry says nothing of the key: such a record is not matched,
   * and the insert says what the target makes of it. `null` is a key value:
   * a one-time model has no pricing term.
   */
  private async matchByNaturalKey(
    orgId: string,
    working: FrozenDataset,
    mapping: Map<string, string>,
    reused: Set<string>,
  ): Promise<CatalogLookup[]> {
    const lookups: CatalogLookup[] = [];
    for (const [objectApiName, keyFields] of Object.entries(NATURAL_KEYS)) {
      const held = working.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
      if (held.length === 0) continue;
      const records = held.filter(
        (r) =>
          !mapping.has(r.referenceId) &&
          keyFields.every((f) => r.fields[f] !== undefined && r.fields[f] !== ''),
      );
      let found: Array<string | undefined> = [];
      if (records.length > 0) {
        try {
          found = await recordsByNaturalKey(
            (soql) => this.deps.orgAccess.query(orgId, soql),
            objectApiName,
            keyFields,
            records.map((r) => r.fields),
          );
        } catch (err: unknown) {
          // A target without the object cannot be asked. Its absence is
          // listed by the alignment, and any other refusal by the insert; the
          // catalog's line says why it was not asked.
          lookups.push({ objectApiName, linked: 0, notAsked: extractErrorMessage(err) });
          continue;
        }
      }
      let linked = 0;
      records.forEach((record, i) => {
        const id = found[i];
        if (id === undefined) return;
        mapping.set(record.referenceId, id);
        reused.add(record.referenceId);
        linked++;
      });
      lookups.push({ objectApiName, linked });
    }
    return lookups;
  }

  /**
   * Link each selling model option of the dataset whose product and model
   * this load links rather than writes — a product reused by its identity
   * keys, a model found by its natural key — to the option the target
   * already holds for that pair.
   *
   * A product is sold under a model through one option, and the target
   * holding both may well hold the option that joins them: inserted again,
   * it would be refused. Found the way Forge finds it, by the pair, before a
   * reload purges, for the reason the models are. An option of a product
   * this load writes is new with its product.
   *
   * @returns How many options it linked.
   */
  private async matchSellingModelOptions(
    orgId: string,
    working: FrozenDataset,
    mapping: Map<string, string>,
    reused: Set<string>,
  ): Promise<number> {
    const joined: Array<{ referenceId: string; pair: Record<string, string> }> = [];
    for (const record of working.objects.find(
      (o) => o.objectApiName === SELLING_MODEL_OPTION_OBJECT,
    )?.records ?? []) {
      if (mapping.has(record.referenceId)) continue;
      const product = record.fields[PRICEBOOK_ENTRY_PRODUCT_FIELD];
      const model = record.fields[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD];
      const productId = typeof product === 'string' ? mapping.get(product) : undefined;
      const modelId = typeof model === 'string' ? mapping.get(model) : undefined;
      if (productId === undefined || modelId === undefined) continue;
      joined.push({
        referenceId: record.referenceId,
        pair: {
          [PRICEBOOK_ENTRY_PRODUCT_FIELD]: productId,
          [PRICEBOOK_ENTRY_SELLING_MODEL_FIELD]: modelId,
        },
      });
    }
    if (joined.length === 0) return 0;
    const held = await existingSellingModelOptions(
      (soql) => this.deps.orgAccess.query(orgId, soql),
      joined.map((j) => j.pair),
    );
    for (const [index, id] of held) {
      mapping.set(joined[index].referenceId, id);
      reused.add(joined[index].referenceId);
    }
    return held.size;
  }

  /**
   * What a reload purges of the loads before it, and what it keeps of them as
   * its own.
   *
   * Only what a load created goes: a record it inserted, or a technical
   * placeholder. A record it linked — found by identity keys, a selling model
   * or option the target held, the standard price book, a direct relation the
   * platform made — was in the target before it, or is the platform's, and
   * stays: a reload whose rules or dataset changed since would otherwise
   * delete it, the moment this load did not match it again. A record any
   * other key of the same load names is linked, whichever key lists it as
   * created, as its removal reads it.
   *
   * A created record this load matched again — by identity keys, by a natural
   * key — is not purged: it is kept as created, under the key this load maps
   * it by, so that its removal, and the next reload, still take it. Matched
   * again means the same record, whatever key names it: a key matched to
   * another record leaves the one the earlier load created to the purge. A
   * created record of an object the platform never deletes that this load
   * does not match again is not sent to be deleted either: it is left in
   * place, the earlier load's, and counted.
   *
   * A mapping written before loads kept what they created cannot say which
   * of its records the load linked. Of it, the purge takes only what no load
   * links: never a record of an object the configuration gives identity keys
   * to, or the platform never deletes, a selling model or option, the
   * standard price book, a record whose key names no object, or one a later
   * load says it linked; each of those not matched again is left in place and
   * counted. A load that ran with identity keys the configuration no longer
   * gives could have linked a record of another object; nothing records it.
   *
   * @param matched - What this load matched. The contact of a person account
   *   it does not find again is taken out of it: see {@link PersonContactsKept}.
   */
  private async planPurge(
    orgId: string,
    previousLoads: readonly PreviousLoad[],
    matched: MatchedContacts,
  ): Promise<PurgePlan> {
    const plan: PurgePlan = {
      residuals: new Map(),
      datedBy: new Map(),
      updatedBy: new Map(),
      carried: [],
      leftUnrecorded: {},
      keptByThePlatform: {},
      personAccounts: new Map(),
      personContacts: new Set(),
    };
    const namedNow = new Map<string, string>();
    for (const [key, id] of matched.mapping) {
      if (!namedNow.has(recordKey(id))) namedNow.set(recordKey(id), key);
    }
    const seen = new Set<string>();
    const purgeOne = (objectApiName: string, id: string): void => {
      const ids = plan.residuals.get(objectApiName);
      if (ids) ids.push(id);
      else plan.residuals.set(objectApiName, [id]);
    };
    const carry = (objectApiName: string, key: string): void => {
      const last = plan.carried.at(-1);
      if (last?.objectApiName === objectApiName) last.referenceIds.push(key);
      else plan.carried.push({ objectApiName, referenceIds: [key] });
    };
    const leave = (objectApiName: string): void => {
      plan.leftUnrecorded[objectApiName] = (plan.leftUnrecorded[objectApiName] ?? 0) + 1;
    };
    /** Unrecorded records that may be the standard price book, asked about once. */
    const maybeStandardBook: string[] = [];

    // A load the target did not date is dated, by its removal, by this
    // machine's clock as it wrote its last record, read on the target's with
    // the gap between the two measured as the removal starts, give or take
    // the removal's leeway (`runSpan` in ForgeRunRemoval). Its records are
    // judged here by that same end, the gap measured now. Judged by none, an
    // order of it the purge set to Draft and gave back was never stamped, and
    // the removal of the load kept it as changed since.
    const aheadMs = previousLoads.some((previous) => previous.created && !previous.writtenBetween)
      ? await this.targetClockAheadMs()
      : Number.NaN;

    // What a load that says what it created linked, per load; and every
    // record any of them linked, which a load that does not say what it
    // created never has purged on its word.
    const linkedBy = previousLoads.map((previous) => {
      const linked = new Set<string>();
      if (!previous.created) return linked;
      const createdKeys = new Set(previous.created.flatMap((object) => object.referenceIds));
      for (const [key, id] of previous.mapping) {
        if (!createdKeys.has(key)) linked.add(recordKey(id));
      }
      return linked;
    });
    const linkedByAny = new Set(linkedBy.flatMap((linked) => [...linked]));

    previousLoads.forEach((previous, index) => {
      if (!previous.created) {
        for (const [key, id] of previous.mapping) {
          const record = recordKey(id);
          if (namedNow.has(record) || seen.has(record)) continue;
          seen.add(record);
          const objectApiName = objectFromMappingKey(key);
          if (this.mayHaveLinked(objectApiName, key) || linkedByAny.has(record)) {
            leave(objectApiName);
          } else if (objectApiName === 'Pricebook2' && !key.startsWith(PLACEHOLDER_KEY_PREFIX)) {
            maybeStandardBook.push(id);
          } else {
            purgeOne(objectApiName, id);
          }
        }
        return;
      }
      // As its removal reads a record unchanged since the load: modified no
      // later than the load's last write, or than what a removal left on it.
      const lastWrite = previous.writtenBetween
        ? epochOf(previous.writtenBetween.last)
        : epochOf(previous.endedAt) + aheadMs + CLOCK_LEEWAY_MS;
      const stampOf = new Map(
        Object.entries(previous.removalStamps ?? {}).map(([id, date]) => [
          recordKey(id),
          epochOf(date),
        ]),
      );
      for (const { objectApiName, referenceIds } of previous.created) {
        for (const key of referenceIds) {
          const id = previous.mapping.get(key);
          if (id === undefined) continue;
          const record = recordKey(id);
          if (linkedBy[index].has(record) || seen.has(record)) continue;
          seen.add(record);
          const ownKey = namedNow.get(record);
          if (ownKey !== undefined) {
            carry(objectApiName, ownKey);
            continue;
          }
          // What the platform never deletes stays the earlier load's, in
          // place: sent to be deleted, it was refused at every reload.
          if (this.keptByThePlatform(objectApiName)) {
            plan.keptByThePlatform[objectApiName] =
              (plan.keptByThePlatform[objectApiName] ?? 0) + 1;
            continue;
          }
          purgeOne(objectApiName, id);
          const dated = [lastWrite, stampOf.get(record) ?? Number.NaN].filter(Number.isFinite);
          if (dated.length > 0) plan.datedBy.set(record, Math.max(...dated));
          if (previous.updatesSent) plan.updatedBy.set(record, previous);
        }
      }
    });

    // A price book a mapping that does not say what its load created names
    // may be the standard one, which every load links and none can delete.
    // A target that cannot say which is the standard one has none purged.
    if (maybeStandardBook.length > 0) {
      let standard: string | undefined;
      try {
        const [book] = await this.deps.orgAccess.query(orgId, STANDARD_PRICEBOOK_SOQL);
        standard = typeof book?.Id === 'string' ? recordKey(book.Id) : '';
      } catch {
        standard = undefined;
      }
      for (const id of maybeStandardBook) {
        if (standard === undefined || recordKey(id) === standard) leave('Pricebook2');
        else purgeOne('Pricebook2', id);
      }
    }
    // What a record of an object it deactivates hangs from stays: deleted, it takes that record along.
    const undeletable = this.config.undeletableObjects ?? {};
    if (Object.keys(undeletable).length > 0) {
      const reads = deactivatedHoldReads(this.deps.orgAccess, orgId);
      const known = (await this.deps.mappingStore.deactivatedByReloads?.()) ?? {
        keys: new Set<string>(),
        whole: false,
      };
      const writtenWith = writtenWithLoads(previousLoads);
      const others = new OthersUnderKept((key) => seen.has(key) || writtenWith.has(key), known);
      const people = new PersonContactsKept(
        (key) => writtenWith.has(key),
        (key) => seen.has(key) || known.keys.has(key),
        (key) => namedNow.get(key),
        matched.personContacts,
      );
      plan.keptUnderDeactivated = await keptUnderDeactivated(
        reads,
        plan.residuals,
        undeletable,
        (record, read) => {
          others.see(record);
          people.see(record, read);
        },
      );
      plan.othersUnderKept = others.said();
      plan.personAccounts = people.accounts;
      for (const id of people.accounts.keys()) purgeOne(CONTACT, id);
      people.unmatch(matched);
    }
    plan.personContacts = new Set([
      ...[...plan.personAccounts.keys()].map(recordKey),
      ...contactsGoneWith(previousLoads, plan.residuals.get(ACCOUNT) ?? []),
    ]);
    return plan;
  }

  /**
   * How far the target's clock runs ahead of this machine's, read as Forge's
   * removal reads it: the target's time against this machine's halfway
   * through the call that asks it. NaN when the target does not tell it, or
   * nothing was given to ask it with.
   */
  private async targetClockAheadMs(): Promise<number> {
    const serverTime = this.deps.serverTime;
    if (!serverTime) return Number.NaN;
    const before = Date.now();
    try {
      const now = epochOf(await serverTime());
      return now - (before + Date.now()) / 2;
    } catch {
      return Number.NaN;
    }
  }

  /** What the purge would take along or cut loose: see {@link readUnderThePurge}. */
  private foundUnderThePurge(
    orgId: string,
    plan: Pick<PurgePlan, 'residuals' | 'personContacts'>,
    mapping: ReadonlyMap<string, string>,
    refIndex: ReadonlyMap<string, string>,
  ): Promise<FoundUnderThePurge[]> {
    return readUnderThePurge(
      {
        describe: (objectApiName) => this.deps.orgAccess.describe(orgId, objectApiName),
        readRecords: (objectApiName, fields, ids) =>
          this.readRecords(orgId, objectApiName, fields, ids),
      },
      plan.residuals,
      mapping,
      refIndex,
      Object.keys(this.config.undeletableObjects ?? {}),
      plan.personContacts,
    );
  }

  /**
   * Whether a load could have linked, rather than written, a record of an
   * object: one the configuration gives identity keys to, one the target
   * keeps one of per natural key, a selling model option, or one no key
   * names. A technical placeholder is always written.
   */
  private mayHaveLinked(objectApiName: string, key: string): boolean {
    if (key.startsWith(PLACEHOLDER_KEY_PREFIX)) return false;
    return (
      objectApiName === 'Unknown' ||
      objectApiName === SELLING_MODEL_OPTION_OBJECT ||
      Object.prototype.hasOwnProperty.call(NATURAL_KEYS, objectApiName) ||
      Object.prototype.hasOwnProperty.call(KEPT_BY_THE_PLATFORM, objectApiName) ||
      Object.prototype.hasOwnProperty.call(this.config.identityKeys ?? {}, objectApiName)
    );
  }

  /**
   * Whether a reload's purge leaves the records of an object in place, never
   * sending their delete: the platform deletes none of them
   * ({@link KEPT_BY_THE_PLATFORM}), and the configuration gives no field to
   * deactivate them by (`undeletableObjects`).
   */
  private keptByThePlatform(objectApiName: string): boolean {
    return (
      Object.prototype.hasOwnProperty.call(KEPT_BY_THE_PLATFORM, objectApiName) &&
      this.config.undeletableObjects?.[objectApiName] === undefined
    );
  }

  /**
   * Purge what earlier loads created and this one does not reuse
   * ({@link planPurge}). Deletion runs children-before-parents (reverse
   * insertion order; objects unknown to the current graph last). Undeletable
   * objects are deactivated instead, the contacts of the person accounts it
   * keeps for them with the others ({@link PersonContactsKept}). Each record
   * deleted, found deleted or deactivated is noted in `settled`: no longer
   * the earlier load's.
   *
   * An order past Draft is set to Draft before anything is deleted, and one
   * the purge leaves in the org — its delete refused, or not reached when a
   * cancel or a failure stopped the purge — gets its status back on the way
   * out, as Forge's removal gives it back: see {@link giveStatusesBack}. A
   * contract past Draft is deleted as it stands (`DELETED_PAST_DRAFT`).
   *
   * Once the rest has gone, what the target refused to delete is sent once
   * more ({@link purgeAgain}), then read back ({@link settleTakenAlong}).
   *
   * @param notReached - Set on the way out to how many residuals no write of
   *   the purge answered for: at its end, the ones the load's cancel kept
   *   from the target — those of the writes it stopped the purge before, and
   *   past the answer of a write it cut short — the load's writer answering
   *   every other; when a write of its own threw, the ones the failure did.
   * @param secondTry - Set as the purge goes to what its second try did.
   */
  private async purgeResiduals(
    options: FrozenLoadOptions,
    plan: Pick<PurgePlan, 'residuals'> & {
      asLeft: AsItsLoadLeft;
      /** Keeps the dates the purge moved so far on the person accounts it leaves. */
      keepDates: () => Promise<void>;
    },
    reverseOrder: string[],
    purge: PurgeReport,
    checkpoint: () => Promise<void>,
    settled: Set<string>,
    notReached: { residuals: number },
    secondTry: PurgeSecondTry,
  ): Promise<void> {
    const residualsByObject = plan.residuals;
    /** Records set to Draft for their delete, until they get their status back. */
    const drafted: DraftedResidual[] = [];
    const planned = [...residualsByObject.values()].reduce((sum, ids) => sum + ids.length, 0);
    /**
     * Residuals a write of the purge answered for, and the direct relations
     * it leaves to go with their contact: what no cancel, and no failure,
     * kept from the target.
     */
    let reached = 0;
    const countNotReached = (): void => {
      notReached.residuals = planned - reached;
    };
    // Every way out once a status was set to Draft — the purge's end, a
    // cancel, a write that failed — first gives what the purge leaves in the
    // org its status back. Stopped between an order set to Draft and its
    // delete, a reload left the order deactivated, and the load that created
    // it named with an order modified after it: that load's removal kept the
    // order as changed since.
    const giveBack = async (): Promise<void> => {
      const left = drafted.splice(0);
      if (left.length > 0) await this.giveStatusesBack(options, left, purge);
    };
    const stop = async (): Promise<void> => {
      if (options.signal?.aborted) await giveBack();
      await checkpoint();
    };
    const known = reverseOrder.filter((o) => residualsByObject.has(o));
    const unknown = [...residualsByObject.keys()].filter((o) => !reverseOrder.includes(o)).sort();
    const order = [...known, ...unknown];
    /** What the session read of the residuals before the purge deleted anything. */
    let before: ReadBeforePurge = { inSight: new Set(), unread: new Set() };
    const kept = new PurgeKept(this.deps.orgAccess, options.orgId);
    try {
      before = await this.residualsInSight(options.orgId, residualsByObject);
      // An activated order keeps its products and itself from being deleted —
      // "unable to modify activated order" — and the last load activated them.
      // Back to a draft first, and the deletes below can do their work.
      await this.draftResiduals(options, plan, drafted, stop);
      for (const objectApiName of order) {
        const ids = residualsByObject.get(objectApiName) ?? [];
        const deactivationField = this.config.undeletableObjects?.[objectApiName];
        if (deactivationField !== undefined) {
          await stop();
          await this.checkGuard(options, 'update', objectApiName, ids.length);
          await this.deps.look?.beforeWriting?.(objectApiName);
          const outcomes = await this.updateRecords(
            options.orgId,
            objectApiName,
            ids.map((id) => ({ Id: id, [deactivationField]: false })),
          );
          outcomes.forEach((outcome, i) => {
            if (outcome.success) {
              purge.deactivated[objectApiName] = (purge.deactivated[objectApiName] ?? 0) + 1;
              settled.add(recordKey(ids[i]));
            } else {
              purge.failures.push({ objectApiName, recordId: ids[i], errors: outcome.errors });
            }
          });
          reached += outcomes.length;
          // At once, as for an order below: the deletes after may last minutes.
          await plan.keepDates();
        } else {
          // A standard price goes only once the custom prices of its product
          // have: asked for both in one call, the target refused the standard
          // one with an UNKNOWN_EXCEPTION. The insert's rule, run backwards.
          const rounds = isPricebookEntry(objectApiName)
            ? await this.customPricesFirst(options.orgId, ids)
            : objectApiName === ACCOUNT_CONTACT_RELATION
              ? [await this.withoutDirectRelations(options.orgId, ids)]
              : [ids];
          reached += ids.length - rounds.reduce((sum, round) => sum + round.length, 0);
          for (const all of rounds) {
            const round = kept.sendable(objectApiName, all, (left) => purge.failures.push(left));
            reached += all.length - round.length;
            if (round.length === 0) continue;
            await stop();
            await this.checkGuard(options, 'delete', objectApiName, round.length);
            const outcomes = await this.deleteRecords(options.orgId, objectApiName, round);
            await kept.answered(objectApiName, round, outcomes);
            // Already gone is what a purge wants: a parent deleted a step
            // earlier takes its cascading children with it. Run for real, a
            // reload counted ten of those as failures and called a clean load
            // one with errors.
            outcomes.forEach((outcome, i) => {
              if (purgedBy(outcome)) {
                countPurged(purge, objectApiName, recordKey(round[i]), outcome, before);
                settled.add(recordKey(round[i]));
              } else {
                purge.failures.push({ objectApiName, recordId: round[i], errors: outcome.errors });
              }
            });
            reached += outcomes.length;
          }
        }
      }
      await this.purgeAgain(options, order, purge, settled, stop, secondTry, before, kept);
    } catch (err: unknown) {
      await giveBack();
      countNotReached();
      throw err;
    }
    // Read once every delete went out, as the removal reads it, and not after
    // a cancel: stopped, the purge sends nothing more but its statuses back.
    if (!options.signal?.aborted) {
      await this.settleTakenAlong(options.orgId, purge, settled, before.inSight);
    }
    await giveBack();
    countNotReached();
  }

  /**
   * The keys of the residuals the session can read, read before the purge
   * deletes anything: what tells, once it is through, a record a parent took
   * along from one the session cannot see, which a query no more finds than a
   * deleted one. An object that cannot be read has none of its records read.
   */
  private async residualsInSight(
    orgId: string,
    residuals: ReadonlyMap<string, readonly string[]>,
  ): Promise<ReadBeforePurge> {
    const inSight = new Set<string>();
    const unread = new Set<string>();
    for (const [objectApiName, ids] of residuals) {
      try {
        for (const row of await this.readRecords(orgId, objectApiName, [], ids)) {
          if (typeof row.Id === 'string') inSight.add(recordKey(row.Id));
        }
      } catch {
        // Unread: no record of it is taken for gone by a read that misses it.
        unread.add(objectApiName);
      }
    }
    return { inSight, unread };
  }

  /**
   * Send once more, children first, the deletes the target refused, once the
   * rest of the purge has gone, and only once: what was refused for a record
   * the purge deleted after it then goes. The second answer counts — deleted,
   * or already gone, is purged; refused again stays a failure, in the
   * target's words of that answer. A deactivation the target refused is not
   * sent again.
   *
   * One left as someone changed it meanwhile, and what it hangs from, are not
   * sent again: they stay ({@link PurgeKept}).
   *
   * Forge's removal learnt it on a sandbox: a catalog's selling model options
   * refused while the active prices they are sold under stood, the prices
   * deleted next, and the options left behind with their products. Purged
   * children first, a reload runs the same order.
   */
  private async purgeAgain(
    options: FrozenLoadOptions,
    order: readonly string[],
    purge: PurgeReport,
    settled: Set<string>,
    stop: () => Promise<void>,
    secondTry: PurgeSecondTry,
    before: ReadBeforePurge,
    kept: PurgeKept,
  ): Promise<void> {
    const indexOf = (objectApiName: string, recordId: string): number =>
      purge.failures.findIndex(
        (failure) => failure.objectApiName === objectApiName && failure.recordId === recordId,
      );
    for (const objectApiName of order) {
      if (this.config.undeletableObjects?.[objectApiName] !== undefined) continue;
      const refused = kept.sendable(
        objectApiName,
        purge.failures.flatMap((of) => (of.objectApiName === objectApiName ? [of.recordId] : [])),
        (left) => purge.failures.splice(indexOf(objectApiName, left.recordId), 1, left),
      );
      if (refused.length === 0) continue;
      // Custom prices before standard ones, as on the first try.
      const rounds = isPricebookEntry(objectApiName)
        ? await this.customPricesFirst(options.orgId, refused).catch(() => [refused])
        : [refused];
      for (const round of rounds) {
        if (round.length === 0) continue;
        await stop();
        await this.checkGuard(options, 'delete', objectApiName, round.length);
        const outcomes = await this.deleteRecords(options.orgId, objectApiName, round);
        await kept.answered(objectApiName, round, outcomes);
        outcomes.forEach((outcome, i) => {
          const at = indexOf(objectApiName, round[i]);
          if (at < 0) return;
          secondTry.tried++;
          if (purgedBy(outcome)) {
            purge.failures.splice(at, 1);
            countPurged(purge, objectApiName, recordKey(round[i]), outcome, before);
            settled.add(recordKey(round[i]));
            secondTry.went++;
          } else {
            purge.failures[at] = { objectApiName, recordId: round[i], errors: outcome.errors };
          }
        });
      }
    }
  }

  /**
   * Count as purged the records the target refused that it no longer holds:
   * a parent the purge deleted after them took them along (`takenAlong`),
   * and each is no longer the earlier load's (`settled`).
   *
   * Children go first, and the target refuses some of them under their
   * parent: a sandbox would not delete a contract item price under its
   * activated contract, then deleted the contract, and the price with it.
   * Counted among the failures, such a price ended the purge's line failed
   * and the load with errors, for a record no longer in the org, and the
   * mapping kept it with the earlier load, for the next reload or removal to
   * find gone. Sent again once the rest has gone, such a record now answers
   * that it is gone; read back, what went after its second try.
   *
   * Only a record the session read before the purge is taken for gone when
   * the read misses it (`inSight`): one it cannot see comes back no more than
   * a deleted one, and taken for gone, it was counted purged, and dropped
   * from the earlier load's records, while it stayed in the org. Such a
   * record, and every one of them when the read fails, stays a failure, which
   * says it was not checked.
   */
  private async settleTakenAlong(
    orgId: string,
    purge: PurgeReport,
    settled: Set<string>,
    inSight: ReadonlySet<string>,
  ): Promise<void> {
    for (const objectApiName of new Set(purge.failures.map((failure) => failure.objectApiName))) {
      const refused = purge.failures
        .filter((failure) => failure.objectApiName === objectApiName)
        .map((failure) => failure.recordId);
      const read = (ids: readonly string[]) => this.readRecords(orgId, objectApiName, [], ids);
      const { gone, unchecked, failure } = await takenAlong(refused, read, (id) =>
        inSight.has(recordKey(id)),
      );
      const notChecked = failure
        ? `Not checked: not read back once the purge was through, to tell whether deleting a parent after it deleted it too — ${failure}`
        : `Not checked: the purge could not read it before its delete, nor after — gone, or out of the session's sight`;
      const uncheckedKeys = new Set(unchecked.map(recordKey));
      for (const entry of purge.failures) {
        if (
          entry.objectApiName !== objectApiName ||
          !uncheckedKeys.has(recordKey(entry.recordId))
        ) {
          continue;
        }
        if (!entry.errors.includes(notChecked)) entry.errors = [...entry.errors, notChecked];
      }
      const goneKeys = new Set(gone.map(recordKey));
      if (goneKeys.size === 0) continue;
      const left = purge.failures.filter(
        (entry) =>
          entry.objectApiName !== objectApiName || !goneKeys.has(recordKey(entry.recordId)),
      );
      purge.failures.splice(0, purge.failures.length, ...left);
      purge.deleted[objectApiName] = (purge.deleted[objectApiName] ?? 0) + goneKeys.size;
      for (const key of goneKeys) settled.add(key);
    }
  }

  /**
   * Set to Draft the records to purge of an object with a status lifecycle —
   * an order — that are past Draft, each noted in `drafted` with the status
   * it had before the call is made: an update the target applied without
   * answering is given back all the same. A refusal here shows again, with
   * its reason, as the delete that follows; so does a record whose status
   * could not be read, which is left as it is. A contract is left as it
   * stands, with no status to give back: the target deletes an activated one,
   * and would not set it back to Draft (`DELETED_PAST_DRAFT`).
   */
  private async draftResiduals(
    options: FrozenLoadOptions,
    plan: Pick<PurgePlan, 'residuals'> & { asLeft: AsItsLoadLeft },
    drafted: DraftedResidual[],
    stop: () => Promise<void>,
  ): Promise<void> {
    for (const [objectApiName, lifecycle] of Object.entries(STATUS_LIFECYCLES)) {
      if (DELETED_PAST_DRAFT.has(objectApiName)) continue;
      const ids = plan.residuals.get(objectApiName);
      if (!ids || ids.length === 0) continue;
      const categories = await this.statusCategories(options.orgId, lifecycle);
      const draft = categories?.draft;
      if (!categories || !draft) continue;
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await this.readRecords(
          options.orgId,
          objectApiName,
          ['Status', 'LastModifiedDate', 'LastModifiedById'],
          ids,
        );
      } catch {
        continue;
      }
      const pastDraft = rows.flatMap((row): DraftedResidual[] => {
        const category = categories.categoryOf.get(String(row.Status));
        if (typeof row.Id !== 'string' || category === undefined || category === 'Draft') {
          return [];
        }
        return [
          {
            objectApiName,
            id: row.Id,
            draft,
            status: String(row.Status),
            unchanged: plan.asLeft(
              recordKey(row.Id),
              epochOf(row.LastModifiedDate),
              row.LastModifiedById,
            ),
          },
        ];
      });
      // One someone changed since the load began is left as it is, or it would
      // be dated as the purge's own: its delete leaves it too.
      const changed = await this.deps.look?.staying(
        objectApiName,
        pastDraft.map(({ id }) => id),
      );
      const toDraft = pastDraft.filter(({ id }) => changed?.has(id) !== true);
      if (toDraft.length === 0) continue;
      await stop();
      await this.checkGuard(options, 'update', objectApiName, toDraft.length);
      for (const one of toDraft) drafted.push(one);
      await this.updateRecords(
        options.orgId,
        objectApiName,
        toDraft.map(({ id }) => ({ Id: id, Status: draft })),
      );
      // Kept at once: a reload killed during its deletes gives no status
      // back, and the order it left at Draft read as changed since its load,
      // which the next reload was then refused over.
      await this.keepWhatThePurgeLeft(options.orgId, objectApiName, toDraft);
    }
  }

  /** Keep with their loads what the purge left on those of `records` that were as their load left them. */
  private async keepWhatThePurgeLeft(
    orgId: string,
    objectApiName: string,
    records: readonly DraftedResidual[],
  ): Promise<void> {
    const ids = records.flatMap(({ id, unchanged }) => (unchanged ? [id] : []));
    if (ids.length === 0) return;
    const read = this.readRecords.bind(this, orgId);
    const user = await this.runningUser(orgId);
    const stamps = await stampsLeft(read, objectApiName, ids, user, this.deps.look);
    await keepStamps(this.deps.mappingStore, stamps);
  }

  /**
   * Give each record the purge set to Draft and leaves in the org the status
   * it had, then keep what that left on the ones that were as their load left
   * them with the load that created them (`recordStamps`), as Forge's removal
   * keeps what it leaves on a run's records: a removal of that load reads the
   * date as the purge's doing, not as a change made since.
   *
   * A record someone gave another status since is left as they left it, up to
   * the update itself ({@link updateOwn}), and one the purge deleted is gone. One whose status cannot be given back — an
   * order whose products the purge deleted is not activated again — is listed
   * among the purge's failures, and stays at Draft. One someone else modified
   * last is not stamped ({@link stampsLeft}). A target that does not say which
   * user the purge writes as has none stamped.
   *
   * Written through `restoringWriter`, which the load's cancel does not stop,
   * and never thrown: it runs on the purge's way out, and what stopped the
   * purge is what the load ends on.
   */
  private async giveStatusesBack(
    options: FrozenLoadOptions,
    drafted: readonly DraftedResidual[],
    purge: PurgeReport,
  ): Promise<void> {
    const writer = this.deps.restoringWriter ?? this.deps.writer;
    for (const objectApiName of new Set(drafted.map((record) => record.objectApiName))) {
      const records = drafted.filter((record) => record.objectApiName === objectApiName);
      const byKey = new Map(records.map((record) => [recordKey(record.id), record]));
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await this.readRecords(
          options.orgId,
          objectApiName,
          ['Status'],
          records.map((record) => record.id),
        );
      } catch (err: unknown) {
        for (const record of records) {
          leftAtDraft(purge, record, `its status was not read back: ${extractErrorMessage(err)}`);
        }
        continue;
      }
      const inDraft = rows.flatMap((row) => {
        const record = typeof row.Id === 'string' ? byKey.get(recordKey(row.Id)) : undefined;
        return record && row.Status === record.draft ? [record] : [];
      });
      if (inDraft.length > 0) await this.deps.look?.beforeWriting?.(objectApiName);
      for (let at = 0; at < inDraft.length; at += ID_IN_CHUNK) {
        const batch = inDraft.slice(at, at + ID_IN_CHUNK);
        let outcomes: OwnRecordUpdated[];
        try {
          await this.checkGuard(options, 'update', objectApiName, batch.length);
          outcomes = await this.updateOwn(
            options.orgId,
            objectApiName,
            batch.map(({ id, status }) => ({ Id: id, Status: status })),
            (status, _field, { Id: id }) => status === byKey.get(recordKey(String(id)))?.draft,
            writer,
          );
        } catch (err: unknown) {
          const reason = extractErrorMessage(err);
          outcomes = batch.map(() => ({ success: false, errors: [reason] }));
        }
        batch.forEach((record, index) => {
          const outcome = outcomes[index];
          if (outcome?.success) return;
          leftAtDraft(purge, record, outcome?.errors.join('; ') || 'the org gave no reason');
        });
      }
      await this.keepWhatThePurgeLeft(options.orgId, objectApiName, inDraft);
    }
  }

  /**
   * Update records of the target through `writer`, and keep what the lock
   * made of them for the report ({@link lockResent}): every update of the
   * load after its inserts, and of a reload's purge, goes through here.
   */
  private async updateRecords(
    orgId: string,
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    writer: FrozenDmlWriter = this.deps.writer,
    condition?: WriteCondition,
  ): Promise<OperationOutcome[]> {
    const [calls] = updateCallsOf(this.journal);
    const outcomes = calls
      ? await writer.update(orgId, objectApiName, records, condition, calls)
      : condition
        ? await writer.update(orgId, objectApiName, records, condition)
        : await writer.update(orgId, objectApiName, records);
    this.lockResent?.updated(objectApiName, outcomes);
    return outcomes;
  }

  /**
   * {@link updateRecords}, of the load's own records once they are in: what
   * someone has set since stays, and the report names it. See `OwnRecords`.
   *
   * @param asLeft - Whether a field holds what the load left there: nothing, unless said.
   */
  private updateOwn(
    orgId: string,
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    asLeft?: AsLeft,
    writer: FrozenDmlWriter = this.deps.writer,
  ): Promise<OwnRecordUpdated[]> {
    return this.ownRecords(orgId).update(
      objectApiName,
      records,
      (rows, condition) => this.updateRecords(orgId, objectApiName, rows, writer, condition),
      asLeft ? { asLeft } : {},
    );
  }

  /** What the load under way, begun at `startedAt`, updates its own records through. */
  private ownRecords(orgId: string, startedAt = new Date()): OwnRecords {
    const keep = (found: ForgeLastModified): void => this.journal?.changedBefore?.(found);
    this.own ??= new OwnRecords(
      (soql) => this.deps.orgAccess.query(orgId, soql),
      this.targetClock,
      undefined,
      new ChangedBefore(startedAt, keep, 0),
    );
    return this.own;
  }

  /**
   * Delete records of the target, and keep what the lock made of them for
   * the report ({@link lockResent}): every delete of a reload's purge goes
   * through here.
   */
  private async deleteRecords(
    orgId: string,
    objectApiName: string,
    ids: string[],
  ): Promise<OperationOutcome[]> {
    const outcomes = await this.deps.writer.delete(orgId, objectApiName, ids);
    this.lockResent?.deleted(objectApiName, ids, outcomes);
    return outcomes;
  }

  /**
   * The user the load writes to the org as, by record key; undefined when the
   * target does not say, or the question fails.
   */
  private async runningUser(orgId: string): Promise<string | undefined> {
    const user = await this.runUserIdOf(orgId);
    return user ? recordKey(user) : undefined;
  }

  /** The id of the user the load writes to the org as; undefined when the target does not say. */
  private async runUserIdOf(orgId: string): Promise<string | undefined> {
    const userId = this.deps.orgAccess.userId;
    if (!userId) return undefined;
    try {
      return (await userId.call(this.deps.orgAccess, orgId)) || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * What the target gave the records the load created without a record type,
   * read once its writes are through: one request an object, of its first
   * records (`recordTypeReadBackSoql`). A read that fails is said in the org's
   * words and fails nothing: the records are in.
   */
  private async readBackRecordTypes(
    orgId: string,
    entries: readonly RecordsGivenAType[],
    mapping: ReadonlyMap<string, string>,
  ): Promise<RecordTypeGiven[]> {
    const read: RecordTypeGiven[] = [];
    for (const { given, rule, keys } of entries) {
      const ids = keys.flatMap((key) => mapping.get(key) ?? []);
      try {
        const rows = await this.deps.orgAccess.query(
          orgId,
          recordTypeReadBackSoql(given.objectApiName, ids),
        );
        read.push({ ...given, readBack: recordTypesReadBack(rows, rule.types) });
      } catch (err: unknown) {
        const unread = extractErrorMessage(err);
        read.push({ ...given, readBack: { read: 0, types: [], unread } });
      }
    }
    return read;
  }

  /** Some records of an object by id, with `fields`, {@link ID_IN_CHUNK} ids per query. */
  private async readRecords(
    orgId: string,
    objectApiName: string,
    fields: readonly string[],
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    const columns = ['Id', ...fields].map(assertSoqlIdentifier).join(', ');
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < ids.length; i += ID_IN_CHUNK) {
      const inList = ids
        .slice(i, i + ID_IN_CHUNK)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', ');
      rows.push(
        ...(await this.deps.orgAccess.query(
          orgId,
          `SELECT ${columns} FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${inList})`,
        )),
      );
    }
    return rows;
  }

  /**
   * Resolve one record's RecordTypeId (carried as the RT *Name*) to the
   * target ID by DeveloperName — never by label, which differs between
   * orgs (mojibake included). Also strips Account.PersonContactId, which the
   * platform sets as it takes a person account and no write sets: the contact
   * it names is linked once the account is in (`linkPersonContacts`).
   */
  private async resolveRecordType(
    options: FrozenLoadOptions,
    dataset: FrozenDataset,
    objectApiName: string,
    record: FrozenRecord,
    resolvedRecordTypes: Map<string, string>,
    issues: SchemaAlignmentReport['recordTypeIssues'],
    withoutRecordType: Map<string, WithoutRecordTypeWhy>,
  ): Promise<FrozenRecord> {
    const fields = { ...record.fields };
    if (objectApiName === ACCOUNT) {
      delete fields[PERSON_CONTACT_FIELD];
    }
    const rtName = fields.RecordTypeId;
    if (typeof rtName !== 'string' || rtName === '') {
      // Empty, the record was on Master in the source, as the org reads one;
      // not there at all, the source's object had no record type to read.
      if ('RecordTypeId' in fields) withoutRecordType.set(record.referenceId, 'masterInSource');
      delete fields.RecordTypeId;
      return { referenceId: record.referenceId, fields };
    }
    // By the name the record kept of its record type, where it kept one: the
    // label alone two of the object can share. A dataset extracted before
    // the name was kept has the label alone.
    const types = dataset.recordTypes[objectApiName] ?? [];
    const named =
      record.recordTypeDeveloperName === undefined
        ? undefined
        : findRecordTypeByName(record.recordTypeDeveloperName, types, partsOfRef);
    const refs =
      named && 'found' in named ? [named.found] : types.filter((rt) => rt.name === rtName);
    const ref = refs[0];
    if (!ref) {
      delete fields.RecordTypeId;
      withoutRecordType.set(record.referenceId, 'dropped');
      issues.push({
        objectApiName,
        referenceId: record.referenceId,
        recordTypeName: rtName,
        detail: 'RecordType name absent from the dataset recordTypes map — RecordTypeId dropped',
      });
      return { referenceId: record.referenceId, fields };
    }
    // A record that kept no name of its record type has its label: two of the
    // object under one label — a package's and the org's own — leave nothing
    // to tell which. A dataset extracted now keeps the name.
    if (refs.length > 1) throw labelSharedBy(objectApiName, rtName, refs);
    // `ns__Retail` for a package's record type, by its namespace when the
    // dataset kept it; a dataset extracted before it was read names each by
    // its DeveloperName alone, resolved as before when the target holds one.
    const developerName = qualifiedRecordTypeName(ref.namespacePrefix, ref.developerName);
    const targetId = await this.deps.recordTypeResolver.resolveByDeveloperName(
      options.orgId,
      objectApiName,
      ref.developerName,
      ...(ref.namespacePrefix !== undefined ? [ref.namespacePrefix] : []),
    );
    if (targetId !== null && typeof targetId === 'object' && 'ambiguous' in targetId) {
      throw new LoadConfigError(
        `The dataset names ${objectApiName} record type ${ref.developerName} without its ` +
          `namespace — it was extracted before SandForge read one — and ` +
          `${ambiguousRecordTypeReason(objectApiName, ref.developerName, 'the target org', targetId.carriers)}. ` +
          `Extract the dataset again: a dataset extracted now names each record type with ` +
          `its namespace. Nothing was written.`,
        undefined,
        {
          reason: 'namespace',
          objectApiName,
          name: ref.developerName,
          recordTypes: targetId.carriers.map((parts) =>
            qualifiedRecordTypeName(parts.namespacePrefix, parts.developerName),
          ),
        },
      );
    }
    if (targetId !== null && typeof targetId === 'object') {
      // Kept, every record naming it is refused; dropped, the record goes in
      // with the type the target gives the running user — and says which here.
      const given = await this.deps.recordTypeResolver
        .givenRecordType?.(options.orgId, objectApiName)
        .catch(() => undefined);
      delete fields.RecordTypeId;
      withoutRecordType.set(record.referenceId, 'dropped');
      issues.push({
        objectApiName,
        referenceId: record.referenceId,
        recordTypeName: rtName,
        detail:
          `RecordType ${developerName} is in the target org but not available to the running ` +
          `user — RecordTypeId dropped, ${givenRecordTypeWords(given)}. Assign it to ` +
          "the user's profile or a permission set to keep it.",
      });
      return { referenceId: record.referenceId, fields };
    }
    if (!targetId) {
      delete fields.RecordTypeId;
      withoutRecordType.set(record.referenceId, 'dropped');
      issues.push({
        objectApiName,
        referenceId: record.referenceId,
        recordTypeName: rtName,
        detail: `RecordType ${developerName} not found in target org — RecordTypeId dropped`,
      });
      return { referenceId: record.referenceId, fields };
    }
    fields.RecordTypeId = targetId;
    resolvedRecordTypes.set(record.referenceId, targetId);
    return { referenceId: record.referenceId, fields };
  }

  /**
   * Settle every required field the dataset leaves empty, writing nothing.
   *
   * Each one needs a declared placeholder (a lookup) or a declared default (a
   * scalar), and a placeholder needs an object to create and, when one is
   * named, a record type the target has. All of it is checked here, reading
   * only, before a reload purges anything, and every gap goes into one error
   * — so a person fixes the configuration once, and a refused load has
   * written nothing.
   *
   * @throws {LoadConfigError} Listing every gap found.
   */
  private async planRequiredFields(
    options: FrozenLoadOptions,
    objectResults: SchemaAlignObjectResult[],
  ): Promise<RequiredFieldPlan[]> {
    const plans: RequiredFieldPlan[] = [];
    const gaps: string[] = [];
    for (const objectResult of objectResults) {
      for (const missing of objectResult.missingRequired) {
        const key = `${missing.objectApiName}.${missing.field}`;
        if (!missing.isLookup) {
          if (this.config.requiredFieldDefaults?.[key] === undefined) {
            const of = missing.accountKind ? ` of a ${missing.accountKind} account` : '';
            gaps.push(
              `requiredFieldDefaults["${key}"]: ${defaultValueWords(missing)} for this required field${of}`,
            );
          } else {
            plans.push({ kind: 'default', missing });
          }
          continue;
        }
        const spec = this.config.requiredLookupPlaceholders?.[key];
        if (!spec) {
          gaps.push(
            `requiredLookupPlaceholders["${key}"]: a placeholder (name + recordTypeDeveloperName) ` +
              `for this required lookup to ${missing.referenceTo.join(' or ') || 'its parent'}`,
          );
          continue;
        }
        const targetObject = spec.targetObjectApiName ?? missing.referenceTo[0];
        if (!targetObject) {
          gaps.push(
            `requiredLookupPlaceholders["${key}"].targetObjectApiName: the target describe ` +
              'names no object this lookup points at',
          );
          continue;
        }
        let recordTypeId: string | undefined;
        if (spec.recordTypeDeveloperName) {
          const resolved = await this.deps.recordTypeResolver.resolveByDeveloperName(
            options.orgId,
            targetObject,
            spec.recordTypeDeveloperName,
          );
          // `ns__Retail` names a package's; a bare name two record types of
          // the object carry, a package's and the org's own, names neither.
          if (resolved !== null && typeof resolved === 'object' && 'ambiguous' in resolved) {
            const packaged = resolved.carriers.find((parts) => parts.namespacePrefix);
            gaps.push(
              `requiredLookupPlaceholders["${key}"]: ` +
                ambiguousRecordTypeReason(
                  targetObject,
                  spec.recordTypeDeveloperName,
                  'the target org',
                  resolved.carriers,
                ) +
                (packaged
                  ? ` — a package's is named with its namespace: ` +
                    qualifiedRecordTypeName(packaged.namespacePrefix, packaged.developerName)
                  : ''),
            );
            continue;
          }
          if (resolved !== null && typeof resolved === 'object') {
            gaps.push(
              `requiredLookupPlaceholders["${key}"]: record type ${spec.recordTypeDeveloperName} ` +
                `on ${targetObject} is not available to the running user`,
            );
            continue;
          }
          recordTypeId = resolved ?? undefined;
          if (!recordTypeId) {
            gaps.push(
              `requiredLookupPlaceholders["${key}"]: record type ${spec.recordTypeDeveloperName} ` +
                `is not on ${targetObject} in the target org — deploy it before loading`,
            );
            continue;
          }
        }
        plans.push({
          kind: 'placeholder',
          missing,
          key,
          name: spec.name,
          targetObject,
          recordTypeId,
        });
      }
    }
    if (gaps.length > 0) {
      throw new LoadConfigError(
        `The dataset leaves ${gaps.length} required field(s) empty that the configuration does ` +
          'not cover. Nothing was written. Declare them all, then load again — ' +
          `records are never silently excluded:\n- ${gaps.join('\n- ')}`,
        gaps,
      );
    }
    return plans;
  }

  /**
   * Create ONE technical placeholder for a required lookup missing from the
   * dataset, and point at it each of `records` — the ones the load writes of
   * the object — that leaves the lookup empty.
   */
  private async createPlaceholder(
    options: FrozenLoadOptions,
    plan: PlaceholderPlan,
    records: ReadonlyArray<{ fields: Record<string, unknown> }>,
    mapping: Map<string, string>,
    placeholders: PlaceholderCreation[],
    created: CreatedKeys,
  ): Promise<void> {
    const { missing, key, targetObject } = plan;
    const record: Record<string, unknown> = { Name: plan.name };
    if (plan.recordTypeId) record.RecordTypeId = plan.recordTypeId;
    await this.checkGuard(options, 'insert', targetObject, 1);
    const placeholderKey = placeholderKeyOf(plan);
    const [outcome] = await this.deps.writer.insert(
      options.orgId,
      targetObject,
      [record],
      ...journalCallsOf(this.journal, targetObject, [{ referenceId: placeholderKey }]),
    );
    // No answer: the load's cancel came before the write went out, and the
    // writer sent nothing. The load stops at its next checkpoint, before
    // anything is pointed at a placeholder that is not there. Read as a
    // refusal, it would end the load as a failure over a record never sent.
    if (outcome === undefined && options.signal?.aborted) return;
    // Sent again for a lock, it has no object's result to be said on: said
    // with the load's other writes past its inserts, or it was counted nowhere.
    if (outcome !== undefined) this.lockResent?.placeholderInserted(targetObject, outcome);
    if (!outcome?.success || !outcome.id) {
      // Still held by a lock after its last send, nothing in the target's
      // configuration is wrong: another transaction held the record a while.
      const way =
        outcome !== undefined && refusedForALock(outcome.errors, outcome.errorDetails)
          ? 'Load again once what holds the record lets go of it.'
          : 'Fix the target org configuration and retry.';
      throw new LoadConfigError(
        `Placeholder insert failed for required lookup ${key} on ${targetObject}: ` +
          `${outcome?.errors.join('; ') || 'no id returned'}. ${way}`,
      );
    }
    mapping.set(placeholderKey, outcome.id);
    created.add(targetObject, placeholderKey);
    let affected = 0;
    for (const aligned of records) {
      const current = aligned.fields[missing.field];
      if (current === undefined || current === null || current === '') {
        aligned.fields[missing.field] = outcome.id;
        affected++;
      }
    }
    placeholders.push({
      objectApiName: missing.objectApiName,
      field: missing.field,
      placeholderObjectApiName: targetObject,
      placeholderName: plan.name,
      placeholderId: outcome.id,
      affectedRecords: affected,
    });
  }

  /**
   * Apply a declared scalar default for a required field missing from the
   * dataset to each of `records` — the ones the load writes of the object —
   * that leaves it empty: the value declared, or each record's own built from
   * it (`defaultGiven`).
   *
   * One value for every record of a field the target keeps unique is refused
   * from the second record on: run on a client sandbox, a default given for
   * the name of service territories put the same name on each, and the
   * target refused the second — "That name is already taken" — though its
   * describe says that name is not unique; business hours, the same.
   */
  private applyScalarDefault(
    missing: MissingRequiredField,
    records: ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>,
    applied: FrozenLoadReport['requiredDefaults'],
    ranks: ReadonlyMap<string, number>,
  ): void {
    // Settled by planRequiredFields: a default is declared for every field here.
    const { value, perRecord, of } = defaultGiven(
      missing,
      this.config.requiredFieldDefaults,
      ranks,
    );
    let affected = 0;
    for (const aligned of records) {
      if (!leftEmpty(aligned.fields[missing.field])) continue;
      aligned.fields[missing.field] = of(aligned.referenceId);
      affected++;
    }
    applied.push({
      objectApiName: missing.objectApiName,
      field: missing.field,
      value,
      affectedRecords: affected,
      ...(perRecord ? { perRecord } : {}),
    });
  }

  /**
   * Insert pass 1 for one object; queue unresolved FKs for pass 2.
   *
   * A record the target refused on fields it named — a validation rule, or a
   * restricted picklist refusing its value — goes again once, in a call of its
   * own past Production Guard: without those fields, or with the value the
   * declared picklist rule gives (`recordsSentAgain.ts`). An address or a
   * number written unreachable goes in the other forms that reach no one, a
   * call each, before or after that, the rule read by its words when it names
   * no field.
   * Refused, it failed, and every
   * record hanging from it failed or lost its lookup with it, though nothing
   * read before the write could have told: a record type never given values of
   * a restricted picklist takes none of them, while the UI API the alignment
   * reads answers the field's whole value set for it. Taken the second time,
   * it is inserted and mapped as any other, and counted with the fields it
   * went without (`writtenWithoutFields`); refused again, it fails with both
   * refusals. The rows of one object go out in one write: every row a value
   * is refused for is refused in it, and goes again in the write that
   * follows, so no refused value is remembered from one call to the next, as
   * Forge remembers one between its batches.
   *
   * @param writtenWithout - Where the records taken without a field are noted, for the contract.
   * @param keepOnFailure - Handed the object as counted so far when a write after the first
   *   throws, or Production Guard refuses it, before the failure goes
   *   on: the records the first write put in are in the target, and the line
   *   the failure ends the object on counts them as its line counts any other.
   */
  private async insertObject(
    options: FrozenLoadOptions,
    objectApiName: string,
    fromFiles: number,
    aligned: Array<{ referenceId: string; fields: Record<string, unknown> }>,
    refIndex: ReadonlyMap<string, string>,
    mapping: Map<string, string>,
    reused: Set<string>,
    pendingFk: PendingFk[],
    duplicatePatterns: readonly string[],
    created: CreatedKeys,
    writtenWithout: WrittenWithout,
    refusedRecords: ReadonlyMap<string, string>,
    keepOnFailure?: (soFar: PerObjectLoadResult) => void,
  ): Promise<PerObjectLoadResult> {
    const result: PerObjectLoadResult = {
      objectApiName,
      fromFiles,
      inserted: 0,
      reused: 0,
      skippedDuplicates: [] as SkippedDuplicate[],
      failed: [] as FailedRecord[],
    };
    const unlinked = aligned.filter((r) => !reused.has(r.referenceId));
    result.reused = aligned.length - unlinked.length;
    // A record whose parent this load could not write is held back, and so,
    // in its turn, is what names it: written without the parent, it stands in
    // the target as what it is not. Run for real, the account a validation
    // rule refused left 130 contacts written as private contacts, and the
    // target then refused every relation of theirs: "You can't associate a
    // private contact with an account". A lookup the dataset leaves empty is
    // no parent, and stays empty.
    const toInsert: typeof unlinked = [];
    for (const record of unlinked) {
      const held = parentRefused(objectApiName, record.fields, refIndex, refusedRecords);
      if (held)
        result.failed.push({ objectApiName, referenceId: record.referenceId, errors: [held] });
      else toInsert.push(record);
    }
    if (toInsert.length === 0) {
      return result;
    }
    /** Its order lines sent without their list price, by key: see `orderLineListPrices.ts`. */
    const unlisted = new Set<string>();
    const payloads = toInsert.map((record) => {
      const payload: Record<string, unknown> = {};
      const pending: PendingFk[] = [];
      for (const [field, value] of Object.entries(record.fields)) {
        // No value is left out, and the platform decides: its default, the
        // running user as owner. The `clear` generator marks what it removed
        // with '', and sent as '' or null a field is given a value — a wrong
        // one. Run for real: an owner "cannot be blank", a date "cannot
        // deserialize ''", a feed item's revision "cannot be less than 1".
        if (value === '' || value === null || value === undefined) continue;
        if (typeof value === 'string' && refIndex.has(value)) {
          const realId = mapping.get(value);
          // An opportunity's synced quote waits for pass 2 even when the
          // target holds the quote already — a reload found it by its keys:
          // set with the insert, before the products, it syncs the quote
          // past the rule that leaves it unsynced when the load writes fewer
          // of its lines than of the products, and the platform copies each
          // product written after it onto the quote as a line, beside the
          // dataset's own. See `syncedQuotes.ts`.
          if (realId && !(objectApiName === OPPORTUNITY_OBJECT && field === SYNCED_QUOTE_FIELD)) {
            payload[field] = realId;
          } else {
            // Cycle (target inserted later) or a parent skipped/failed:
            // left empty now, pass 2 resolves or lists it — never opaque.
            pending.push({
              objectApiName,
              referenceId: record.referenceId,
              field,
              targetReferenceId: value,
            });
          }
        } else {
          payload[field] = value;
        }
      }
      // A lookup the platform fills in itself goes neither now nor in pass 2:
      // an email's task, which it refuses from a copy and writes with the
      // email. See `lookupsThePlatformFills`.
      const filled = lookupsThePlatformFills(objectApiName, payload);
      for (const field of filled) delete payload[field];
      pendingFk.push(...pending.filter((p) => !filled.includes(p.field)));
      // Two fields the describe calls createable that the platform takes one
      // of: rules that keep a line's unit and total price had every line
      // refused, "only one of unit price or total price may be specified".
      for (const field of exclusiveFieldsToDrop(objectApiName, payload)) delete payload[field];
      if (created.prices.leaveListPrice(objectApiName, payload)) unlisted.add(record.referenceId);
      return payload;
    });
    /** Its prices at the amount of the target's standard one, by key: see `loadPricesHeld.ts`. */
    const atStandard = await takeStandardAmounts(
      objectApiName,
      toInsert,
      payloads,
      created.prices,
      this.pricedTarget(options.orgId),
    );
    /** Keep a record the target took: mapped, created by the load, counted. */
    const inserted = (referenceId: string, id: string, payload: Record<string, unknown>): void => {
      mapping.set(referenceId, id);
      created.add(
        objectApiName,
        referenceId,
        AUDIT_DATE_FIELDS.some((f) => f in payload),
      );
      created.prices.noteWritten(objectApiName, id, payload);
      if (unlisted.has(referenceId)) {
        result.listPricesLeftOut = (result.listPricesLeftOut ?? 0) + 1;
      }
      if (atStandard.has(referenceId)) result.pricesAtStandard = (result.pricesAtStandard ?? 0) + 1;
      result.inserted++;
    };
    /** Records a Bulk API job created that no row was matched to: the load's, its removal's to take. */
    const ofNoRow = (records: ReadonlyArray<readonly [string, string]>): void => {
      const auditDates = payloads.some((payload) => AUDIT_DATE_FIELDS.some((f) => f in payload));
      for (const [key, id] of records) {
        mapping.set(key, id);
        created.add(objectApiName, key, auditDates);
      }
    };
    await this.checkGuard(options, 'insert', objectApiName, payloads.length);
    const outcomes = await this.deps.writer.insert(
      options.orgId,
      objectApiName,
      payloads,
      ...journalCallsOf(this.journal, objectApiName, toInsert, ofNoRow),
    );
    /** The records the last write refused, none of them a duplicate. */
    let refused: RecordRefused[] = [];
    /** The last answer of each record the writer sent again for a lock, by its key. */
    const lockSent = new Map<string, OperationOutcome>();
    outcomes.forEach((outcome, i) => {
      const referenceId = toInsert[i].referenceId;
      if (outcome.lockResends !== undefined) lockSent.set(referenceId, outcome);
      if (outcome.success && outcome.id) {
        inserted(referenceId, outcome.id, payloads[i]);
        return;
      }
      if (isDuplicateRejection(outcome.errors, duplicatePatterns)) {
        result.skippedDuplicates.push({ objectApiName, referenceId, errors: outcome.errors });
        return;
      }
      refused.push({ referenceId, payload: payloads[i], outcome });
    });
    // The rows the writer had no answer for were never sent: the load's
    // cancel came while the object was written, and the writer stopped before
    // their call, with what the calls before it wrote. Read against the
    // answers alone, they were counted nowhere, and the object's line ended
    // as if written whole.
    const unanswered = toInsert.length - outcomes.length;
    if (unanswered > 0 && options.signal?.aborted) result.notInserted = unanswered;
    /** Say what became of the records sent again for a lock, as their last answers stand. */
    const sayLockSends = (): void => {
      const sent = sentAgainForALockOf(lockSent);
      if (sent) result.sentAgainForALock = sent;
    };
    sayLockSends();
    const linkHeld = (): Promise<void> =>
      linkDuplicatesHeld({
        result,
        sent: new Map(toInsert.map(({ referenceId }, i) => [referenceId, payloads[i]])),
        query: (soql) => this.deps.orgAccess.query(options.orgId, soql),
        mapping,
        reused,
        created: created.keysOf(objectApiName),
      });
    await linkHeld();
    if (refused.length === 0) return result;

    /** Leave as the failures the target made them records kept from their next write, and why. */
    const notSentAgain = (rows: readonly RecordSentAgain[], why: string): void => {
      for (const row of rows) {
        result.failed.push({
          objectApiName,
          referenceId: row.referenceId,
          errors: [...row.errors, `Not written again ${howSentAgain(row.fields)}: ${why}`],
        });
      }
    };
    // A write a round; past the last, what is still refused is only explained.
    for (let round = 0; refused.length > 0; round++) {
      const { again, failed } = await recordsSentAgain(refused, {
        objectApiName,
        rules: this.refusingRules,
        fields: async () =>
          (await this.deps.orgAccess.describe(options.orgId, objectApiName)).fields,
        picklistRuleFor: (field) => this.picklistRuleFor(objectApiName, field),
        spent: round >= TIMES_SENT_AGAIN,
      });
      result.failed.push(...failed.map((record) => ({ objectApiName, ...record })));
      refused = [];
      if (again.length === 0) break;
      // A cancel that came during the write before keeps them from the next,
      // which the guard is not asked about.
      if (options.signal?.aborted) {
        notSentAgain(again, 'the load was cancelled first');
        break;
      }
      let answers: OperationOutcome[];
      try {
        await this.checkGuard(options, 'insert', objectApiName, again.length);
        answers = await this.deps.writer.insert(
          options.orgId,
          objectApiName,
          again.map((row) => row.payload),
          ...journalCallsOf(this.journal, objectApiName, again, ofNoRow),
        );
      } catch (err: unknown) {
        notSentAgain(again, extractErrorMessage(err));
        keepOnFailure?.(result);
        throw err;
      }
      again.forEach((row, k) => {
        const { referenceId, payload } = row;
        const answer = answers[k];
        if (!answer) {
          // The writer stopped at the cancel before the call that held it.
          notSentAgain(
            [row],
            options.signal?.aborted ? 'the load was cancelled first' : 'no answer came for it',
          );
          return;
        }
        // Its last answer, when the lock held it in any of its writes.
        if (answer.lockResends !== undefined || lockSent.has(referenceId)) {
          lockSent.set(referenceId, answer);
        }
        if (answer.success && answer.id) {
          inserted(referenceId, answer.id, payload);
          result.writtenWithoutFields = addWrittenWithoutFields(result.writtenWithoutFields, {
            rows: 1,
            ...(row.fields.every(({ otherForm }) => otherForm) ? { otherFormOnly: 1 } : {}),
            fields: row.fields.map((field) => ({ ...field, rows: 1 })),
          });
          for (const { field, replacedWith, otherForm } of row.fields) {
            if (replacedWith !== undefined || otherForm) continue;
            const fields = writtenWithout.get(objectApiName) ?? new Map<string, string[]>();
            fields.set(field, [...(fields.get(field) ?? []), referenceId]);
            writtenWithout.set(objectApiName, fields);
          }
          return;
        }
        if (isDuplicateRejection(answer.errors, duplicatePatterns)) {
          // It says what it was first refused with too.
          const errors = errorsOfTheRefused({ outcome: answer, sent: row });
          result.skippedDuplicates.push({ objectApiName, referenceId, errors });
        } else {
          refused.push({ referenceId, payload, outcome: answer, sent: row });
        }
      });
    }
    sayLockSends();
    await linkHeld();
    return result;
  }

  /**
   * Link each contact role of the dataset the platform wrote itself as it
   * took an opportunity this load wrote with its contact, to the role it
   * wrote (`rolesThePlatformWrites`), as a clone links it.
   *
   * An opportunity inserted with its `ContactId` is given by the platform a
   * contact role of that contact, primary, with no role. The dataset carries
   * the source's role of that contact: inserted beside the platform's, the
   * opportunity held the contact's role twice where the source held it once.
   * So the platform's is looked up by its opportunity and its contact, mapped
   * and counted as reused, kept in `withTheirRecord` with its opportunity,
   * which the platform deletes it with, and given by an update the fields of
   * the source's role it lacks — its role, which the platform leaves empty —
   * where the target lets them be updated. A field an update cannot set, or
   * one the target refuses, stays as the platform wrote it, and the object's
   * line says so; the role stays linked either way. A lookup of the role at
   * a record not written yet is owed to pass 2, as on a role inserted. A role
   * the platform did not write — its opportunity went in without the
   * contact, or was not this load's — is inserted as any other; so is one
   * whose opportunity holds several roles of its contact made with it, which
   * nothing tells apart, and the line says so. A role made after the
   * opportunity is never the platform's (`platformRolesOf`).
   *
   * @returns What the object's line says of them; undefined when it says nothing.
   */
  private async matchContactRolesWrittenWithOpportunities(
    options: FrozenLoadOptions,
    turn: {
      working: FrozenDataset;
      aligned: Array<{ referenceId: string; fields: Record<string, unknown> }>;
      refIndex: ReadonlyMap<string, string>;
      mapping: Map<string, string>;
      reused: Set<string>;
      withTheirRecord: Map<string, string>;
      pendingFk: PendingFk[];
      /** The role's fields no update can set, as the target describes it. */
      fixedAtInsert: ReadonlySet<string>;
    },
  ): Promise<string | undefined> {
    const { aligned, refIndex, mapping, reused } = turn;
    const idOf = (value: unknown): string | undefined =>
      typeof value === 'string' ? mapping.get(value) : undefined;
    /** The contact each opportunity this load wrote went in with, both in the target's ids. */
    const contactOf = new Map<string, string>();
    for (const opportunity of turn.working.objects.find((o) => o.objectApiName === OPPORTUNITY)
      ?.records ?? []) {
      const id = mapping.get(opportunity.referenceId);
      const contact = idOf(opportunity.fields[CONTACT_FIELD]);
      if (id && contact && !reused.has(opportunity.referenceId)) contactOf.set(id, contact);
    }
    if (contactOf.size === 0) return undefined;
    // Compared in the target's ids, which the platform's role names: ids
    // match on their first fifteen characters, which two referenceIds of one
    // object can share (`Opportunity-000001`, `Opportunity-000002`).
    const rows = aligned.map((r) => ({
      OpportunityId: idOf(r.fields.OpportunityId),
      [CONTACT_FIELD]: idOf(r.fields[CONTACT_FIELD]),
      IsPrimary: r.fields.IsPrimary,
    }));
    const chosen = rolesThePlatformWrites(rows, (opportunity) => contactOf.get(opportunity)).filter(
      (index) => !reused.has(aligned[index].referenceId),
    );
    if (chosen.length === 0) return undefined;

    /** The fields of a row the platform's role is given, the lookups in the target's ids; the rest owed. */
    const givenOf = (
      row: (typeof aligned)[number],
    ): { fields: Record<string, unknown>; owed: PendingFk[] } => {
      const fields: Record<string, unknown> = {};
      const owed: PendingFk[] = [];
      for (const [field, value] of Object.entries(row.fields)) {
        if (field === 'OpportunityId' || field === CONTACT_FIELD) continue;
        if (turn.fixedAtInsert.has(field)) continue;
        if (value === '' || value === null || value === undefined) continue;
        if (typeof value === 'string' && refIndex.has(value)) {
          const id = mapping.get(value);
          if (id) fields[field] = id;
          else {
            owed.push({
              objectApiName: OPPORTUNITY_CONTACT_ROLE,
              referenceId: row.referenceId,
              field,
              targetReferenceId: value,
            });
          }
        } else fields[field] = value;
      }
      return { fields, owed };
    };
    const paired = new Map(
      chosen.map((index) => [
        index,
        {
          opportunity: String(rows[index].OpportunityId),
          contact: String(rows[index][CONTACT_FIELD]),
        },
      ]),
    );
    const asked = [
      ...new Set(chosen.flatMap((index) => Object.keys(givenOf(aligned[index]).fields))),
    ];
    const held = await contactRolesOf(
      (soql) => this.deps.orgAccess.query(options.orgId, soql),
      [...new Set([...paired.values()].map(({ opportunity }) => opportunity))],
      asked,
    );
    const { found: records, alike } = platformRolesOf(paired, held);
    // Several made with the opportunity: none is linked, the role goes in as read, said.
    const madeAlike = alike.length > 0 ? rolesMadeAlikeWords(alike.length) : undefined;
    if (records.size === 0) return madeAlike;
    const and = (note: string): string => (madeAlike ? `${note}; ${madeAlike}` : note);

    const updates: Array<Record<string, unknown> & { Id: string }> = [];
    for (const [index, record] of records) {
      const row = aligned[index];
      const id = String(record.Id);
      mapping.set(row.referenceId, id);
      reused.add(row.referenceId);
      turn.withTheirRecord.set(row.referenceId, String(row.fields.OpportunityId));
      const { fields, owed } = givenOf(row);
      turn.pendingFk.push(...owed);
      const lacking = Object.entries(fields).filter(
        ([field, value]) => String(record[field] ?? '') !== String(value),
      );
      if (lacking.length > 0) updates.push({ Id: id, ...Object.fromEntries(lacking) });
    }
    const written = `${records.size} written by the platform with ${writtenWithWords(OPPORTUNITY_CONTACT_ROLE)}`;
    if (updates.length === 0) return and(written);
    const without = (count: number, why: string): string =>
      `${written}, ${count} of them left as it wrote ${count === 1 ? 'it' : 'them'}, without the ` +
      `fields of the source's role: ${why}`;
    if (options.signal?.aborted) {
      return and(without(updates.length, 'the load was cancelled before the update'));
    }
    await this.checkGuard(options, 'update', OPPORTUNITY_CONTACT_ROLE, updates.length);
    const outcomes = await this.updateOwn(
      options.orgId,
      OPPORTUNITY_CONTACT_ROLE,
      updates,
      asThePlatformLeft,
    );
    const refused = updates.flatMap((_update, at) => {
      const outcome = outcomes[at];
      if (outcome?.success) return [];
      return [outcome ? outcome.errors.join('; ') || 'refused' : 'no answer came for it'];
    });
    if (refused.length === 0) return and(written);
    return and(without(refused.length, refused[0]));
  }

  /**
   * Link each task or event relation the target already holds — the ones the
   * platform wrote for its activity's who as it took the activity — to the
   * one it holds. See `existingActivityRelations`; a relation to the
   * activity's what never comes this far (`PLATFORM_WRITTEN_ROWS`). So does
   * an email's relation it ties already, and the others go as it takes them
   * (`takeAsSettled`).
   *
   * The relation the platform wrote for an event's who is no invitee, and
   * holds no answer: one the event also invited gets the flag back, and its
   * answer — status, response, when it responded — where the target lets
   * them be updated, until the load's cancel. What the object's line says of
   * what did not go back is returned. See `giveLinkedRelationsTheirFlags`.
   *
   * @param fixedAtInsert - The object's fields no update can set, as the target describes it.
   */
  private async matchActivityRelations(
    options: FrozenLoadOptions,
    objectApiName: string,
    aligned: Array<{ referenceId: string; fields: Record<string, unknown> }>,
    mapping: Map<string, string>,
    reused: Set<string>,
    fixedAtInsert: ReadonlySet<string>,
    leftToThePlatform: RowsLeftToThePlatform,
  ): Promise<string | undefined> {
    const { orgId } = options;
    const activity = ACTIVITY_OF_RELATION[objectApiName];
    const idOf = (value: unknown): string | undefined =>
      typeof value === 'string' ? mapping.get(value) : undefined;
    const sent = aligned.map(({ fields }): Record<string, unknown> => ({
      ...fields,
      [activity]: idOf(fields[activity]),
      RelationId: idOf(fields.RelationId),
    }));
    const { held, untied } = await existingActivityRelations(
      (soql) => this.deps.orgAccess.query(orgId, soql),
      objectApiName,
      sent,
    );
    const linked = [...held].map(([index, id]) => [aligned[index].fields, id] as const);
    for (const [index, id] of held) {
      mapping.set(aligned[index].referenceId, id);
      reused.add(aligned[index].referenceId);
    }
    takeAsSettled(objectApiName, aligned, sent, untied, leftToThePlatform);
    return giveLinkedRelationsTheirFlags(
      objectApiName,
      linked,
      (field) => !fixedAtInsert.has(field),
      async (records) => {
        await this.checkGuard(options, 'update', objectApiName, records.length);
        return this.updateOwn(orgId, objectApiName, records, asThePlatformLeft);
      },
      () => options.signal?.aborted === true,
    );
  }

  /**
   * Put records whose status is past Draft in at a Draft status, and keep
   * the real one for {@link applyDeferredStatuses}.
   *
   * The categories are the target's own — `OrderStatus` and `ContractStatus`
   * list every value with its category — so nothing about a customised
   * picklist is guessed. A target that cannot say leaves the records as they
   * are, and the insert reports what it refuses.
   */
  private async startAsDrafts(
    orgId: string,
    objectApiName: string,
    lifecycle: string,
    aligned: Array<{ referenceId: string; fields: Record<string, unknown> }>,
    deferred: DeferredStatus[],
  ): Promise<Array<{ referenceId: string; fields: Record<string, unknown> }>> {
    const categories = await this.statusCategories(orgId, lifecycle);
    if (!categories?.draft) return aligned;
    return aligned.map((record) => {
      const draft = draftStartOf(record.fields.Status, categories);
      if (!draft) return record;
      deferred.push({
        objectApiName,
        referenceId: record.referenceId,
        draft,
        status: String(record.fields.Status),
      });
      return { referenceId: record.referenceId, fields: { ...record.fields, Status: draft } };
    });
  }

  /**
   * Relations the purge leaves to the platform: a direct one cannot be
   * deleted — "delete the contact instead" — and goes with its contact,
   * which the purge deletes a step later.
   */
  private async withoutDirectRelations(orgId: string, ids: readonly string[]): Promise<string[]> {
    const direct = new Set<string>();
    for (let i = 0; i < ids.length; i += ID_IN_CHUNK) {
      const inList = ids
        .slice(i, i + ID_IN_CHUNK)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', ');
      const rows = await this.deps.orgAccess.query(
        orgId,
        `SELECT Id FROM ${ACCOUNT_CONTACT_RELATION} WHERE Id IN (${inList}) AND IsDirect = true`,
      );
      for (const row of rows) direct.add(String(row.Id));
    }
    return ids.filter((id) => !direct.has(id));
  }

  /** Price entry ids split into custom prices, then standard ones. */
  private async customPricesFirst(orgId: string, ids: readonly string[]): Promise<string[][]> {
    const standard = await standardPriceIds((soql) => this.deps.orgAccess.query(orgId, soql), ids);
    return [ids.filter((id) => !standard.has(id)), ids.filter((id) => standard.has(id))];
  }

  /**
   * Read back when the target dated the records this load created: the
   * earliest `CreatedDate` among them and the latest `LastModifiedDate` it
   * left on them, by the org's own clock — as a Forge run reads its own
   * (`ForgeExecutor.readWrittenBetween`). Read as the load ends, after the
   * passes that patch its records: their last stamp is the load's.
   *
   * Removing the load goes by these, not by this machine's clock: a record the
   * org stamped after the load ended is one changed since, and dated by a
   * clock a second behind the org's, the records the load wrote last read
   * that way. A record whose insert carried a creation or modification date —
   * the rules kept the source's, and the target lets the running user set
   * audit fields — keeps the source's, years before the load: its object is
   * dated by the system stamp, which no one sets. What an earlier load
   * created and this one reuses is not read: it was written before this load
   * began.
   *
   * Best effort: an object whose dates cannot be read leaves the load
   * undated, and its removal then dates it from the records and from this
   * machine's clock. Dated by the objects it could read, the load would end
   * before the writes it could not, and a removal would read those as
   * changes made since.
   */
  private async readWrittenBetween(
    orgId: string,
    created: CreatedKeys,
    mapping: ReadonlyMap<string, string>,
  ): Promise<ForgeWrittenBetween | undefined> {
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    for (const { objectApiName, referenceIds } of created.list()) {
      const ids = [
        ...new Set(
          referenceIds.flatMap((key) => {
            const id = mapping.get(key);
            return id ? [id] : [];
          }),
        ),
      ];
      const stampOnly = created.sentAuditDates(objectApiName);
      for (let i = 0; i < ids.length; i += ID_IN_CHUNK) {
        const rows = await this.writtenDatesOf(orgId, objectApiName, ids.slice(i, i + ID_IN_CHUNK));
        if (!rows) return undefined;
        for (const row of rows) {
          // A record whose own date is not the org's, or that keeps none, is
          // dated by its system stamp.
          const stamp = epochOf(row.SystemModstamp);
          const dated = (field: string): number => {
            const date = stampOnly ? Number.NaN : epochOf(row[field]);
            return Number.isFinite(date) ? date : stamp;
          };
          const createdAt = dated('CreatedDate');
          const modifiedAt = dated('LastModifiedDate');
          if (Number.isFinite(createdAt)) first = Math.min(first, createdAt);
          if (Number.isFinite(modifiedAt)) last = Math.max(last, modifiedAt);
        }
      }
    }
    if (!Number.isFinite(first) || !Number.isFinite(last)) return undefined;
    return {
      first: new Date(first).toISOString(),
      last: new Date(Math.max(first, last)).toISOString(),
    };
  }

  /**
   * The dates of some records the load created, read by the first set of
   * {@link WRITTEN_DATE_COLUMNS} their object keeps; undefined when none
   * could be read.
   */
  private async writtenDatesOf(
    orgId: string,
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>> | undefined> {
    const inList = ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
    for (const columns of WRITTEN_DATE_COLUMNS) {
      try {
        return await this.deps.orgAccess.query(
          orgId,
          `SELECT Id, ${columns.join(', ')} FROM ${assertSoqlIdentifier(objectApiName)} ` +
            `WHERE Id IN (${inList})`,
        );
      } catch {
        // The next set of columns, or none.
      }
    }
    return undefined;
  }

  /**
   * The target's statuses for a lifecycle object, each with its category,
   * and one status of the Draft category — or nothing, when the target
   * cannot say (the object is not enabled there).
   */
  private async statusCategories(
    orgId: string,
    lifecycle: string,
  ): Promise<StatusCategories | undefined> {
    return statusCategories((soql) => this.deps.orgAccess.query(orgId, soql), lifecycle);
  }

  /**
   * Apply the statuses {@link startAsDrafts} set aside, record by record, into
   * `pass`, and count the ones no answer came for (`unanswered`), as
   * {@link patchCycleFks} counts its links.
   */
  private async applyDeferredStatuses(
    options: FrozenLoadOptions,
    deferred: readonly DeferredStatus[],
    mapping: ReadonlyMap<string, string>,
    pass: PassSoFar<FrozenLoadReport['statuses']>,
  ): Promise<void> {
    const { refused } = pass.report;
    const byObject = new Map<string, Array<DeferredStatus & { id: string }>>();
    for (const entry of deferred) {
      const id = mapping.get(entry.referenceId);
      // Not inserted: its failure is already in perObject.
      if (!id) continue;
      byObject.set(entry.objectApiName, [
        ...(byObject.get(entry.objectApiName) ?? []),
        { ...entry, id },
      ]);
    }
    pass.unanswered = [...byObject.values()].reduce((sum, entries) => sum + entries.length, 0);
    for (const [objectApiName, entries] of byObject) {
      if (options.signal?.aborted) continue;
      const records = entries.map((e) => ({ Id: e.id, Status: e.status }));
      await this.checkGuard(options, 'update', objectApiName, records.length);
      // One whose status someone changed since is no draft of the load's: it stays, said apart.
      const drafts = new Set(entries.map(({ draft }) => draft));
      const outcomes = await this.updateOwn(options.orgId, objectApiName, records, (status) =>
        drafts.has(String(status)),
      );
      outcomes.forEach((outcome, i) => {
        if (outcome.success) {
          if (!outcome.kept) pass.report.restored++;
        } else {
          refused.push({
            objectApiName,
            referenceId: entries[i].referenceId,
            status: entries[i].status,
            detail: outcome.errors.join('; '),
          });
        }
      });
      pass.unanswered -= outcomes.length;
    }
  }

  /**
   * Pass 2: patch nullified cycle FKs — updates coalesced per record — into
   * `pass`.
   *
   * Each object's patches are a write of their own, and the load's cancel is
   * looked at before each, as before each object of the insert pass: the
   * patches of the objects after it were judged by Production Guard, and
   * handed to the writer, after the cancel. The links no answer came for —
   * the ones the cancel kept from the target, and past the answer of a write
   * it cut short, which the writer never sent; or, when a write threw, its
   * links and those of the writes after it — are counted apart
   * (`unanswered`): read against the answers alone, they were neither
   * resolved nor unresolved.
   */
  private async patchCycleFks(
    options: FrozenLoadOptions,
    pendingFk: PendingFk[],
    mapping: ReadonlyMap<string, string>,
    created: CreatedKeys,
    pass: PassSoFar<FrozenLoadReport['pass2']>,
  ): Promise<void> {
    const { unresolved } = pass.report;
    const updatesByObject = new Map<string, Map<string, Record<string, unknown>>>();
    const refIdByChildId = new Map<string, string>();
    for (const pending of pendingFk) {
      const childId = mapping.get(pending.referenceId);
      const targetId = mapping.get(pending.targetReferenceId);
      if (!childId || !targetId) {
        unresolved.push({
          objectApiName: pending.objectApiName,
          referenceId: pending.referenceId,
          field: pending.field,
          cause: !childId ? 'record-not-loaded' : 'target-not-loaded',
          detail: !childId
            ? 'child record was not loaded (see perObject failures/skips)'
            : `referenced record ${pending.targetReferenceId} was not loaded (skipped, failed or excluded)`,
        });
        continue;
      }
      refIdByChildId.set(childId, pending.referenceId);
      const perObject =
        updatesByObject.get(pending.objectApiName) ?? new Map<string, Record<string, unknown>>();
      const current = perObject.get(childId) ?? { Id: childId };
      current[pending.field] = targetId;
      perObject.set(childId, current);
      updatesByObject.set(pending.objectApiName, perObject);
    }
    /** The links some patches carry: every field of each but its Id. */
    const linksOf = (records: ReadonlyArray<Record<string, unknown>>): number =>
      records.reduce((sum, record) => sum + Object.keys(record).length - 1, 0);
    pass.unanswered = [...updatesByObject.values()].reduce(
      (sum, perObject) => sum + linksOf([...perObject.values()]),
      0,
    );
    for (const [objectApiName, perObject] of updatesByObject) {
      const records = [...perObject.values()];
      if (options.signal?.aborted) continue;
      await this.checkGuard(options, 'update', objectApiName, records.length);
      const outcomes = await fillingIn(
        () => this.updateOwn(options.orgId, objectApiName, records),
        created.createdIn(objectApiName, mapping),
      );
      outcomes.forEach((outcome, i) => {
        if (outcome.success) {
          // Minus its Id, and what someone set since, said apart.
          pass.report.resolved += Object.keys(records[i]).length - 1 - (outcome.kept?.length ?? 0);
        } else {
          unresolved.push({
            objectApiName,
            referenceId: refIdByChildId.get(String(records[i].Id)) ?? String(records[i].Id),
            field: Object.keys(records[i])
              .filter((k) => k !== 'Id')
              .join(','),
            cause: 'update-refused',
            detail: outcome.errors.join('; '),
          });
        }
      });
      pass.unanswered -= linksOf(records.slice(0, outcomes.length));
    }
  }

  /**
   * Link each person account's contact the dataset holds to the contact the
   * platform wrote with its account: put in the mapping under the contact's
   * referenceId, so that every record pointing at it — a case's contact, a
   * contact role, a custom lookup — is written against that one, and the
   * dataset's is not sent beside it (`personContactsOf`). Read from the
   * target once the accounts are in, written by the load or found there by
   * their keys: the account names its contact (`personContactsOfAccounts`).
   *
   * One whose account the target holds with no contact of its own goes as a
   * contact of that account, as it did before loads linked any: a business
   * account takes a contact as any contact. Its record type there is no
   * person account's — the record type issue of the account says why, when
   * the load dropped it — or the target has no person accounts at all, which
   * its describe of the accounts tells before anything is asked. Linked to
   * nothing, such a contact was left out, and every lookup at it with it. One
   * a contact the target held was found for by its keys is left to that
   * match. A contact whose account the load has no id for — not loaded, or not
   * in the dataset — is not sent, and its link says so. Nothing is written
   * here.
   *
   * @param reused - The records matched to the target's before anything was
   *   written.
   * @param targetHasPersonAccounts - Whether the target describes person
   *   accounts; undefined when it was not asked, and the read says.
   * @returns The contacts linked, each with its account; those that go as
   *   contacts of their own, and why; and why each other one is not sent —
   *   in the order the dataset names them.
   */
  private async linkPersonContacts(
    orgId: string,
    personContacts: ReadonlyMap<string, string>,
    mapping: Map<string, string>,
    reused: ReadonlySet<string>,
    targetHasPersonAccounts: boolean | undefined,
    recordTypeIssues: readonly RecordTypeIssue[],
  ): Promise<PersonContactOutcome> {
    const outcome: PersonContactOutcome = { linked: new Map(), own: new Map(), unlinked: [] };
    /** The contacts of the accounts the load has an id for, by that id. */
    const ofAccount = new Map<string, PersonContactLink[]>();
    const links = [...personContacts].map(([contactReferenceId, accountReferenceId]) => ({
      accountReferenceId,
      contactReferenceId,
    }));
    for (const link of links) {
      const accountId =
        link.accountReferenceId === '' ? undefined : mapping.get(link.accountReferenceId);
      if (accountId === undefined) continue;
      ofAccount.set(accountId, [...(ofAccount.get(accountId) ?? []), link]);
    }
    const written =
      ofAccount.size === 0 || targetHasPersonAccounts === false
        ? new Map<string, string>()
        : await personContactsOfAccounts(
            (soql) => this.deps.orgAccess.query(orgId, soql),
            [...ofAccount.keys()],
          );
    const contactOf = new Map<string, string>();
    for (const [accountId, ofIt] of ofAccount) {
      const contactId = written.get(accountId);
      if (contactId === undefined) continue;
      for (const link of ofIt) contactOf.set(link.contactReferenceId, contactId);
    }
    for (const link of links) {
      const contactId = contactOf.get(link.contactReferenceId);
      if (contactId !== undefined) {
        mapping.set(link.contactReferenceId, contactId);
        outcome.linked.set(link.contactReferenceId, link.accountReferenceId);
        continue;
      }
      if (link.accountReferenceId === '' || !mapping.has(link.accountReferenceId)) {
        outcome.unlinked.push({
          ...link,
          cause: 'record-not-loaded',
          detail:
            link.accountReferenceId === ''
              ? PERSON_CONTACT_FATE.accountNotInDataset
              : PERSON_CONTACT_FATE.accountNotLoaded,
        });
        continue;
      }
      if (reused.has(link.contactReferenceId)) continue;
      const issue = recordTypeIssues.find(
        (i) => i.objectApiName === ACCOUNT && i.referenceId === link.accountReferenceId,
      );
      let detail: string = PERSON_CONTACT_FATE.noPersonAccounts;
      if (targetHasPersonAccounts !== false) {
        detail = issue
          ? `${PERSON_CONTACT_FATE.businessAccount}: ${issue.detail}`
          : `${PERSON_CONTACT_FATE.businessAccount}: its record type there is no person account's`;
      }
      outcome.own.set(link.contactReferenceId, { ...link, detail });
    }
    return outcome;
  }

  /**
   * Write the counting contract (files minus exclusions) into the sas. The
   * records the load left out before sending anything — to the platform, or
   * for a type the dataset does not carry — are an exclusion of their own,
   * under their reason, and an object all of whose records were is counted
   * too: none of it is expected. The records of an object the load did not
   * send (`lost`) are one too: no write of theirs failed. So are the person
   * accounts' contacts it did not send, their account not in the target:
   * none was refused. The ones it linked are expected, as the contacts the
   * platform wrote with their accounts, which the verification counts in the
   * target; the ones it sent as contacts of their own, as any it inserted.
   *
   * The contract names the load it counts by when it began, as the mapping
   * the load kept names it: a verification reads the records a mapping names
   * against the contract of the load that wrote it, or not at all.
   *
   * A record the target took once written again without a field it refused
   * is expected as any it inserted, and named under that field
   * (`writtenWithout`): its lookup or its key is empty on purpose, which the
   * verification does not count against it.
   *
   * @param personContactsNotSent - How many of the contact object's failures
   *   are person accounts' contacts the load did not send.
   * @param writtenWithout - Per object and field, the records the target took
   *   once written again without the field.
   */
  private writeContract(
    options: FrozenLoadOptions,
    working: FrozenDataset,
    perObject: PerObjectLoadResult[],
    placeholders: PlaceholderCreation[],
    clock: { now: () => Date; startedAt: Date },
    lost: ReadonlySet<string>,
    leftOut: ReadonlyArray<{ objectApiName: string; count: number; reason: string }>,
    personContactsNotSent = 0,
    writtenWithout: WrittenWithout = new Map(),
    parentNotLoaded: ReadonlyArray<{
      objectApiName: string;
      referenceId: string;
      field: string;
    }> = [],
  ): string {
    /** Per object and lookup, the records written without the parent it names. */
    const withoutParent = new Map<string, Record<string, string[]>>();
    for (const { objectApiName, referenceId, field } of parentNotLoaded) {
      const fields = withoutParent.get(objectApiName) ?? {};
      fields[field] = [...(fields[field] ?? []), referenceId];
      withoutParent.set(objectApiName, fields);
    }
    const leftOf = new Map<string, Record<string, number>>();
    for (const { objectApiName, count, reason } of leftOut) {
      const reasons = leftOf.get(objectApiName) ?? {};
      reasons[reason] = (reasons[reason] ?? 0) + count;
      leftOf.set(objectApiName, reasons);
    }
    const results = [...perObject];
    for (const [objectApiName, reasons] of leftOf) {
      if (results.some((r) => r.objectApiName === objectApiName)) continue;
      results.push({
        objectApiName,
        fromFiles:
          working.objects.find((o) => o.objectApiName === objectApiName)?.records.length ??
          Object.values(reasons).reduce((sum, count) => sum + count, 0),
        inserted: 0,
        reused: 0,
        skippedDuplicates: [],
        failed: [],
      });
    }
    const objects: Record<string, CountingContractEntry> = {};
    for (const result of results) {
      const exclusionReasons: Record<string, number> = {};
      if (result.skippedDuplicates.length > 0) {
        exclusionReasons['duplicate-skipped'] = result.skippedDuplicates.length;
      }
      const notSent = result.objectApiName === CONTACT ? personContactsNotSent : 0;
      // Held back for a parent the load could not write, apart from what the
      // target refused: the verification names both.
      const heldBack = result.failed.filter((f) => isParentRefused(f.errors)).length;
      if (heldBack > 0) exclusionReasons['parent-refused'] = heldBack;
      if (result.failed.length - heldBack > notSent) {
        const reason = lost.has(result.objectApiName) ? 'object-not-loaded' : 'dml-failed';
        exclusionReasons[reason] = result.failed.length - heldBack - notSent;
      }
      if (notSent > 0) exclusionReasons['person-contact-not-sent'] = notSent;
      let left = 0;
      for (const [reason, count] of Object.entries(leftOf.get(result.objectApiName) ?? {})) {
        exclusionReasons[reason] = count;
        left += count;
      }
      const excluded = result.skippedDuplicates.length + result.failed.length + left;
      const added = placeholders.filter(
        (p) => p.placeholderObjectApiName === result.objectApiName,
      ).length;
      const without = writtenWithout.get(result.objectApiName);
      const parentsNotLoaded = withoutParent.get(result.objectApiName);
      objects[result.objectApiName] = {
        fromFiles: result.fromFiles,
        exclusionReasons,
        excluded,
        added,
        expected: result.inserted + result.reused + added,
        ...(without && without.size > 0 ? { writtenWithout: Object.fromEntries(without) } : {}),
        ...(parentsNotLoaded ? { parentNotLoaded: parentsNotLoaded } : {}),
      };
    }
    return writeCountingContract(this.sasGuard, options.sasDir, {
      version: 1,
      orgId: options.contractOrgId ?? options.orgId,
      datasetVersion: working.datasetVersion,
      writtenAt: clock.now().toISOString(),
      loadStartedAt: clock.startedAt.toISOString(),
      objects,
    });
  }

  /** Declared picklist rule for `Object.field` (field-specific, else default). */
  private picklistRuleFor(objectApiName: string, field: string): PicklistRule {
    return (
      this.config.picklistRules?.[`${objectApiName}.${field}`] ??
      this.config.defaultPicklistRule ?? { action: 'clear' }
    );
  }

  /** Exposed for tests/docs: the contract path of the loads into `orgId` inside a sas directory. */
  contractPath(sasDir: string, orgId: string): string {
    return countingContractPath(this.sasGuard, sasDir, orgId);
  }
}

/**
 * The records this load could not write, by referenceId, each with its
 * object: those the target refused, those held back for a parent it refused
 * in turn, and those of an object the load could not send. A duplicate the
 * target skipped is none of them: it holds the record already.
 */
function refusedIn(perObject: readonly PerObjectLoadResult[]): Map<string, string> {
  const refused = new Map<string, string>();
  for (const result of perObject) {
    for (const failed of result.failed) refused.set(failed.referenceId, result.objectApiName);
  }
  return refused;
}

/**
 * Why a record is held back for a parent this load could not write — Forge's
 * `parent_refused`, Sync's `PARENT_REFUSED` — or nothing when no lookup of it
 * names one. Any lookup the dataset gave a value counts, required or not; a
 * lookup the platform fills itself (an email's task) does not.
 */
function parentRefused(
  objectApiName: string,
  fields: Record<string, unknown>,
  refIndex: ReadonlyMap<string, string>,
  refused: ReadonlyMap<string, string>,
): string | undefined {
  if (refused.size === 0) return undefined;
  const filled = new Set(
    objectApiName === EMAIL_MESSAGE && !emailOnACase(fields, (id) => refIndex.get(id))
      ? ['ActivityId']
      : [],
  );
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || filled.has(field) || !refIndex.has(value)) continue;
    const parent = refused.get(value);
    if (parent === undefined) continue;
    return (
      `PARENT_REFUSED: the ${parent} record its ${field} names was refused in this load, and ` +
      `written without it this record would stand without its ${parent}.`
    );
  }
  return undefined;
}

/** Whether a record failed for being held back behind a parent the load refused ({@link parentRefused}). */
function isParentRefused(errors: readonly string[]): boolean {
  return errors.length === 1 && errors[0].startsWith('PARENT_REFUSED:');
}

/**
 * The records of `keyed` as the load writes their key fields: one the dataset
 * leaves empty — the rules clear a name — takes the value the declared default
 * gives the record, where the alignment says a default fills it
 * (`missingRequired`) and the record is held to it: the same from one load to
 * the next, as the load gives it (`applyScalarDefault`). What the load matches
 * a record by in the target, read before anything is written.
 */
function keysAsWritten(
  keyed: KeysAsWritten,
  requiredFieldDefaults: Readonly<Record<string, unknown>>,
): Array<{ referenceId: string; fields: Record<string, unknown> }> {
  const { keyFields, ranks, accountKindOf } = keyed;
  const defaulted = keyed.missingRequired
    .filter((missing) => !missing.isLookup && keyFields.includes(missing.field))
    .map((missing) => ({ missing, given: defaultGiven(missing, requiredFieldDefaults, ranks) }));
  return keyed.records.map((record) => {
    const fields = { ...record.fields };
    for (const { missing, given } of defaulted) {
      if (given.value === undefined || !leftEmpty(fields[missing.field])) continue;
      if (heldTo(missing, [record], accountKindOf).length === 0) continue;
      fields[missing.field] = given.of(record.referenceId);
    }
    return { referenceId: record.referenceId, fields };
  });
}

/**
 * The report's or the plan's `keysLeftEmpty`, `{}` when the load looks up
 * every record its identity keys name: each object's records said with the
 * key fields they leave empty, and that they go in unmatched.
 */
function keysLeftEmptyOf(
  left: readonly KeysLeftEmpty[],
  would = false,
): { keysLeftEmpty?: FrozenKeysLeftEmpty[] } {
  if (left.length === 0) return {};
  return {
    keysLeftEmpty: left.map(({ objectApiName, fields, count }) => {
      const their = count === 1 ? 'its' : 'their';
      const named = fields.join(', ');
      const why = 'the dataset holds no value, and no default fills it';
      return {
        objectApiName,
        fields: [...fields],
        count,
        note: would
          ? `${count} not looked up by ${their} identity keys: ${named} stays empty in what the ` +
            `load would write — ${why} — so ${count === 1 ? 'it' : 'they'} would be inserted, ` +
            'never matched'
          : `${count} not looked up by ${their} identity keys: ${named} stayed empty in what the ` +
            `load wrote — ${why} — so ${count === 1 ? 'it was' : 'they were'} sent to be ` +
            'inserted, never matched',
      };
    }),
  };
}

/** Each record's rank among the records of its object in the dataset, 1 first, by referenceId. */
function ranksOf(dataset: FrozenDataset): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const objectData of dataset.objects) {
    objectData.records.forEach((record, index) => ranks.set(record.referenceId, index + 1));
  }
  return ranks;
}

/**
 * The records of a dataset that a first load of it links to the ones the
 * platform writes as it takes others, and never sends: a contact's direct
 * relation, an email's task, an opportunity's contact role — those
 * {@link loadPlanOf} counts written by the platform —, read from the dataset
 * alone, before the target is read. What a gate on the data storage a load
 * takes leaves out: the platform writes them, not the load.
 */
export function writtenByThePlatformOf(dataset: FrozenDataset): Set<string> {
  const refIndex = buildReferenceIndex(dataset);
  const rows = new Map(dataset.objects.map((object) => [object.objectApiName, object.records]));
  const linkedNone = new Set<string>();
  return new Set([
    ...rolesThePlatformWritesOf(rows, linkedNone),
    ...withTheirRecordOf(rows, linkedNone, personContactsOf(dataset, refIndex), (id) =>
      refIndex.get(id),
    ),
  ]);
}

/**
 * The contact roles of `alignedByObject`, by referenceId, that a load links
 * to the one the platform writes as it takes their opportunity with its
 * contact, as the load picks them once the opportunity is in
 * (`matchContactRolesWrittenWithOpportunities`): of an opportunity the load
 * inserts, not one it links, sent with a contact the load writes or links,
 * the role of that contact, the primary one first.
 *
 * Read before anything is written, the records are named by their
 * referenceIds, each given a key of its own for {@link rolesThePlatformWrites},
 * which pairs ids on their first fifteen characters — two referenceIds of one
 * object share them (`Opportunity-000001`, `Opportunity-000002`).
 */
function rolesThePlatformWritesOf(
  alignedByObject: ReadonlyMap<
    string,
    ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>
  >,
  reused: ReadonlySet<string>,
): Set<string> {
  const roles = (alignedByObject.get(OPPORTUNITY_CONTACT_ROLE) ?? []).filter(
    (r) => !reused.has(r.referenceId),
  );
  if (roles.length === 0) return new Set();
  const keys = new Map<string, string>();
  const keyOf = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value === '') return undefined;
    let key = keys.get(value);
    if (key === undefined) {
      key = String(keys.size + 1).padStart(15, '0');
      keys.set(value, key);
    }
    return key;
  };
  const contacts = new Set(
    (alignedByObject.get(CONTACT) ?? []).map((contact) => contact.referenceId),
  );
  const sentWith = new Map<string, string>();
  for (const opportunity of alignedByObject.get(OPPORTUNITY) ?? []) {
    if (reused.has(opportunity.referenceId)) continue;
    const contact = opportunity.fields[CONTACT_FIELD];
    if (typeof contact !== 'string' || !contacts.has(contact)) continue;
    sentWith.set(keyOf(opportunity.referenceId)!, keyOf(contact)!);
  }
  if (sentWith.size === 0) return new Set();
  const rows = roles.map((role) => ({
    OpportunityId: keyOf(role.fields.OpportunityId),
    [CONTACT_FIELD]: keyOf(role.fields[CONTACT_FIELD]),
    IsPrimary: role.fields.IsPrimary,
  }));
  return new Set(
    rolesThePlatformWrites(rows, (opportunity) => sentWith.get(opportunity)).map(
      (index) => roles[index].referenceId,
    ),
  );
}

/**
 * The direct account-contact relations and the emails' tasks of
 * `alignedByObject`, by referenceId, that a load links to the record the
 * platform writes with another it inserts, as it links them once that one is
 * in: a contact's direct relation with the account the contact goes in with
 * (`matchDirectRelations`), and the task of an email related to a record of
 * the load and on no case (`linkEmailTasksOfTheLoad`). Of a contact the
 * load inserts as any contact — not one it links, nor one the platform
 * writes with its person account — and of an email it inserts.
 *
 * Counted to insert, the dry run said the relation and the task to insert of
 * a load that linked both. One the target refuses its record — the contact,
 * the email, the record the email is related to — goes in as read, and that
 * record, counted to insert, does not: the load writes no more than it said.
 */
function withTheirRecordOf(
  alignedByObject: ReadonlyMap<
    string,
    ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>
  >,
  reused: ReadonlySet<string>,
  withTheirAccount: { has(referenceId: string): boolean },
  objectOf: (referenceId: string) => string | undefined,
): Set<string> {
  const written = (objectApiName: string) =>
    (alignedByObject.get(objectApiName) ?? []).filter((r) => !reused.has(r.referenceId));
  const linked = new Set<string>();
  /** The account each contact the load inserts as any contact goes in with. */
  const accountOf = new Map<string, unknown>();
  for (const contact of written(CONTACT)) {
    if (withTheirAccount.has(contact.referenceId)) continue;
    accountOf.set(contact.referenceId, contact.fields.AccountId);
  }
  const accounts = new Set((alignedByObject.get('Account') ?? []).map((r) => r.referenceId));
  for (const relation of written(ACCOUNT_CONTACT_RELATION)) {
    const { AccountId: account, ContactId: contact } = relation.fields;
    if (typeof account !== 'string' || typeof contact !== 'string') continue;
    if (accountOf.get(contact) === account && accounts.has(account)) {
      linked.add(relation.referenceId);
    }
  }
  /** Every record the load writes or links, by referenceId. */
  const inTheLoad = new Set(
    [...alignedByObject.values()].flatMap((rows) => rows.map((r) => r.referenceId)),
  );
  const tasks = new Set(written(TASK).map((r) => r.referenceId));
  const relations = written(EMAIL_RELATION);
  const tied = emailsTiedBy(relations, inTheLoad, written(EMAIL_MESSAGE));
  for (const email of written(EMAIL_MESSAGE)) {
    const task = email.fields.ActivityId;
    const related = email.fields.RelatedToId;
    if (tied.has(email.referenceId)) continue;
    if (typeof task !== 'string' || !tasks.has(task)) continue;
    if (typeof related !== 'string' || !inTheLoad.has(related)) continue;
    if (emailOnACase(email.fields, objectOf)) continue;
    linked.add(task);
  }
  // Those of the emails the load ties, the platform writes as it ties them.
  const ofTheTied = tasksOfTheTied(written(TASK), written(EMAIL_MESSAGE), relations, inTheLoad);
  for (const task of ofTheTied.keys()) linked.add(task);
  return linked;
}

/**
 * What a load would do, from what it read before its first write and what
 * its purge would take: see {@link FrozenDatasetLoader.planLoad}. Counted as
 * the load counts: the records it writes are the aligned ones it does not
 * link; a placeholder or a default fills those of them that leave the field
 * empty; an object it does not send counts the records it links as linked.
 */
function loadPlanOf(
  prepared: PreparedLoad,
  purge: PurgePlan | undefined,
  context: LoadPlanContext,
): FrozenLoadPlanInfo {
  const { working, loading, alignedByObject, reused, reusedByKeys, alignment, ranks } = prepared;
  // A person account's contact goes in with its account, and is counted
  // apart — unless the target has no person accounts, which take it as any
  // contact of a business account.
  const withTheirAccount =
    prepared.targetHasPersonAccounts === false ? new Set<string>() : prepared.personContacts;
  const written = (objectApiName: string) =>
    (alignedByObject.get(objectApiName) ?? []).filter((r) => !reused.has(r.referenceId));
  // What each record is sent with is counted once the defaults and the
  // placeholders filled it, as the load fills it before its inserts.
  const sent = context.sent ?? recordsAsSent(prepared, context.requiredFieldDefaults);
  const order = [
    ...new Set([
      ...prepared.groupOrder,
      ...working.objects.map((o) => o.objectApiName),
      ...(purge ? [...purge.residuals.keys()].sort() : []),
    ]),
  ];
  let personContacts = 0;
  // The contact roles the platform writes with the opportunities the load
  // inserts with their contact, which the load links once each opportunity
  // is in: counted apart, never to insert.
  const rolesOfThePlatform = rolesThePlatformWritesOf(sent, reused);
  // So are a contact's direct relation and an email's task, which the
  // platform writes with the contact and the email the load inserts.
  const withTheirRecord = withTheirRecordOf(sent, reused, withTheirAccount, (id) =>
    prepared.refIndex.get(id),
  );
  const perObject: FrozenLoadPlanObject[] = [];
  for (const objectApiName of order) {
    const fromFiles =
      working.objects.find((o) => o.objectApiName === objectApiName)?.records.length ?? 0;
    const purged = purge?.residuals.get(objectApiName)?.length ?? 0;
    if (fromFiles === 0 && purged === 0) continue;
    const aligned = alignedByObject.get(objectApiName);
    // What the load links of it: of the rows it aligned, or, of an object it
    // does not send, of the rows it would have.
    const considered =
      aligned ?? loading.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
    const linked = considered.filter((r) => reused.has(r.referenceId));
    const byKeys = linked.filter((r) => reusedByKeys.has(r.referenceId)).length;
    const toWrite = (sent.get(objectApiName) ?? []).filter((r) => !reused.has(r.referenceId));
    const ofTheirAccount = toWrite.filter((r) => withTheirAccount.has(r.referenceId)).length;
    personContacts += ofTheirAccount;
    const ofThePlatform = toWrite.filter(
      (r) => rolesOfThePlatform.has(r.referenceId) || withTheirRecord.has(r.referenceId),
    ).length;
    const relationsToGive =
      objectApiName === ACCOUNT_CONTACT_RELATION
        ? relationsToGiveOf(
            toWrite,
            withTheirRecord,
            prepared.fixedAtInsert.get(objectApiName) ?? new Set(),
            context.relationCurrency,
          )
        : undefined;
    // What only the write tells: the lookups the target filters that the
    // records it inserts hold, as the insert would send them.
    const lookupFilters = (prepared.filteredLookups.get(objectApiName) ?? []).flatMap(
      ({ field, referenceTo }) => {
        const records = toWrite.filter((r) => !leftEmpty(r.fields[field])).length;
        return records > 0 ? [{ field, referenceTo, records }] : [];
      },
    );
    const deactivates = context.undeletableObjects[objectApiName] !== undefined;
    perObject.push({
      objectApiName,
      fromFiles,
      toInsert: toWrite.length - ofTheirAccount - ofThePlatform,
      reusedByKeys: byKeys,
      reusedFromCatalog: linked.length - byKeys,
      ...(ofThePlatform > 0 ? { writtenByThePlatform: ofThePlatform } : {}),
      ...(relationsToGive ? { relationsToGive } : {}),
      ...pricesPlanned(objectApiName, toWrite, sent, reused, context.pricesAtStandard),
      fieldsDropped: alignment.removals.filter((r) => r.objectApiName === objectApiName).length,
      picklistsRewritten: alignment.adjustments.filter((a) => a.objectApiName === objectApiName)
        .length,
      notSent: fromFiles - (aligned ? aligned.length : linked.length),
      toPurge: deactivates ? 0 : purged,
      toDeactivate: deactivates ? purged : 0,
      ...(lookupFilters.length > 0 ? { lookupFilters } : {}),
    });
  }
  const filledIn = (objectApiName: string, field: string) =>
    written(objectApiName).filter((r) => leftEmpty(r.fields[field]));
  const emptyIn = (objectApiName: string, field: string): number =>
    filledIn(objectApiName, field).length;
  /*
   * What a default gives the records it fills: the count, and when each gets a
   * value of its own, how, and the first one's — what the load will write,
   * built the way it builds it.
   */
  const defaultOf = (
    missing: MissingRequiredField,
  ): FrozenLoadPlanInfo['requiredDefaults'][number] => {
    const filled = heldTo(
      missing,
      filledIn(missing.objectApiName, missing.field),
      prepared.accountKindOf,
    );
    const { perRecord, of } = defaultGiven(missing, context.requiredFieldDefaults, ranks);
    const first = filled[0];
    return {
      objectApiName: missing.objectApiName,
      field: missing.field,
      affectedRecords: filled.length,
      ...(perRecord ? { perRecord } : {}),
      ...(perRecord && first ? { example: String(of(first.referenceId)) } : {}),
    };
  };
  const leftUnrecorded = purge?.leftUnrecorded ?? {};
  const keptByThePlatform = purge?.keptByThePlatform ?? {};
  const keptUnderDeactivated = purge?.keptUnderDeactivated ?? {};
  const heldForExcluded = prepared.heldForExclusions.counts();
  const recordTypesGiven = recordsGivenAType(
    prepared,
    (referenceId) => !reused.has(referenceId) && !withTheirAccount.has(referenceId),
  ).map(({ given }) => given);
  const alignedIds = new Set(
    [...alignedByObject.values()].flatMap((records) => records.map((r) => r.referenceId)),
  );
  return {
    orgId: context.orgId,
    mode: context.mode,
    plannedAt: context.plannedAt,
    perObject,
    excludedObjects: alignment.excludedObjects,
    removals: alignment.removals,
    ...(alignment.adjustments.length > 0
      ? { picklistValuesRewritten: picklistValuesRewritten(alignment.adjustments) }
      : {}),
    placeholders: prepared.plans.flatMap((plan) =>
      plan.kind === 'placeholder'
        ? [
            {
              objectApiName: plan.missing.objectApiName,
              field: plan.missing.field,
              placeholderObjectApiName: plan.targetObject,
              placeholderName: plan.name,
              affectedRecords: emptyIn(plan.missing.objectApiName, plan.missing.field),
            },
          ]
        : [],
    ),
    requiredDefaults: prepared.plans.flatMap((plan) =>
      plan.kind === 'default' ? [defaultOf(plan.missing)] : [],
    ),
    recordTypeIssues: prepared.recordTypeIssues.length,
    personContacts,
    earlierLoads: prepared.previousLoads.length,
    ...(Object.keys(leftUnrecorded).length > 0 ? { leftUnrecorded } : {}),
    ...(Object.keys(keptByThePlatform).length > 0 ? { keptByThePlatform } : {}),
    ...(Object.keys(keptUnderDeactivated).length > 0 ? { keptUnderDeactivated } : {}),
    ...(purge?.othersUnderKept ? { othersUnderKept: purge.othersUnderKept } : {}),
    ...(heldForExcluded.length > 0
      ? { heldForExcludedParents: heldForExcludedParentsOf(heldForExcluded) }
      : {}),
    // What it writes is what it aligned: linked or inserted.
    ...quotesLeftUnsyncedOf(
      quotesLeftUnsynced(sent, (referenceId) => alignedIds.has(referenceId)),
      context,
      true,
    ),
    ...keysLeftEmptyOf(prepared.keysLeftEmpty, true),
    ...keysSharedOf(prepared.keysShared, true),
    ...pricesStoodForOf(prepared.pricesStoodFor, true),
    ...(recordTypesGiven.length > 0 ? { recordTypesGiven } : {}),
  };
}

/**
 * The report's or the plan's `quotesLeftUnsynced`, `{}` when the load leaves
 * no quote unsynced: see `syncedQuotes.ts`.
 */
function quotesLeftUnsyncedOf(
  left: ReturnType<typeof quotesLeftUnsynced>,
  config: { readonly excludedObjects?: readonly string[] },
  would = false,
): { quotesLeftUnsynced?: FrozenLeftToThePlatform[] } {
  const note = quotesLeftUnsyncedNote(
    left,
    (config.excludedObjects ?? []).includes(QUOTE_LINE_OBJECT),
    would,
  );
  return note ? { quotesLeftUnsynced: [note] } : {};
}

/**
 * Leave out of what is loaded every record whose lookup the target will not
 * take empty names one left out — a comment on a tracked change names the
 * feed item it answers — and what hangs from those, until none is.
 */
function leaveWhatHangsFrom(
  alignedByObject: Map<string, Array<{ referenceId: string; fields: Record<string, unknown> }>>,
  requiredLookups: ReadonlyMap<string, ReadonlySet<string>>,
  leftOut: readonly RowsLeftToThePlatform[],
): void {
  for (let changed = true; changed;) {
    changed = false;
    for (const [objectApiName, aligned] of alignedByObject) {
      const lookups = [...(requiredLookups.get(objectApiName) ?? [])];
      const kept = aligned.filter(
        (r) =>
          !leftOut.some((rows) => rows.leaveOut(objectApiName, r.referenceId, r.fields, lookups)),
      );
      if (kept.length === aligned.length) continue;
      alignedByObject.set(objectApiName, kept);
      changed = true;
    }
  }
}

/** referenceId → objectApiName for every record of the dataset. */
function buildReferenceIndex(dataset: FrozenDataset): Map<string, string> {
  const index = new Map<string, string>();
  for (const objectData of dataset.objects) {
    for (const record of objectData.records) {
      index.set(record.referenceId, objectData.objectApiName);
    }
  }
  return index;
}

/**
 * Object → set of objects its records reference (through referenceId-valued
 * fields), and those the catalog has to be written after though none of its
 * records points at them.
 *
 * A person account's lookup at its contact orders nothing: no write sets it.
 * Taken for a dependency, it put the accounts and the contacts in one cycle
 * with whatever lay between them, written by name. The contacts go after the
 * accounts instead, as Forge writes them (`personAccountWriteEdges`), whatever
 * lookups their rows kept: the contact object's turn links each person
 * account's contact to the one the platform wrote with the account, or sends
 * it as a contact of that account where the platform wrote none, and a record
 * that points at such a contact goes after that turn, as after any contact's.
 */
function buildObjectDependencies(
  dataset: FrozenDataset,
  refIndex: ReadonlyMap<string, string>,
  personContacts: ReadonlyMap<string, string> = new Map(),
): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const objectData of dataset.objects) {
    const set = deps.get(objectData.objectApiName) ?? new Set<string>();
    for (const record of objectData.records) {
      for (const [field, value] of Object.entries(record.fields)) {
        if (objectData.objectApiName === ACCOUNT && field === PERSON_CONTACT_FIELD) continue;
        if (typeof value === 'string') {
          const target = refIndex.get(value);
          if (target && target !== objectData.objectApiName) {
            set.add(target);
          }
        }
      }
    }
    deps.set(objectData.objectApiName, set);
  }
  if (personContacts.size > 0 && deps.has(ACCOUNT)) deps.get(CONTACT)?.add(ACCOUNT);
  // A price points at no option, and the platform refuses a price for a
  // product under a selling model the product has no option for. Ordered by
  // the lookups alone, the prices and the options were ready together and
  // went in by name, the prices first. Forge's catalog order says which goes
  // first where no lookup does.
  for (const { sourceObject, targetObject } of catalogWriteEdges(new Set(deps.keys()), [])) {
    deps.get(targetObject)?.add(sourceObject);
  }
  // An email names its task, and the platform writes that task with the
  // email unless it is on a case: the emails go first, the lookup they name
  // their task by ordering nothing, and one on a case waits for the tasks as
  // it is inserted. See `emailWriteEdges`.
  for (const { sourceObject, targetObject } of emailWriteEdges(new Set(deps.keys()))) {
    deps.get(sourceObject)?.delete(targetObject);
    deps.get(targetObject)?.add(sourceObject);
  }
  return deps;
}

/**
 * Object → objects its records point at through a lookup the target requires.
 * Only these must be satisfied at insert; every other FK can wait for pass 2.
 *
 * And the contacts after the accounts, when the dataset holds person
 * accounts: the contact object's turn links their contacts, which none of its
 * own rows nor any record pointing at one can be written before. Inside a
 * cycle, the accounts go first.
 */
function requiredDependencies(
  alignedByObject: ReadonlyMap<string, Array<{ fields: Record<string, unknown> }>>,
  requiredLookups: ReadonlyMap<string, ReadonlySet<string>>,
  refIndex: ReadonlyMap<string, string>,
  personContacts: ReadonlyMap<string, string> = new Map(),
): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const [objectApiName, records] of alignedByObject) {
    const required = requiredLookups.get(objectApiName);
    const set = new Set<string>();
    if (required) {
      for (const record of records) {
        for (const field of required) {
          const value = record.fields[field];
          const target = typeof value === 'string' ? refIndex.get(value) : undefined;
          if (target && target !== objectApiName) set.add(target);
        }
      }
    }
    deps.set(objectApiName, set);
  }
  if (personContacts.size > 0) {
    deps.set(CONTACT, new Set([...(deps.get(CONTACT) ?? []), ACCOUNT]));
  }
  return deps;
}

/**
 * The referenceIds of the records the prices among `reached` need, which no
 * record points at: the standard price of each custom price — of its product,
 * under its selling model, in its currency, as the extraction reads it — and
 * the option that lets each price's product be sold under its selling model.
 */
function catalogThePricesNeed(dataset: FrozenDataset, reached: ReadonlySet<string>): string[] {
  const recordsOf = (objectApiName: string): FrozenRecord[] =>
    dataset.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
  const keyOf = (fields: Record<string, unknown>, keyFields: readonly string[]): string =>
    keyFields.map((f) => String(fields[f] ?? '')).join('|');
  const priceKey = [
    PRICEBOOK_ENTRY_PRODUCT_FIELD,
    PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
    PRICEBOOK_ENTRY_CURRENCY_FIELD,
  ];
  const optionKey = [PRICEBOOK_ENTRY_PRODUCT_FIELD, PRICEBOOK_ENTRY_SELLING_MODEL_FIELD];
  const names = (fields: Record<string, unknown>, field: string): boolean =>
    typeof fields[field] === 'string' && fields[field] !== '';

  const allPrices = recordsOf(PRICEBOOK_ENTRY_OBJECT);
  const prices = allPrices.filter(
    (r) => reached.has(r.referenceId) && names(r.fields, PRICEBOOK_ENTRY_PRODUCT_FIELD),
  );
  const standardBook = dataset.standardPricebook;
  const isStandard = (r: FrozenRecord): boolean =>
    standardBook !== undefined && r.fields[PRICEBOOK_ENTRY_BOOK_FIELD] === standardBook;
  const customKeys = new Set(
    prices.filter((r) => !isStandard(r)).map((r) => keyOf(r.fields, priceKey)),
  );
  const standardPrices = allPrices.filter(
    (r) => isStandard(r) && customKeys.has(keyOf(r.fields, priceKey)),
  );
  const soldUnder = new Set(
    [...prices, ...standardPrices]
      .filter((r) => names(r.fields, PRICEBOOK_ENTRY_SELLING_MODEL_FIELD))
      .map((r) => keyOf(r.fields, optionKey)),
  );
  const options = recordsOf(SELLING_MODEL_OPTION_OBJECT).filter((r) =>
    soldUnder.has(keyOf(r.fields, optionKey)),
  );
  return [...standardPrices, ...options].map((r) => r.referenceId);
}

/**
 * The objects of the catalog the target may already hold records of — each it
 * keeps one of per natural key, and the option joining a product and a
 * selling model — that the dataset holds records of: with the standard price
 * book, what the load looks up in the target before it writes.
 */
function catalogObjectsOf(dataset: FrozenDataset): string[] {
  return [...Object.keys(NATURAL_KEYS), SELLING_MODEL_OPTION_OBJECT].filter((objectApiName) =>
    dataset.objects.some((o) => o.objectApiName === objectApiName && o.records.length > 0),
  );
}

/** Find a record by referenceId across the dataset. */
function findRecord(dataset: FrozenDataset, referenceId: string): FrozenRecord | undefined {
  for (const objectData of dataset.objects) {
    const found = objectData.records.find((r) => r.referenceId === referenceId);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** True when the DML errors match the configured native duplicate markers. */
function isDuplicateRejection(errors: string[], patterns: readonly string[]): boolean {
  return errors.some((e) => patterns.some((p) => e.toLowerCase().includes(p.toLowerCase())));
}

/**
 * What a pilot loads of a dataset: the root folder — the root record named,
 * the first of its object otherwise — and its descendants, with the reference
 * records they need, the catalog its prices need included. What its gates
 * count — the emails of what still runs, the API requests — is what it
 * writes: counted on the whole dataset, a pilot of 150 contacts was refused
 * for the 10,350 emails of its 3,450.
 *
 * @param rootObject - The business folder's root object, as the configuration names it.
 * @throws {LoadConfigError} When no root object is named, or the root is not in the dataset.
 */
export function pilotScopeOf(
  dataset: FrozenDataset,
  rootObject: string | undefined,
  rootReferenceId?: string,
): FrozenDataset {
  if (!rootObject) {
    throw new LoadConfigError(
      'Pilot mode requires config.rootObjectApiName (the business-folder root object).',
    );
  }
  const rootRecords = dataset.objects.find((o) => o.objectApiName === rootObject)?.records ?? [];
  const root = rootReferenceId ?? rootRecords[0]?.referenceId;
  if (!root || !rootRecords.some((r) => r.referenceId === root)) {
    throw new LoadConfigError(
      `Pilot root ${rootReferenceId ?? '<first>'} not found in ${rootObject} records ` +
        `(${rootRecords.length} in dataset). Provide pilot.rootReferenceId of an existing root record.`,
    );
  }
  const refIndex = buildReferenceIndex(dataset);
  // Descendants: records whose fields point at a reached referenceId.
  const reached = new Set<string>([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const objectData of dataset.objects) {
      for (const record of objectData.records) {
        if (reached.has(record.referenceId)) {
          continue;
        }
        if (Object.values(record.fields).some((v) => typeof v === 'string' && reached.has(v))) {
          reached.add(record.referenceId);
          grew = true;
        }
      }
    }
  }
  // Ancestors: reference records the reached records point at (shared referential).
  const reachAncestors = (ancestorQueue: string[]): void => {
    while (ancestorQueue.length > 0) {
      const current = ancestorQueue.pop() as string;
      const record = findRecord(dataset, current);
      if (!record) {
        continue;
      }
      for (const value of Object.values(record.fields)) {
        if (typeof value === 'string' && refIndex.has(value) && !reached.has(value)) {
          reached.add(value);
          ancestorQueue.push(value);
        }
      }
    }
  };
  reachAncestors([...reached]);
  // What the folder's prices need and none of its records points at: a
  // line names its custom price, never the standard one the platform wants
  // first, nor the option that lets its product be sold under its model.
  // Rehearsed against a real target, a pilot sent its four prices with
  // neither, which the platform refuses. They come with what they point
  // at: the standard book, their models.
  const needed = catalogThePricesNeed(dataset, reached).filter((id) => !reached.has(id));
  for (const id of needed) reached.add(id);
  reachAncestors(needed);
  return {
    ...dataset,
    objects: dataset.objects
      .map((o) => ({ ...o, records: o.records.filter((r) => reached.has(r.referenceId)) }))
      .filter((o) => o.records.length > 0),
  };
}
