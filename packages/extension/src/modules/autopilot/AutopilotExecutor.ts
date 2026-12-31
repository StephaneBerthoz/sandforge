/**
 * AutopilotExecutor executes an autopilot plan wave by wave.
 * Emits real-time progress events for the UI.
 * Supports pause/resume/skip operations.
 */

import { TypedEventEmitter } from '../../core/common/TypedEventEmitter.js';
import type {
  CurrencyReplaced,
  PriceCurrencySettled,
  ExecutionPlan,
  AutopilotEvent,
  AutopilotNodeProgressEvent,
  AutopilotNodeCompletedEvent,
  AutopilotNodeFailedEvent,
  AutopilotAnonymizationRule,
  AutopilotEdge,
  AutopilotRefusal,
  ApiName,
  AutopilotPlanScope,
  AutopilotStopLeftover,
  FeedPostsNotLookedUp,
  ForgeContactPointsReport,
  ForgeLookupsOwed,
  ForgeFieldsAnonymized,
  ForgeFieldsLeftOut,
  HeldInKeys,
  TextsCut,
  ForgePicklistValuesChanged,
  FrozenSmallerCalls,
  NamesInTexts,
  RecordTypeGiven,
  RecordTypeGivenBasis,
  RecordTypeNamed,
  SentAgainForALock,
  StatusesGivenShort,
  WithoutRecordTypeWhy,
  LinkedWithoutField,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_OBJECT,
  STANDARD_PRICEBOOK_SOQL,
  exclusiveFieldsToDrop,
  isPlatformRequiredField,
  isPricebookEntry,
  sanitizeSoqlObjectName,
  splitStandardPricebookEntries,
} from '@sandforge/shared';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { onTheTargetsUniqueFields } from './targetUniqueFields.js';
import {
  ContactPointNeutralizer,
  unreachableFieldsOf,
} from '../forge/stages/ContactPointNeutralizer.js';
import {
  formsOutcome,
  requiredFieldsOf,
  type FormOutcome,
  type FormsTried,
  type UnreachableField,
} from '../forge/stages/contactPointForms.js';
import { refusedForAValue, valuesRefused } from '../forge/stages/contactPointsRefused.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  saidAfter,
  type RefusedRow,
} from '../forge/stages/refusingRules.js';
import {
  addWrittenWithoutFields,
  type FieldToLeaveOut,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import { kindSpent } from '../../core/common/valuesInTurn.js';
import type { FieldInfo, ForgeWriteGateAnswer } from '../forge/ForgeExecutor.js';
import {
  ContactsCreated,
  linkDirectRelations,
  type DirectRelationsLinked,
} from './autopilotDirectRelations.js';
import { DuplicatesOfOthers } from './duplicatesOfOthers.js';
import { directRelationsSum, type DirectRelationsSaid } from '../../core/common/directRelations.js';
import { OneLineTexts, type OneLineTextsRun, type SourceDescribes } from './oneLineTexts.js';
import { FieldsReadMasked } from './fieldsReadMasked.js';
import { IDS_PER_READ } from './SchemaScanner.js';
import {
  AutopilotCalls,
  NEVER_SENT,
  NO_RESULT_DETAIL,
  refusedWhenItThrows,
  untilTheStop,
} from './autopilotWrites.js';
import { AutopilotPicklists, type PicklistReads } from './autopilotPicklists.js';
import { matchRecordTypes } from './autopilotRecordTypes.js';
import type { AutopilotRunKeeper } from './autopilotRuns.js';
import type { RecordIdRemapper, UnresolvedLookup } from './RecordIdRemapper.js';
import type { AutopilotRunFit, FitHold } from './autopilotFit.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { atInsertDeps, orderWithinGroup, waveGroupsOf } from '../../core/common/insertionOrder.js';
import { LookupPatchSet } from '../../core/common/lookupPatches.js';
import { EMAIL_LOOKUPS_HELD_ONLY, takesLookupsUnchecked } from '../../core/common/lookupsTaken.js';
import { asThePlatformLeft, type AsLeft } from '../../core/common/fillWhereLeft.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { OwnRecords, takenOf, type OwnRecordUpdated } from '../../core/common/ownRecords.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { ChangedBefore } from '../forge/changedBefore.js';
import { lookupsAtObjectsLeftOut } from '../forge/excludedObjects.js';
import { sayNotSent } from './autopilotRunStatus.js';
import { relationLeftOut } from './planEmailRelations.js';
import { INVITES_NOBODY, rowsNotWritten, type RowsLeftOutOfThePlan } from './planPlatformRows.js';
import { ShortOfRows } from '../forge/stages/ShortOfRows.js';
import { RowsNeverRead } from './rowsNeverRead.js';
import { namesAUser } from '../forge/stages/usersInLookups.js';
import { EVENT_RELATION } from '../../core/common/calendarRows.js';
import type { DescribedLookup } from '../../core/metadata/describedLookups.js';
import {
  RecordTypeMapper,
  namesMasterRecordType,
  warnUnmappedRecordType,
  withoutMasterRecordType,
  type RecordTypeInfo,
  type RecordTypeMapping,
} from '../sync/RecordTypeMapper.js';
import { targetRefusalMessage } from '../sync/targetWriteFields.js';
import { isNotFound } from '../forge/ForgeMetadataDiff.js';
import {
  NO_STATUS_CODE,
  existingRecordOf,
  saveErrorDetail,
  type SaveErrorDetail,
  type SaveOutcome,
} from '../../core/common/existingRecordMatch.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  A_USER,
  ACTIVITY_OF_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  FEED_ITEM,
  FLAGS_THE_PLATFORM_LEAVES,
  CONTACT_FIELD,
  PERSON_CONTACT_FIELD,
  RowsLeftToThePlatform,
  STATUS_LIFECYCLES,
  STATUS_NEEDS_CHILDREN,
  TASK,
  accountKindOf,
  draftStartOf,
  existingActivityRelations,
  linkedWithoutSum,
  relationsLeftWithoutFields,
  isPersonAccountRow,
  leftOutForAccountKind,
  lookupsThePlatformFills,
  personContactsOfAccounts,
  statusCategories,
  waitsForItsTask,
  writtenBy,
  type RowsLeftOut,
  type SoqlQuery,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import { FeedPostsOfTheRun, tellOfIn } from '../../core/common/feedPostsOfTheRun.js';
import { OBJECTS_TOLD_OF } from '../../core/common/whatPostsTellOf.js';
import { isHeldByAKey, recordsHeldByKey } from '../../core/common/recordsHeldByKey.js';
import {
  forEachRecord,
  lettingOthersAnswer,
  StoppedBetweenRecords,
  type RecordByRecord,
} from '../../core/common/recordByRecord.js';
import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import {
  StandardAmounts,
  standardAmountsUnreadNotes,
} from '../../core/common/standardPriceAmounts.js';
import {
  EMAIL_RELATION,
  TIED_TO,
  untiedRelations,
  emailRelationUntied,
} from '../../core/common/emailRelations.js';
import {
  EMAIL_TASK_FIELD,
  relationsOfEmails,
  isAWho,
  isTiedTo,
} from '../../core/common/emailTasks.js';
import { EmailTaskLinks } from '../../core/common/emailTaskLinks.js';
import {
  RECORD_TYPE_UNAVAILABLE,
  parseRecordTypeCountsWithMaster,
  recordTypeBlockedMessageWithoutMapping,
  recordTypeBlockedReasonWithoutMapping,
  unavailableRecordTypeUses,
  withRecordTypeNames,
  type RecordTypeAvailability,
  type UnavailableRecordTypeUse,
} from '../../core/metadata/recordTypeAvailability.js';
import {
  RECORD_TYPE_READ_BACK_IDS,
  givenRecordTypeId,
  predictedRecordTypeOf,
  recordTypeGivenOf,
  recordTypeReadBackSoql,
  recordTypesReadBack,
} from '../../core/metadata/recordTypeGiven.js';
import {
  CURRENCY_FIELD,
  CurrencyReplacementTally,
  datedRateOf,
  followParentCurrency,
  parentCurrencyChange,
  readRunCurrencies,
  replaceRowCurrency,
  replacementCurrency,
  type CurrencyChange,
  type RunCurrencies,
} from '../../core/common/recordCurrencies.js';
import {
  settlePriceCurrencies,
  settledPricesOf,
  type PriceCurrencySaid,
} from '../forge/stages/PriceCurrencies.js';
import { logger } from '../../logger.js';
import {
  lockedRowsLine,
  refusedForALock,
  sendLockedRowsAgain,
  waitUnlessStopped,
  withStillLockedNote,
} from '../../core/engine/lockedRows.js';
import { fillingIn } from '../../core/engine/sameSentTwice.js';

/** Local alias matching the autopilot domain name. */
type AnonymizationRule = AutopilotAnonymizationRule;

/**
 * Function to read a page of an object's records from the source org: at most
 * `limit` of them, in the order of their ids, those whose id comes after
 * `afterId` — from the first when it is undefined. See {@link pageSoql}.
 */
export type QueryFn = (
  objectApiName: string,
  afterId: string | undefined,
  limit: number,
) => Promise<Record<string, unknown>[]>;

/** A 15- or 18-character record id, as one goes into a query. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The statement a page of an object's table is read with: every field, in
 * the order of the ids, after the last id the read reached.
 *
 * Paged by `OFFSET`, a read stopped at the two thousandth row: the platform
 * refuses an offset past 2 000 (`NUMBER_OUTSIDE_VALID_RANGE`), and an object of
 * some 2 200 records failed partway. A query locator is not kept either: it
 * lapses after fifteen minutes of a paused run, an org keeps ten at a time for
 * a user while the objects of a wave are read together, and a `FIELDS(ALL)`
 * statement holds no more than 200 rows for one to follow. An id is a key of
 * every table, and the next page starts after it whatever came before.
 */
export function pageSoql(
  objectApiName: string,
  afterId: string | undefined,
  limit: number,
): string {
  const object = sanitizeSoqlObjectName(objectApiName);
  if (afterId !== undefined && !RECORD_ID.test(afterId)) {
    throw new Error(`Not a record id to read after: "${afterId}".`);
  }
  const after = afterId === undefined ? '' : ` WHERE Id > '${afterId}'`;
  return `SELECT FIELDS(ALL) FROM ${object}${after} ORDER BY Id LIMIT ${Math.trunc(limit)}`;
}

/**
 * Rows a page of a plan's read of the record types of a table's first records
 * asks for: the most a page of a read that names its fields answers.
 */
const RECORD_TYPE_PAGE = 2000;

/**
 * The statement a plan reads the record types of a table's first records
 * with, a page at a time, in the order of their ids, after the last id the
 * read reached: the records a run copies of a table cut to its first records
 * by Id, and no other ({@link pageSoql}).
 */
function recordTypePageSoql(
  objectApiName: string,
  afterId: string | undefined,
  limit: number,
): string {
  return pageSoql(objectApiName, afterId, limit).replace(
    /^SELECT FIELDS\(ALL\) /,
    'SELECT Id, RecordTypeId ',
  );
}

/**
 * Function to read records of the source org by id: every field of each, as
 * {@link QueryFn} reads a page. At most {@link IDS_PER_READ} ids a call.
 */
export type QueryByIdsFn = (
  objectApiName: string,
  ids: readonly string[],
) => Promise<Record<string, unknown>[]>;

/**
 * Function to insert records into the target org: one outcome per record, in
 * the order the records were given.
 *
 * Per record, because what the run does next depends on which record it is:
 * a record written or one the target already holds is mapped for its
 * children, a refused one is reported with its code. A result that kept only
 * the ids written and the refusal messages could not say which source record
 * a refusal was about, so a parent the target refused as a duplicate left
 * every child without it.
 */
export type InsertFn = (
  objectApiName: string,
  records: Record<string, unknown>[],
) => Promise<SaveOutcome[]>;

/**
 * Function to update records of the target org: one outcome per record, in
 * order. Given a `condition`, a record modified since is refused alone.
 */
export type UpdateFn = (
  objectApiName: string,
  records: Record<string, unknown>[],
  condition?: WriteCondition,
) => Promise<SaveOutcome[]>;

/**
 * Fatal-crash event. Carries the message the run died with, so a listener that
 * only observes events (and never sees the thrown error) can still report why.
 */
export interface AutopilotExecutionFailedEvent extends AutopilotEvent {
  /** Event type discriminator */
  readonly type: 'execution-failed';
  /** Message the execution died with */
  readonly error: string;
}

/** Events emitted by AutopilotExecutor */
export type AutopilotExecutorEvents = {
  [key: string]: unknown;
  'node-progress': AutopilotNodeProgressEvent;
  'node-completed': AutopilotNodeCompletedEvent;
  'node-failed': AutopilotNodeFailedEvent;
  'wave-completed': AutopilotEvent;
  'execution-started': AutopilotEvent;
  'execution-completed': AutopilotEvent;
  'execution-failed': AutopilotExecutionFailedEvent;
  paused: AutopilotEvent;
  resumed: AutopilotEvent;
};

/** A lookup a run did not send, and on how many records it held a value. */
export interface DefaultedLookup {
  /** The lookup's API name. */
  field: string;
  /** Records that carried a value for it in the source. */
  count: number;
}

/** A lookup a stop left empty, and on how many of the records the run wrote. */
export type LookupLeftByStop = NonNullable<AutopilotStopLeftover['lookups']>[number];

/** What became of one object's records. */
export interface ObjectOutcome {
  /** Records written. */
  written: number;
  /**
   * Records the target already held and named — or that the platform made
   * itself, or owns — linked to for their children and never written.
   */
  linked: number;
  /** Records refused. */
  failed: number;
  /** Why, by status code and fields. */
  refusals: AutopilotRefusal[];
  /**
   * Lookups at objects the run does not copy — a `User`, a queue, metadata —
   * left to the target's default instead of sent with an id from the source,
   * which the target does not hold. `OwnerId` becomes the running user. Only
   * the lookups that held a value are listed.
   */
  leftToDefault?: DefaultedLookup[];
  /**
   * Records read and never sent, by reason: the platform writes them itself
   * and refuses one from a copy — a tracked change — or they cannot go in
   * without one it does, a comment on it. Neither written nor failed.
   */
  leftToThePlatform?: RowsLeftOut[];
  /**
   * Records the run had to write and kept from the target: it was stopped
   * before it reached them, or a read or a call of the object threw, those of
   * a call the org refused whole among them. Neither written nor failed.
   * Absent when there are none.
   */
  notSent?: number;
  /**
   * Set when a read or a write of the object threw part way, what it threw:
   * the object failed, and the counts are those of what went before it.
   */
  threw?: string;
  /**
   * Set when an insert call of the object lost its answer once it was out: the
   * target may hold records of it, counted as failed.
   */
  mayHaveWritten?: true;
  /** Of the failed, the records of such calls, in the target or not. Absent when there are none. */
  unanswered?: number;
  /**
   * Set when the run was stopped: records it wrote without a lookup its
   * second pass would have filled — the record pointed at is in the target,
   * or was in a wave the stop cut short — and never sent that pass. They keep
   * the lookup empty. Absent when there are none.
   */
  lookupsLeftEmpty?: number;
  /**
   * Those lookups by field, each with how many of the records lack it: one
   * record may lack several. Absent when there are none.
   */
  lookupsLeftByField?: LookupLeftByStop[];
  /**
   * Set when the run was stopped: records it wrote at a draft status and
   * never gave back the status they had in the source. They stay drafts.
   * Absent when there are none.
   */
  statusesNotGivenBack?: number;
  /**
   * Set when the run was stopped, on the email node: emails on a case read
   * and held back until the task each names was in, and never sent — the
   * stop came first. Counted in `notSent` too. Absent when there are none.
   */
  heldForTheirTask?: number;
  /**
   * Records written in another currency than they were read in — the target
   * does not hold theirs active — and their amounts converted or not (see
   * `core/common/recordCurrencies.ts`). Absent when there are none.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /**
   * Of the prices, those read in a currency the target does not hold active,
   * and how each went: left out for the source's own price of the same
   * product and book in the currency written, and linked to its copy, or
   * written in it. Absent when there are none.
   */
  pricesSettled?: PriceCurrencySettled[];
  /**
   * Of the order products written, those that went without the list price
   * read, and take the amount of the price they point to. Absent when none.
   */
  listPricesLeftOut?: number;
  /**
   * Of the prices written, those that use the standard price and went in at the
   * amount the target holds it at, not the one read. Absent when none.
   */
  pricesAtStandard?: number;
  /**
   * The picklist values the records written did not go in with as read — the
   * target's lists do not take them, or the record type a record goes in with
   * does not — per field, with how many records and what they went in with
   * instead, as a clone's result says them. Absent when there are none.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /**
   * Of the contacts, those of person accounts, never sent: the platform wrote
   * each with its account, and the run linked to that one. Counted among
   * `linked`. Absent when there are none.
   */
  withTheirPersonAccount?: number;
  /**
   * Of the tasks linked, those of the run's emails, which the platform writes
   * itself with the email, or as it ties it to its contacts. Absent when none.
   */
  withTheirEmail?: number;
  /**
   * Of the posts of a feed linked, those the platform adds itself for a record
   * created and for an email. Absent when none.
   */
  withWhatTheyTellOf?: number;
  /** The posts sent as read, the platform's not having been looked up. Absent when none. */
  postsNotLookedUp?: FeedPostsNotLookedUp;
  /** The posts sent as read, as which email or record each tells of could not be told. Absent when none. */
  postsNotTied?: number;
  /**
   * The records the run created without a record type into a target whose
   * object has one besides Master — on Master in the source, or with a field
   * the run does not write — and the type the target gave them: what the
   * describe of the user the run writes as says, and what the first of them
   * were read back holding once the last write was through. Absent when
   * there is nothing to say.
   */
  recordTypeGiven?: RecordTypeGiven;
  /**
   * Of a plan fitted to the target's storage: records kept by the fit that,
   * read by the run, name a record it cut — the source moved between the two
   * — and stayed out with it (`CUT_WITH_PARENT`). Neither written nor refused:
   * they cost the run nothing it set out to do. Absent when there are none.
   */
  cutSinceFit?: number;
  /**
   * Records the target refused because it could not lock a record their
   * write needed (`UNABLE_TO_LOCK_ROW`), sent again — up to three times,
   * after a wait that doubles each time — and how many of them it then
   * took. Those it refused still are among `refusals`, their message saying
   * how many times they went. Absent when none was sent again.
   */
  sentAgainForALock?: SentAgainForALock;
  /**
   * Of the records written, those that went in without an email address the
   * target takes for none, as read, which it had refused them for: one made
   * unreachable is said with the contact points. Absent when there are none.
   */
  writtenWithoutFields?: WrittenWithoutFields;
  /**
   * Of the relations of contacts with accounts, those linked to the one the
   * platform makes of a contact with its own account, and what an update gave
   * them of the source's (see `autopilotDirectRelations.ts`). Counted among
   * `linked`. Absent when there are none.
   */
  directRelations?: DirectRelationsSaid;
  /**
   * Of the relations of events linked to the ones the platform wrote with
   * them, the fields some went without: an invitation, its answer. Counted
   * among `linked`. Absent when each was given all of it.
   */
  linkedWithout?: LinkedWithoutField[];
}

/**
 * The lookups a record was written without — the record they point at came
 * later in its wave — filled once it was in.
 */
export interface LookupOutcome {
  /** Records whose lookups were filled. */
  filled: number;
  /**
   * Why the others were not: those records keep the lookups empty. An entry's
   * `fields` are those lookups, not what the target named: an update is one
   * per record and a refusal leaves everything it carried empty, and most
   * refusals name no field at all.
   */
  refusals: AutopilotRefusal[];
  /**
   * Records left with a lookup empty, each counted once whatever it owed and
   * however many reasons the target gave. Absent when there are none.
   */
  leftEmpty?: number;
}

/** The statuses set aside for records born a draft, as the end of the run applied them. */
export interface StatusOutcome {
  /** Records given back the status they had in the source. */
  applied: number;
  /** Why the others were not: those records stay in the target as drafts. */
  refusals: AutopilotRefusal[];
  /**
   * Records left drafts, each counted once however many reasons the target
   * gave: `refusals` counts a record under each. Absent when there are none.
   */
  leftDraft?: number;
  /**
   * Of `applied`, the orders short of products they have in the source, which
   * did not go in: the target asks for one, and takes the status without the
   * others. Absent when there are none.
   */
  givenShort?: StatusesGivenShort;
}

/** Execution result summary */
/** How a run writes, beside its plan. */
export interface AutopilotRunOptions {
  /**
   * Write the emails and phone numbers of the records as the source holds
   * them. Absent or false — the default — every record has them neutralized
   * first, as a Forge run's are: each address under `.invalid`, each phone
   * number a fictional one.
   */
  keepContactPoints?: boolean;
  /**
   * The lease of the target's automation mute its caller took just before
   * the run's first write: how many permission sets it assigned the user the
   * run writes as, and how to give it back.
   *
   * A lease that assigned any has the record types of the plan's objects read
   * again before the first write (`describeRecordTypesAgain`): a set may open
   * a record type to that user, and what a record created without one gets
   * changes with it. The run gives the lease back once its last write is
   * through, before it reads back the record types the target gave: the
   * bypass held no longer than the writes. Its caller gives it back as ever,
   * however the run ends; given back twice, a lease answers the same.
   */
  lease?: ForgeWriteGateAnswer['lease'];
  /**
   * What a plan fitted to the target's storage holds its records to as they
   * are read: see {@link ObjectOutcome.cutSinceFit}. Absent for any other plan.
   */
  fit?: AutopilotRunFit;
  /**
   * The source's describes of the plan's objects, as its scan read them: what
   * tells the encrypted fields its user may read masked (`FieldsReadMasked`)
   * and, under the framework `every_personal_field`, the texts of one line it
   * reads for the personal data they hold (`OneLineTexts`). A run of that
   * framework is refused without them.
   */
  sourceDescribes?: SourceDescribes;
  /**
   * The source's fields of an object its scan did not describe, for the same
   * run: the people its records point at and its plan leaves out. Without it,
   * the run says whose names it could not read.
   */
  describeSource?: OneLineTextsRun['describeSource'];
  /**
   * The smaller calls the run may make once the target's automation refuses
   * a call for a Salesforce limit (`splitAllowanceAnswerOf`): half of what
   * the target's daily API requests leave past what its gate counted. Absent
   * when the gate could not read them: the most a run allows itself.
   */
  splitAllowance?: number;
  /**
   * The rows the plan counts apart, off its records to write: the relations of
   * emails of the `lists` of addresses its emails go in without, those
   * `tiedToNobody`, and what it leaves to the platform. A run that ends short
   * gives none of them as kept from the target. Absent, none is.
   */
  leftOutOfThePlan?: Pick<
    RowsLeftOutOfThePlan,
    'count' | 'lists' | 'tiedToNobody' | 'ofThePlatform'
  >;
  /**
   * Keeps what the run creates, each call told to it (`AutopilotRunKeeper`):
   * what the next run between the two orgs is told of. Absent, none is kept.
   */
  kept?: Pick<AutopilotRunKeeper, 'insert' | 'update'> &
    Partial<Pick<AutopilotRunKeeper, 'changedBefore'>>;
}

export interface ExecutionResult {
  /** Total successfully inserted records */
  totalSuccess: number;
  /** Total failed records */
  totalFailure: number;
  /**
   * Set when an insert call lost its answer once it was out: the target may
   * hold its records, counted as failed.
   */
  mayHaveWritten?: true;
  /** Total skipped records */
  totalSkipped: number;
  /**
   * Records the target already held, linked to instead of written. Neither
   * written nor failed.
   */
  totalLinked?: number;
  /** Total elapsed time in milliseconds */
  elapsedMs: number;
  /**
   * The API requests of the run as its objects count them: the pages read, the
   * reads that settle a record against the target, and every call that wrote,
   * those sent again smaller among them, the updates after the waves too.
   */
  apiCallsUsed?: number;
  /** Objects that completed successfully */
  completedObjects: string[];
  /** Objects that failed */
  failedObjects: string[];
  /** Objects that were skipped */
  skippedObjects: string[];
  /**
   * Set when the run was stopped (its signal aborted) before it was through:
   * it wrote no batch after the one in flight, and none of the passes that
   * follow the waves. Absent when the stop kept nothing from it.
   */
  stopped?: boolean;
  /**
   * The objects the stop cut short or kept from the target whole, each with
   * what it wrote and what it never sent in {@link objectOutcomes}. Neither
   * completed nor failed. Those a run that died never reached, too
   * ({@link fatalError}).
   */
  stoppedObjects?: string[];
  /**
   * The records of the plan a stop, what the run died with, or what cut an
   * object short kept from the target, over every object: neither written,
   * refused, skipped nor linked. Absent when there are none.
   */
  totalNotSent?: number;
  /**
   * First error per failed object, keyed by API name — `STATUS_CODE: message`
   * whenever the target gave a code. The aggregate counters cannot carry it,
   * and it is what the UI shows on the failed node.
   */
  nodeErrors?: Record<string, string>;
  /** What became of each object's records, keyed by API name. */
  objectOutcomes?: Record<string, ObjectOutcome>;
  /**
   * What the run did with the emails and phone numbers of the records it
   * wrote: neutralized them, field by field, unless it was told to keep them
   * ({@link AutopilotRunOptions.keepContactPoints}).
   */
  contactPoints?: ForgeContactPointsReport;
  /**
   * What someone set in the records of the run once they were in, where the
   * run was to give a lookup, a status or a field of the source's, by field:
   * it left them. Absent when nobody did.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  /**
   * Under the framework `every_personal_field`, the texts of one line the run
   * read for the personal data they hold, by object and field, as a clone says
   * them. Absent when it read none.
   */
  shortTexts?: ForgeFieldsAnonymized[];
  /** And the keys it wrote as read that hold personal data. Absent when none did. */
  heldInKeys?: HeldInKeys;
  /** And those it cut to the length their field takes. Absent when it cut none. */
  textsCut?: TextsCut;
  /**
   * The encrypted fields its user reads masked, left out of every record
   * rather than copied as masks. Absent when it left none.
   */
  encryptedFieldsLeftOut?: ForgeFieldsLeftOut[];
  /**
   * Under the same framework, the names of the run's other records it read
   * them for: how many, and the objects whose names it could not read, which
   * makes it partial. Absent when it held no name and missed none.
   */
  namesInTexts?: NamesInTexts;
  /**
   * Per object and kind of write, what a Salesforce limit of the target's
   * automation cost the run in smaller calls, in the order it first refused
   * one. Absent when no limit refused a call.
   */
  smallerCalls?: FrozenSmallerCalls[];
  /** The statuses applied once the children were in, per object born a draft. */
  statuses?: Record<string, StatusOutcome>;
  /** The lookups filled once the records they point at were in, per object. */
  lookups?: Record<string, LookupOutcome>;
  /** Records of a fitted plan that stayed out with a record the fit cut: see `ObjectOutcome`. */
  cutSinceFit?: number;
  /**
   * Message the run died with once it had written: the counters above say
   * what is in the target, and the run is a failure whatever they say. One
   * that died before its first record went in throws instead.
   */
  fatalError?: string;
}

/** Dependencies for the executor */
export interface AutopilotExecutorDeps extends Pick<PicklistReads, 'recordTypePicklists'> {
  /** Function to query records from source org */
  query: QueryFn;
  /**
   * Function to read records of the source org by id: how a plan reads the
   * parents its selected objects reference (`execute`'s `parentIds`). A plan
   * that holds such parents is refused without it, rather than reading their
   * whole tables.
   */
  queryByIds?: QueryByIdsFn;
  /** Function to insert records into target org */
  insert: InsertFn;
  /** Anonymizer for PII fields */
  anonymizer: SmartAnonymizer;
  /** ID remapper for lookup fields */
  remapper: RecordIdRemapper;
  /** Batch size for queries and inserts (default: 200) */
  batchSize?: number;
  /**
   * The fields the TARGET org will accept on a write, per object.
   *
   * Without it a run sends every field it read. `SELECT FIELDS(ALL)` returns
   * the audit fields, the compound address fields and every formula and
   * roll-up an object carries, and Salesforce refuses the whole record:
   * "Unable to create/update fields: LastModifiedDate, CreatedById,
   * BillingAddress, …". Run for real between two orgs, that was all one
   * hundred and twenty-six records of a two-object run — every object, none
   * written.
   *
   * Asked of the target and not the source, which is also what catches a
   * field the source has and the target does not: a `Quote` was refused for
   * "No such column" on a custom field never deployed there.
   *
   * Optional, so a caller that cannot describe keeps the previous behaviour.
   */
  describeCreateableFields?: (objectApiName: string) => Promise<ReadonlySet<string>>;
  /**
   * The object's fields in the TARGET org, with their type and length, from
   * the same describe: the email and phone fields, and the texts named for
   * either, whose values the run neutralizes before it writes them
   * (`ContactPointNeutralizer`). Without it, nothing is neutralized.
   */
  describeFields?: (objectApiName: string) => Promise<readonly FieldInfo[]>;
  /**
   * The object's fields no update can set in the TARGET org, from the same
   * describe: a flag given back to a relation the run linked to, and the
   * invitee's answer that goes with it, are sent only where an update can set
   * them (`giveLinkedRelationsTheirFlags`). Without it the target says
   * whether it takes the update.
   */
  describeFieldsFixedAtInsert?: (objectApiName: string) => Promise<ReadonlySet<string>>;
  /**
   * Waits out the delay before the records the target refused for a lock
   * are sent again. Absent, a timer the run's stop cuts short.
   */
  wait?: (ms: number) => Promise<void>;
  /**
   * The object's record types in the TARGET org, as the running user sees
   * them — read from the describe `describeCreateableFields` already made.
   * Optional, like the count below: without both, record types are left to
   * the platform.
   */
  describeRecordTypes?: (objectApiName: string) => Promise<readonly RecordTypeAvailability[]>;
  /**
   * The same, read again from the TARGET rather than from what the run
   * holds: asked of the plan's objects once the mute's lease assigned a
   * permission set, which may have opened record types to the user the run
   * writes as. Absent, such a run says what the describe it holds gives a
   * record created without a record type, and reads back what the target
   * gave all the same.
   */
  describeRecordTypesAgain?: (objectApiName: string) => Promise<readonly RecordTypeAvailability[]>;
  /**
   * How many SOURCE records carry each `RecordTypeId`, those on Master under
   * `null` (`parseRecordTypeCountsWithMaster`). The run reads an object a
   * page at a time, so this count is how it knows, before the first page,
   * which of the types the running user cannot use its records carry: the
   * records on those are held back. Asked by a run only when the target has
   * such a type; by a plan (`recordTypesGivenOf`), when it has one besides
   * Master, to say how many records go in on the type the target gives.
   */
  countRecordTypes?: (objectApiName: string) => Promise<ReadonlyMap<string | null, number>>;
  /**
   * The object's key prefix in the TARGET org. An id a refusal names is
   * linked to only when it carries it: a unique index is per object, so an id
   * of anything else is not the record. Without it an id is checked for its
   * form alone.
   */
  describeKeyPrefix?: (objectApiName: string) => Promise<string | null | undefined>;
  /**
   * The object's lookups in the TARGET org, from the same describe: what each
   * may point at, and whether it may be set on create and on update.
   *
   * What it answers decides three things. A lookup whose every target is an
   * object the run does not copy is left to the target's default rather than
   * sent with an id of the source. A lookup the second pass cannot set —
   * createable but not updateable — has to be right at insert, so the object
   * it points at is written first. And the second pass fills only what an
   * update can set. Without it, lookups are sent as the remapper leaves them.
   */
  describeLookups?: (objectApiName: string) => Promise<readonly DescribedLookup[]>;
  /**
   * The object's currency fields in the TARGET org, from the same describe,
   * with the decimals each keeps: what a record's amounts are converted in
   * when its currency is one the target does not hold active. Without it the
   * currency is replaced and no amount converted.
   */
  describeCurrencyFields?: (
    objectApiName: string,
  ) => Promise<ReadonlyMap<string, number | undefined>>;
  /**
   * SOQL against the SOURCE org — the standard price book's id there, and its
   * currencies, which a record's amounts are converted at.
   */
  querySource?: SoqlQuery;
  /**
   * SOQL against the TARGET org: its standard price book, the relations the
   * platform made itself, the statuses a lifecycle object may start with,
   * and a duplicate a refusal does not name. Without it none of those is
   * asked, and each such record is written — or refused — like any other.
   */
  queryTarget?: SoqlQuery;
  /**
   * The id of the user the run writes to the TARGET org as, in whose currency
   * a price sent with none goes in. Without it such a price follows the
   * standard price of its product only where that one has a single currency.
   */
  runningUser?: () => Promise<string | undefined>;
  /**
   * Each org's Tooling API, which reads its currency settings: whether
   * advanced currency management is on, whatever the user may do with
   * currencies (`readRunCurrencies`). Without them only the user's access to
   * dated rates is asked, and a line says when that left the rates
   * unconfirmed. The target's also reads the validation rules that refuse a
   * record without naming one of its fields (`RefusingRules`), and
   * `queryTarget` whether the target holds one like it.
   */
  toolingSource?: SoqlQuery;
  toolingTarget?: SoqlQuery;
  /**
   * Update records of the target — the statuses a record could not be born
   * with. Without it a record is inserted with the status it has, and the
   * platform says whether it takes it.
   */
  update?: UpdateFn;
  /**
   * The target's clock: what an update held to a date is dated by, so that
   * nothing someone writes meanwhile is written over.
   */
  serverTime?: () => Promise<string>;
}

/** Standing in for a refusal the platform gave no reason for. */
const NO_REASON_DETAIL: SaveErrorDetail = {
  statusCode: NO_STATUS_CODE,
  message: 'Refused without a reason',
  fields: [],
};

/** The code of a record held back because a record it names was refused in the run. */
export const PARENT_REFUSED = 'PARENT_REFUSED';

/**
 * The code of a record held back because a record it names is of an object
 * the plan holds and the run did not write: the user skipped it, or its write
 * failed.
 */
export const PARENT_NOT_WRITTEN = 'PARENT_NOT_WRITTEN';

/**
 * Why a record of a fitted plan stayed out: a lookup that holds it names a
 * record the fit cut, which the fit did not see it name.
 */
export const CUT_WITH_PARENT = 'CUT_WITH_PARENT';

/**
 * The code of a lookup a written record keeps empty because the record it
 * names is not among those the run read: past the first records of a table
 * cut short, past the depth a plan read its parents to, or gone from the
 * source.
 */
export const PARENT_OUTSIDE_RUN = 'PARENT_OUTSIDE_RUN';

/**
 * Why a lookup at a record outside what the run read stays empty, and what
 * takes that record in: said by what the plan made of the parent's object.
 * A plan with no scope says the fact alone.
 */
function outsideTheRunSaid(
  parent: string,
  field: string,
  scope: AutopilotPlanScope | undefined,
): string {
  const fact =
    `the ${parent} record its ${field} names is not among the ${parent} records this run ` +
    `read, and this record keeps its ${field} empty`;
  if (!scope) return `${fact}.`;
  const selected = scope.selected.includes(parent as ApiName);
  const cut = scope.cutShort?.find((entry) => entry.objectApiName === parent);
  if (selected && cut) {
    return (
      `${fact}: the run copied the first ${cut.copied} ${parent} records by Id; copy more of them ` +
      'per object to take it in.'
    );
  }
  if (selected) {
    return (
      `${fact}: the source no longer holds it, took it in after the run read ${parent}, or ` +
      'hides it from the user it is read as.'
    );
  }
  return (
    `${fact}: the plan reads by id only the ${parent} records named by those it copies, within ` +
    'its depth, as the source held them then; plan again, with a greater depth if the depth ' +
    'left it out.'
  );
}

/**
 * The code of a lookup a written record keeps empty because the record it
 * names reached the target after it, and the run cannot set the lookup on a
 * record that exists: the target lets the user the run writes as set it on a
 * new record only, or the run sets no lookup after an insert.
 */
export const PARENT_WRITTEN_AFTER = 'PARENT_WRITTEN_AFTER';

/** Why the second pass cannot set a lookup a record went in without. */
type Unsettable = 'notUpdateable' | 'noUpdate';

/** How the reason a lookup cannot be set after the insert is said. */
const UNSETTABLE_SAID: Readonly<Record<Unsettable, (field: string) => string>> = {
  notUpdateable: (field) =>
    `the target lets the user the run writes as set ${field} on a new record only`,
  noUpdate: () => 'this run sets no lookup once a record is in',
};

/**
 * What a plan says, before the run, of a lookup the run will keep empty
 * because the record it names is past the first `copied` records by Id it
 * copies of `parent`, a selected object cut short: what the run then says
 * under `PARENT_OUTSIDE_RUN` ({@link outsideTheRunSaid}), and what takes the
 * record in. Nothing is copied yet: said of what the run copies.
 */
export function outsideTheCutForeseen(parent: string, field: string, copied: number): string {
  return (
    `${pastTheCutSaid(parent, field, copied)}: written, this record keeps its ${field} empty; ` +
    'copy more of them per object to take it in.'
  );
}

/**
 * The same of a lookup the record cannot be written without: nothing is left
 * empty, the target refuses the record.
 */
export function refusedPastTheCutForeseen(parent: string, field: string, copied: number): string {
  return (
    `${pastTheCutSaid(parent, field, copied)}, and the target refuses this record without its ` +
    `${field}; copy more of them per object to take it in.`
  );
}

function pastTheCutSaid(parent: string, field: string, copied: number): string {
  return (
    `the ${parent} record its ${field} names is not among the first ${copied} ${parent} ` +
    'records by Id the run copies'
  );
}

/** Why the run did not write an object of its plan: what a record naming one is held back for. */
type NotWrittenReason = 'skipped' | 'failed';

/** How the reason a parent's object was not written is said, its name given. */
const NOT_WRITTEN_SAID: Readonly<Record<NotWrittenReason, (parent: string) => string>> = {
  skipped: (parent) => `${parent} was skipped in this run`,
  failed: (parent) => `the run's write of ${parent} failed`,
};

/**
 * The code of a person account's contact held back because its account is not
 * in the target: the platform writes the contact with the account.
 */
export const PERSON_ACCOUNT_NOT_WRITTEN = 'PERSON_ACCOUNT_NOT_WRITTEN';

/**
 * The code of a person account's contact held back because the contact the
 * platform wrote with its account could not be looked up.
 */
export const PERSON_CONTACT_NOT_LOOKED_UP = 'PERSON_CONTACT_NOT_LOOKED_UP';

/** The target's person account record types, as Forge and Sync read them. */
const PERSON_TYPES_SOQL = `SELECT Id FROM RecordType WHERE SobjectType = '${ACCOUNT}' AND IsPersonType = true`;

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * Counts the reasons records were refused, by status code and fields. A
 * record refused for two reasons is counted under both.
 */
class RefusalTally {
  private readonly byReason = new Map<string, AutopilotRefusal>();

  /** Count one record's errors. */
  add(details: readonly SaveErrorDetail[]): void {
    const seen = new Set<string>();
    for (const detail of details) {
      const key = `${detail.statusCode}\u0000${detail.fields.join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const known = this.byReason.get(key);
      this.byReason.set(
        key,
        known
          ? { ...known, count: known.count + 1 }
          : {
              statusCode: detail.statusCode,
              fields: [...detail.fields],
              count: 1,
              message: detail.message,
            },
      );
    }
  }

  /** Count a reason that already knows how many records it covers. */
  addCounted(refusal: AutopilotRefusal): void {
    const key = `${refusal.statusCode}\u0000${refusal.fields.join(',')}`;
    const known = this.byReason.get(key);
    this.byReason.set(key, known ? { ...known, count: known.count + refusal.count } : refusal);
  }

  /** The reasons, the most frequent first. */
  list(): AutopilotRefusal[] {
    return [...this.byReason.values()].sort((a, b) => b.count - a.count);
  }
}

/** One object's running totals while its records are written. */
interface ObjectState {
  written: number;
  linked: number;
  failed: number;
  /** `STATUS_CODE: message`, one per refused record. */
  errors: string[];
  refusals: RefusalTally;
  apiCallsUsed: number;
  /** Lookups left to the target's default → records that held a value. */
  defaulted: Map<string, number>;
  /** Records the stop kept from the target, once the run was stopped, or what the object threw. */
  notSent?: number;
  /** And those of a batch the stop cut between two of its calls. */
  notSentOfABatch: number;
  /** The emails read that wait for the task each names, to go in after it. */
  waiting: number;
  /** Records that stayed out with a record the fit cut. */
  cutSinceFit: number;
  /**
   * The record types of the object the running user cannot use in the
   * target, by the first fifteen characters of their id there: a record
   * carrying one is held back alone, before its write.
   */
  closedRecordTypes?: ReadonlyMap<string, UnavailableRecordTypeUse>;
  /**
   * Of those, the ones records were held back for, by their id in the
   * target, each counting the records it held: one refusal per record type,
   * where the tally would merge them under their one code and field.
   */
  heldForRecordType: Map<string, UnavailableRecordTypeUse>;
  /** Records refused for a lock and sent again, and those of them written. */
  sentAgainForALock: SentAgainForALock;
  /** See `ObjectOutcome.writtenWithoutFields`. */
  writtenWithoutFields?: WrittenWithoutFields;
  /** The relations linked to the platform's, and what they were given. */
  directRelations?: DirectRelationsSaid;
  /** See `ObjectOutcome.linkedWithout`. */
  linkedWithout?: LinkedWithoutField[];
}

/** Whether a restricted picklist refused the value of a field. */
function isOfAList({ refusedBy }: FieldToLeaveOut): boolean {
  return refusedBy === 'restricted-picklist';
}

/**
 * A record still refused for a lock after its last send, its refusal saying
 * how many times it went: the message the object's refusals show, and the
 * error its node names.
 */
function stillLocked(outcome: SaveOutcome, times: number): SaveOutcome {
  const [error, ...errors] = outcome.errors;
  const [detail, ...details] = outcome.errorDetails ?? [];
  return {
    ...outcome,
    ...(error === undefined ? {} : { errors: [withStillLockedNote(error, times), ...errors] }),
    ...(detail === undefined
      ? {}
      : {
          errorDetails: [
            { ...detail, message: withStillLockedNote(detail.message, times) },
            ...details,
          ],
        }),
  };
}

/** An object's totals before any of its records is written. */
function emptyObjectState(): ObjectState {
  return {
    written: 0,
    linked: 0,
    failed: 0,
    errors: [],
    refusals: new RefusalTally(),
    apiCallsUsed: 0,
    defaulted: new Map(),
    notSentOfABatch: 0,
    waiting: 0,
    cutSinceFit: 0,
    heldForRecordType: new Map(),
    sentAgainForALock: { rows: 0, written: 0, stillLocked: 0 },
  };
}

/** What the records held back for one record type the running user cannot use come to. */
function recordTypeRefusal(use: UnavailableRecordTypeUse): AutopilotRefusal {
  return {
    statusCode: RECORD_TYPE_UNAVAILABLE,
    fields: ['RecordTypeId'],
    count: use.recordCount,
    // Autopilot maps no record type: its reason offers no mapping.
    message: recordTypeBlockedReasonWithoutMapping(use),
  };
}

/**
 * What the target gives a record of one object created without a record
 * type, as the run holds it: the object's types, named, and the one the
 * describe of the user the run writes as says it gives, absent for Master.
 */
interface GivenRule {
  types: readonly RecordTypeAvailability[];
  predicted?: RecordTypeNamed & { basis: RecordTypeGivenBasis };
}

/**
 * The records of one object the run created without a record type, as their
 * writes answered: see `ObjectOutcome.recordTypeGiven`.
 */
interface RecordTypeTally extends GivenRule {
  rows: number;
  why: Partial<Record<WithoutRecordTypeWhy, number>>;
  /** The first records created, by their id in the target: those the read back asks about. */
  ids: string[];
  readBack?: RecordTypeGiven['readBack'];
}

/** What a tally says, as an object's outcome carries it. */
function recordTypeGivenOfTally(objectApiName: string, tally: RecordTypeTally): RecordTypeGiven {
  return {
    objectApiName,
    rows: tally.rows,
    why: { ...tally.why },
    ...(tally.predicted ? { predicted: tally.predicted } : {}),
    ...(tally.readBack ? { readBack: tally.readBack } : {}),
  };
}

/**
 * Of a count of an object's records per record type, those on Master: no
 * record type, or Master's own id as a source may hold it.
 */
function onMasterOf(counts: ReadonlyMap<string | null, number>): number {
  let onMaster = 0;
  for (const [id, n] of counts) if (namesMasterRecordType(id)) onMaster += n;
  return onMaster;
}

/** {@link AutopilotRunFit} as a page of records is held to it. */
interface FitHeldTo {
  /** Of each object, the lookups that hold its records to a fitted object. */
  holds: ReadonlyMap<string, readonly FitHold[]>;
  /** Of each fitted object, the first fifteen characters of the ids kept. */
  kept: ReadonlyMap<string, ReadonlySet<string>>;
  /** The records that stayed out so far, by the same fifteen characters, each with its object. */
  stayedOut: Map<string, string>;
}

/** What a run of a fitted plan starts from. */
function fitHeldToOf(fit: AutopilotRunFit): FitHeldTo {
  const holds = new Map<string, FitHold[]>();
  for (const hold of fit.holds) {
    holds.set(hold.objectApiName, [...(holds.get(hold.objectApiName) ?? []), hold]);
  }
  return {
    holds,
    kept: new Map([...fit.kept].map(([name, ids]) => [name, new Set(ids.map(idKey))])),
    stayedOut: new Map(),
  };
}

/** Result of executing a single object */
interface ObjectResult {
  success: number;
  linked: number;
  failure: number;
  errors: string[];
  refusals: AutopilotRefusal[];
  apiCallsUsed: number;
  elapsedMs: number;
  leftToDefault: DefaultedLookup[];
  /** Set when the stop, or what it threw, cut the object short: the records it never sent. */
  notSent?: number;
  cutSinceFit: number;
  /**
   * Set when a read or a write of the object threw part way: what it threw.
   * The counts are those of what went before it, in the target and mapped.
   */
  threw?: string;
  /** See `ObjectOutcome.sentAgainForALock`. */
  sentAgainForALock: SentAgainForALock;
  /** See `ObjectOutcome.writtenWithoutFields`. */
  writtenWithoutFields?: WrittenWithoutFields;
  /** See `ObjectOutcome.directRelations`. */
  directRelations?: DirectRelationsSaid;
  /** See `ObjectOutcome.linkedWithout`. */
  linkedWithout?: LinkedWithoutField[];
}

/** A lookup a written record went in without, owed until the record it points at is in. */
interface OwedLookup {
  objectApiName: string;
  /** Target id of the record written without it. */
  recordId: string;
  fieldApiName: string;
  /** Source id of the record it points at. */
  sourceId: string;
  /** The objects that record may belong to. */
  parents: readonly ApiName[];
  /**
   * Set when the second pass cannot set it: kept owed to the end of the run,
   * which says why the record keeps it empty.
   */
  unsettable?: Unsettable;
}

/** A status a record could not be born with, to apply once its children are in. */
interface DeferredStatus {
  objectApiName: string;
  /** Target id of the record written. */
  id: string;
  /** Source id of the record read. */
  sourceId: string;
  status: string;
  /** The status it went in with. */
  draft: string;
}

/**
 * Executes an autopilot plan wave by wave.
 * Emits real-time progress events for the UI.
 * Supports pause/resume/skip operations.
 */
export class AutopilotExecutor extends TypedEventEmitter<AutopilotExecutorEvents> {
  private readonly deps: AutopilotExecutorDeps;
  private readonly batchSize: number;
  /** The validation rules of the target that refuse the run's records, read when one does. */
  private readonly refusingRules: RefusingRules;
  private paused = false;
  private pausePromise: Promise<void> | null = null;
  private pauseResolve: (() => void) | null = null;
  private skippedObjects = new Set<string>();
  /** The run's stop, when its caller gave one. */
  private signal: AbortSignal | undefined;
  /**
   * The objects an insert call of which lost its answer once it was out
   * (`mayHaveWritten`): what the last such call threw, its rows, and those of
   * them all.
   */
  private readonly lostInserts = new Map<
    string,
    { thrown: unknown; rows: number; inAll: number }
  >();
  /** What sends the run's writes, in smaller calls where a limit of the target asks for them. */
  private calls = new AutopilotCalls();
  /** The contacts the run created: what their direct relations hold is the platform's alone. */
  private readonly contactsCreated = new ContactsCreated();
  /** The target's clock, asked once by a run that updates what is in the target. */
  private readonly targetClock: OrgClock;
  /** What the run gives its own records once they are in, and what someone typed in them since; absent where it asks its target nothing. */
  private readonly own?: OwnRecords;
  /** The updates sent after the waves' inserts, and what is read before each, which no object's own count holds. */
  private updateCalls = 0;
  /** What neutralizes the run's emails and phone numbers; absent when it keeps them. */
  private contactPoints: ContactPointNeutralizer | undefined;
  /** What leaves out of the records the picklist values the target does not take. */
  private readonly picklists: AutopilotPicklists;

  /** What tells a record the target refused as a duplicate of its own from one of another person's. */
  private readonly duplicatesOfOthers = new DuplicatesOfOthers();
  /** What reads the run's texts of one line; absent unless it anonymizes every personal field. */
  private oneLineTexts: OneLineTexts | undefined;
  /** What leaves out the encrypted fields read masked; absent when nothing tells them. */
  private readMasked: FieldsReadMasked | undefined;
  /** One describe of the target per object, kept for the run. */
  private readonly creatableByObject = new Map<string, ReadonlySet<string> | null>();
  /** Why an object whose fields the target did not say is refused, by object. */
  private readonly undescribed = new Map<string, string>();
  /** Both orgs' currencies, read the first time a record carries one; nothing when either holds one. */
  private currencies: Promise<RunCurrencies | undefined> | undefined;
  /** The records written in another currency than they were read in, by object. */
  private readonly currencyChanges = new CurrencyReplacementTally();
  /** The prices read in another currency than they go in, and how each went, by object. */
  private readonly pricesSettled = new Map<string, PriceCurrencySettled[]>();
  /** The prices the run wrote, which its orders' lines take their list price by. */
  private readonly prices = new PricesOfTheRun();
  /**
   * The currency change of each record the target took in another currency,
   * by its id in the target: what the records whose currency is their
   * parent's take with them — an opportunity's products, its own. By the
   * target's id, as their lookups name the parent once remapped.
   */
  private readonly currencyChangesByWrittenId = new Map<string, CurrencyChange>();
  /** The target's key prefix per object, kept for the run. */
  private readonly keyPrefixByObject = new Map<string, Promise<string | null | undefined>>();
  /** A lifecycle object's statuses in the target, kept for the run. */
  private readonly lifecycleByObject = new Map<string, Promise<StatusCategories | undefined>>();
  /** The standard price book's id in each org, when both said. */
  private standardPricebook: { source: string; target: string } | undefined;
  /** Statuses set aside at insert, applied once the last wave is in. */
  private readonly deferredStatuses: DeferredStatus[] = [];
  /** Counts the products an order lacks when it is given its status: see `ShortOfRows`. */
  private readonly shortOfRows = new ShortOfRows((sourceId) =>
    Object.entries(STATUS_NEEDS_CHILDREN)
      .flatMap(([parent, child]) => [parent, child.object])
      .map((name) => this.deps.remapper.getTargetId(name, sourceId))
      .find((id) => id !== undefined),
  );
  /** Counts, of those products, the ones the run never read: see `RowsNeverRead`. */
  private readonly neverRead = new RowsNeverRead(this.shortOfRows);
  /** The target's lookups per object, kept for the run. */
  private readonly lookupsByObject = new Map<string, Promise<readonly DescribedLookup[] | null>>();
  /** Source record type → target record type, when both orgs said. */
  private recordTypeMappings: RecordTypeMapping[] | undefined;
  /**
   * The target's record types of the plan's objects, with their namespace:
   * what names, by its id, one the describe says the running user may not use.
   */
  private targetRecordTypes: RecordTypeInfo[] = [];
  /** The objects of the plan: the only ones whose records the run writes. */
  private planned: ReadonlySet<string> = new Set();
  /**
   * The objects of the plan read by id, and the ids: the parents the selected
   * objects reference. Every other object is read whole.
   */
  private parentIds: ReadonlyMap<string, readonly string[]> = new Map();
  /** Lookups written empty, filled at the end of their wave. */
  private readonly owedLookups: OwedLookup[] = [];
  /** The objects a stop cut short or kept from the target: see `countWhatTheStopLeft`. */
  private stoppedBefore: ReadonlySet<string> = new Set();
  /** Source record types the target has no match for, reported once each. */
  private readonly unmappedRecordTypes = new Set<string>();
  /** The records read and left to the platform, kept for the run: what hangs from them goes too. */
  private readonly leftToThePlatform = new RowsLeftToThePlatform(undefined, INVITES_NOBODY);
  /** What the plan counts apart, and per object how many of them the run has yet to read. */
  private leftOutOfThePlan: AutopilotRunOptions['leftOutOfThePlan'];
  private yetToLeaveOut = new Map<string, number>();
  /** The run's emails and their tasks, which Salesforce writes itself: see `emailTaskLinks.ts`. */
  private readonly emailTasks = new EmailTaskLinks();
  /**
   * The emails on a case read and held back until the task node has had its
   * turn: each names its task, which has no id in the target before. See
   * `waitsForItsTask`.
   */
  private readonly emailsAfterTheirTask: Record<string, unknown>[] = [];
  /** Whether the task node has had its turn, whatever it wrote. */
  private taskTurnOver = false;
  /**
   * The emails that waited for their task and that a stop kept from going
   * once the task node had had its turn: taken from the queue, never sent.
   */
  private emailsHeldAndNotSent = 0;
  /**
   * Per object, the records a stop kept the passes after the waves from
   * reaching, by target id: those that keep a lookup empty, with the fields
   * each lacks, and those left a draft.
   */
  private readonly leftByStop = new Map<
    string,
    { lookups: Map<string, Set<string>>; statuses: Set<string> }
  >();
  /**
   * Per object, the records that stand without a lookup the run tried to
   * fill, by target id: one record may owe several, or be refused for several
   * reasons, and is one record left without its link.
   */
  private readonly lookupsLeftEmpty = new Map<string, Set<string>>();
  /**
   * The records the run set out to write and did not — the target refused
   * them, or the run held them back — by the first fifteen characters of
   * their source id, with their object: what a record naming one is held back
   * for in turn.
   */
  private readonly refusedRecords = new Map<string, string>();
  /**
   * The objects of the plan the run did not write, with why: skipped by the
   * user, or whose write threw. Of these, only the records the run mapped are
   * in the target, and a record naming any other one is held back.
   */
  private readonly notWritten = new Map<string, NotWrittenReason>();
  /** The objects whose turn has come, written or not. */
  private readonly reached = new Set<string>();
  /** What the plan made of each object: copied whole, cut short, fitted, read by id. */
  private scope: AutopilotPlanScope | undefined;
  /** The target's person account record types, read once a run when a person account is written. */
  private personTypes: Promise<ReadonlySet<string> | undefined> | undefined;
  /** The contacts of person accounts linked to the one the platform wrote with each account. */
  private personContactsLinked = 0;
  /** The tasks of the run's emails linked to the ones the platform wrote. */
  private tasksOfEmailsLinked = 0;
  /** The posts the platform adds to the feed itself as the run writes. */
  private readonly feedPosts = new FeedPostsOfTheRun();
  /** The posts of the feed linked to those. */
  private postsLinked = 0;
  /**
   * The records the run created without a record type, by object of the
   * target with a type besides Master: what each object's outcome says of
   * the type the target gave them (`ObjectOutcome.recordTypeGiven`).
   */
  private readonly recordTypesGiven = new Map<string, RecordTypeTally>();
  /**
   * The target's record types of the plan's objects, as a describe read again
   * once the mute's lease assigned a permission set gives them
   * (`readAgainUnderTheLease`): what a record created without one gets now.
   * Empty when the lease assigned none, or there was no lease.
   */
  private readonly recordTypesUnderTheLease = new Map<string, readonly RecordTypeAvailability[]>();
  /** What the target gives a record created without a record type, per object, read once a run. */
  private readonly givenRules = new Map<string, Promise<GivenRule | undefined>>();
  /** The record types of the two orgs matched for a plan, once: see `mapForThePlan`. */
  private plannedMapping: Promise<void> | undefined;
  /** Of each object of a plan, its records the run copies per record type: see `recordTypesCopied`. */
  private readonly copiedRecordTypes = new Map<
    string,
    Promise<ReadonlyMap<string | null, number> | undefined>
  >();
  /** The lease its caller took, given back once the last write is through: see `AutopilotRunOptions.lease`. */
  private lease: AutopilotRunOptions['lease'];
  /** What keeps the records it creates: see `AutopilotRunOptions.kept`. */
  private kept: AutopilotRunOptions['kept'];
  /** What a fitted plan holds its records to as they are read: see `holdBehindCutParents`. */
  private fit: FitHeldTo | undefined;

  /**
   * What the target will take on a write, or `null` when nothing can say: a
   * describe that failed, or that names no field the user the run writes as
   * may set. The object's records then stay in the source: see
   * {@link refusedUndescribed}.
   */
  private async creatableFieldsOf(objectApiName: string): Promise<ReadonlySet<string> | null> {
    if (!this.deps.describeCreateableFields) return null;
    const cached = this.creatableByObject.get(objectApiName);
    if (cached !== undefined) return cached;
    try {
      const answer = await this.deps.describeCreateableFields(objectApiName);
      const usable = answer.size > 0 ? answer : null;
      if (!usable) {
        this.undescribed.set(objectApiName, targetRefusalMessage(objectApiName, 'noFieldToSet'));
      }
      this.creatableByObject.set(objectApiName, usable);
      return usable;
    } catch (err: unknown) {
      const why = isNotFound(err) ? 'notInTarget' : 'unread';
      this.undescribed.set(
        objectApiName,
        targetRefusalMessage(objectApiName, why, extractErrorMessage(err)),
      );
      this.creatableByObject.set(objectApiName, null);
      return null;
    }
  }

  /**
   * Refuses an object before its first record is read when the target does not
   * say what it takes of it, asked once more at the object's turn. The emails
   * and the phone numbers the run makes unreachable are found by the target's
   * types, and only the fields it names are sent: written all the same, every
   * record went as it was read, the addresses in it reachable.
   */
  private async refusedUndescribed(objectApiName: string): Promise<void> {
    if (!this.deps.describeCreateableFields) return;
    if (this.creatableByObject.get(objectApiName) === null) {
      this.creatableByObject.delete(objectApiName);
    }
    if ((await this.creatableFieldsOf(objectApiName)) !== null) return;
    throw new Error(this.undescribed.get(objectApiName));
  }

  /** The object's lookups in the target, or `null` when nothing can say. */
  private lookupsOf(objectApiName: string): Promise<readonly DescribedLookup[] | null> {
    const describe = this.deps.describeLookups;
    if (!describe) return Promise.resolve(null);
    let cached = this.lookupsByObject.get(objectApiName);
    if (!cached) {
      cached = describe(objectApiName).catch(() => null);
      this.lookupsByObject.set(objectApiName, cached);
    }
    return cached;
  }

  /** The object's key prefix in the target, or nothing when the describe cannot say. */
  private keyPrefixOf(objectApiName: string): Promise<string | null | undefined> {
    const describe = this.deps.describeKeyPrefix;
    if (!describe) return Promise.resolve(undefined);
    let cached = this.keyPrefixByObject.get(objectApiName);
    if (!cached) {
      cached = describe(objectApiName).catch(() => undefined);
      this.keyPrefixByObject.set(objectApiName, cached);
    }
    return cached;
  }

  constructor(deps: AutopilotExecutorDeps) {
    super();
    this.deps = deps;
    this.picklists = new AutopilotPicklists(deps);
    this.batchSize = deps.batchSize ?? 200;
    this.targetClock = new OrgClock(deps);
    const { queryTarget } = deps;
    if (queryTarget) {
      const counted: SoqlQuery = (soql) => {
        this.updateCalls++;
        return queryTarget(soql);
      };
      this.own = new OwnRecords(
        counted,
        this.targetClock,
        deps.runningUser,
        new ChangedBefore(new Date(), (found) => this.kept?.changedBefore?.(found), 0),
      );
    }
    this.refusingRules = new RefusingRules({
      ...(deps.toolingTarget ? { tooling: deps.toolingTarget } : {}),
      ...(deps.queryTarget ? { records: deps.queryTarget } : {}),
      ...(deps.describeFields ? { describe: deps.describeFields } : {}),
    });
  }

  /**
   * The record types the object's records carry that the running user cannot
   * use in the target org — empty when none, or when nothing can say.
   *
   * A type that exists in the target but is closed to the running user
   * refuses every record carrying it, with an INVALID_CROSS_REFERENCE_KEY
   * that names the id and not the reason. The count is asked only when the
   * describe shows such a type, and only when `RecordTypeId` is sent at all.
   * It is read in the source, so its ids are the source's: translated first,
   * or they never match a type of the target and nothing is ever held back.
   */
  private async recordTypesHeldBack(objectApiName: string): Promise<UnavailableRecordTypeUse[]> {
    const { describeRecordTypes, countRecordTypes } = this.deps;
    if (!describeRecordTypes || !countRecordTypes) return [];
    const writable = await this.creatableFieldsOf(objectApiName);
    if (writable && !writable.has('RecordTypeId')) return [];
    try {
      const infos = await describeRecordTypes(objectApiName);
      if (!infos.some((info) => !info.available && !info.master)) return [];
      const counts = this.inTargetRecordTypes(await countRecordTypes(objectApiName));
      // Named by the target's rows, by id: `ns__Retail` for a package's.
      return unavailableRecordTypeUses(
        objectApiName,
        counts,
        withRecordTypeNames(infos, this.targetRecordTypes),
      );
    } catch {
      return [];
    }
  }

  /**
   * Records per record type, keyed by the target's ids where the mapping
   * knows one. Those on Master go without one, and no type of theirs is
   * closed to anyone.
   */
  private inTargetRecordTypes(counts: ReadonlyMap<string | null, number>): Map<string, number> {
    const translated = new Map<string, number>();
    for (const [id, count] of counts) {
      if (id === null) continue;
      const target = this.targetRecordTypeOf(id);
      translated.set(target, (translated.get(target) ?? 0) + count);
    }
    return translated;
  }

  /**
   * A source record type's id as a record goes in with it: the target's,
   * where the two orgs' types were matched, as read otherwise — as
   * `translateRecordTypes` sends it.
   */
  private targetRecordTypeOf(id: string): string {
    return this.recordTypeMappings?.find((m) => m.sourceId === id)?.targetId ?? id;
  }

  /**
   * What the target is to give the records of a plan's objects that go in
   * without a record type, before the run, as its plan says it: per object of
   * the target with a type besides Master, how many — those on Master in the
   * source, or every one when the target does not let the run send
   * `RecordTypeId` — and the type the describe of the user the run writes as
   * says the target gives them (`recordTypeGivenOf`). Nothing is written.
   *
   * The records on Master are counted in the source among those the run
   * copies ({@link recordTypesCopied}). Counted across a table cut to its
   * first records by Id, a plan of five opportunities, none of them on
   * Master, said "5 record(s) on Master in the source": the table held more
   * than five there, past the five copied. An object the count fails for, or
   * that no record type could be read of, is said nothing of: a real run
   * counts what it creates.
   *
   * @param recordCounts - The records of each object the run copies, as the scan counted them.
   * @param parentIds - The objects read by id, with the ids: the scan's `parentIds`.
   * @param cutShort - The selected objects cut to their first records by Id: the scope's `cutShort`.
   */
  async recordTypesGivenOf(
    plan: ExecutionPlan,
    recordCounts: ReadonlyMap<string, number>,
    parentIds: ReadonlyMap<string, readonly string[]> = new Map(),
    cutShort: AutopilotPlanScope['cutShort'] = [],
  ): Promise<Map<string, RecordTypeGiven>> {
    // The target's own names of its types, `ns__Retail` for a package's.
    await this.mapForThePlan(plan);
    const given = new Map<string, RecordTypeGiven>();
    for (const objectApiName of new Set(plan.waves.flatMap((wave) => wave.objects))) {
      const copied = recordCounts.get(objectApiName) ?? 0;
      if (copied === 0) continue;
      const rule = await this.givenRuleOf(objectApiName);
      if (!rule) continue;
      const writable = await this.creatableFieldsOf(objectApiName);
      let rows: number;
      let why: WithoutRecordTypeWhy = 'masterInSource';
      if (writable && !writable.has('RecordTypeId')) {
        rows = copied;
        why = 'notRead';
      } else {
        const counts = await this.recordTypesCopied(objectApiName, parentIds, cutShort);
        if (counts === undefined) continue;
        rows = onMasterOf(counts);
      }
      if (rows === 0) continue;
      given.set(objectApiName, {
        objectApiName,
        rows,
        why: { [why]: rows },
        ...(rule.predicted ? { predicted: rule.predicted } : {}),
      });
    }
    return given;
  }

  /**
   * The records of a plan's objects a record type closed to the user the run
   * writes as will hold back, before the run, as its plan says it: per object,
   * one refusal per record type, `RECORD_TYPE_UNAVAILABLE` with how many
   * records carry it and what to change in the target, as the run counts
   * them (`holdOnClosedRecordTypes`). Nothing is written.
   *
   * Asked only of an object whose describe shows such a type and whose
   * `RecordTypeId` the run sends, as the run asks it; counted among the
   * records the run copies ({@link recordTypesCopied}). A plan of five
   * opportunities, two on a type closed to that user, said nothing of them,
   * and the run held the two back. An object the count fails for is said
   * nothing of: the run holds back what it meets.
   *
   * @param recordCounts - The records of each object the run copies, as the scan counted them.
   * @param parentIds - The objects read by id, with the ids: the scan's `parentIds`.
   * @param cutShort - The selected objects cut to their first records by Id: the scope's `cutShort`.
   */
  async recordTypesHeldBackOf(
    plan: ExecutionPlan,
    recordCounts: ReadonlyMap<string, number>,
    parentIds: ReadonlyMap<string, readonly string[]> = new Map(),
    cutShort: AutopilotPlanScope['cutShort'] = [],
  ): Promise<Map<string, AutopilotRefusal[]>> {
    // A source type goes in as the target's of its name: held back by that one.
    await this.mapForThePlan(plan);
    const heldBack = new Map<string, AutopilotRefusal[]>();
    const describe = this.deps.describeRecordTypes;
    if (!describe) return heldBack;
    for (const objectApiName of new Set(plan.waves.flatMap((wave) => wave.objects))) {
      if ((recordCounts.get(objectApiName) ?? 0) === 0) continue;
      const writable = await this.creatableFieldsOf(objectApiName);
      if (writable && !writable.has('RecordTypeId')) continue;
      const infos = await describe(objectApiName).catch(() => undefined);
      if (!infos?.some((info) => !info.available && !info.master)) continue;
      const counts = await this.recordTypesCopied(objectApiName, parentIds, cutShort);
      if (counts === undefined) continue;
      const uses = unavailableRecordTypeUses(
        objectApiName,
        this.inTargetRecordTypes(counts),
        withRecordTypeNames(infos, this.targetRecordTypes),
      );
      if (uses.length > 0) heldBack.set(objectApiName, uses.map(recordTypeRefusal));
    }
    return heldBack;
  }

  /** The record types of a plan's objects matched between the two orgs; none when either cannot say. */
  async recordTypeMappingsOf(plan: ExecutionPlan): Promise<readonly RecordTypeMapping[]> {
    await this.mapForThePlan(plan);
    return this.recordTypeMappings ?? [];
  }

  /** The record types of the two orgs matched once for a plan, whatever asks first. */
  private mapForThePlan(plan: ExecutionPlan): Promise<void> {
    this.plannedMapping ??= this.mapRecordTypes(plan);
    return this.plannedMapping;
  }

  /**
   * How many of the records the run copies of an object carry each
   * `RecordTypeId` in the source, those on Master under `null`, read once a
   * plan: of a parent read by id, by its ids, {@link IDS_PER_READ} a request;
   * of a table cut to its first records by Id, those records, read in the
   * order of their ids as the run reads them, {@link RECORD_TYPE_PAGE} a
   * request; of a table copied whole, its `GROUP BY RecordTypeId` count, a
   * request. Undefined when the source cannot say.
   */
  private recordTypesCopied(
    objectApiName: string,
    parentIds: ReadonlyMap<string, readonly string[]>,
    cutShort: NonNullable<AutopilotPlanScope['cutShort']>,
  ): Promise<ReadonlyMap<string | null, number> | undefined> {
    let counted = this.copiedRecordTypes.get(objectApiName);
    if (!counted) {
      const ids = parentIds.get(objectApiName);
      const copied = cutShort.find((entry) => entry.objectApiName === objectApiName)?.copied;
      counted = this.countRecordTypesCopied(objectApiName, ids, copied).catch(() => undefined);
      this.copiedRecordTypes.set(objectApiName, counted);
    }
    return counted;
  }

  /** {@link recordTypesCopied}, read. */
  private async countRecordTypesCopied(
    objectApiName: string,
    ids: readonly string[] | undefined,
    copiedOfACut: number | undefined,
  ): Promise<ReadonlyMap<string | null, number> | undefined> {
    const query = this.deps.querySource;
    if (ids !== undefined) {
      if (!query) return undefined;
      const counts = new Map<string | null, number>();
      for (let at = 0; at < ids.length; at += IDS_PER_READ) {
        // The statement the read back asks of the records a run created,
        // asked here of the source's records by their ids.
        const rows = await query(
          recordTypeReadBackSoql(objectApiName, ids.slice(at, at + IDS_PER_READ)),
        );
        for (const [type, n] of parseRecordTypeCountsWithMaster(rows)) {
          counts.set(type, (counts.get(type) ?? 0) + n);
        }
      }
      return counts;
    }
    if (copiedOfACut !== undefined) {
      if (!query) return undefined;
      const counts = new Map<string | null, number>();
      let after: string | undefined;
      let read = 0;
      while (read < copiedOfACut) {
        const left = copiedOfACut - read;
        const page = (
          await query(recordTypePageSoql(objectApiName, after, Math.min(RECORD_TYPE_PAGE, left)))
        ).slice(0, left);
        if (page.length === 0) break;
        for (const row of page) {
          const type = row['RecordTypeId'];
          const key = typeof type === 'string' && type !== '' ? type : null;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        read += page.length;
        const last = page.at(-1)?.['Id'];
        // A page whose last row carries no id gives the next nowhere to start.
        if (typeof last !== 'string') break;
        after = last;
      }
      return counts;
    }
    const count = this.deps.countRecordTypes;
    return count ? count(objectApiName) : undefined;
  }

  /**
   * What the target gives a record of the object created without a record
   * type, read once a run from the describe it holds, or the one read again
   * under the lease (`readAgainUnderTheLease`): undefined when the object has
   * no type besides Master in the target, and there is nothing to say, or
   * when no describe can say.
   */
  private givenRuleOf(objectApiName: string): Promise<GivenRule | undefined> {
    let rule = this.givenRules.get(objectApiName);
    if (!rule) {
      rule = (async () => {
        const infos =
          this.recordTypesUnderTheLease.get(objectApiName) ??
          (await this.deps.describeRecordTypes?.(objectApiName).catch(() => undefined));
        if (!infos?.some((info) => !info.master)) return undefined;
        // Named by the target's rows, by id: `ns__Retail` for a package's.
        const types = withRecordTypeNames(infos, this.targetRecordTypes);
        const predicted = predictedRecordTypeOf(recordTypeGivenOf(types));
        return { types, ...(predicted ? { predicted } : {}) };
      })();
      this.givenRules.set(objectApiName, rule);
    }
    return rule;
  }

  /**
   * Read again from the target the record types of the plan's objects that
   * have one besides Master, once the mute's lease assigned a permission
   * set, before the first write: a set may open a record type to the user
   * the run writes as, and a record created without one then gets another.
   * On a scratch org, a describe read just after an assignment already said
   * what it opened.
   *
   * Only what the run says of the type given reads them. What the run holds
   * back for a record type closed to that user stays held back, read from
   * the describe it holds.
   */
  private async readAgainUnderTheLease(
    plan: ExecutionPlan,
    recordCounts: ReadonlyMap<string, number>,
  ): Promise<void> {
    const again = this.deps.describeRecordTypesAgain;
    if (!again || !this.lease || this.lease.assigned === 0) return;
    const objects = [...new Set(plan.waves.flatMap((wave) => wave.objects))].filter(
      (objectApiName) => (recordCounts.get(objectApiName) ?? 0) > 0,
    );
    await Promise.all(
      objects.map(async (objectApiName) => {
        const held = await this.deps.describeRecordTypes?.(objectApiName).catch(() => undefined);
        if (!held?.some((info) => !info.master)) return;
        try {
          this.recordTypesUnderTheLease.set(objectApiName, await again(objectApiName));
        } catch {
          // Unread, the run says what the describe it holds gives, and reads
          // back what the target gave all the same.
        }
      }),
    );
  }

  /** Count a record the target created without a record type, with why, its id kept for the read back. */
  private countCreatedWithoutRecordType(
    objectApiName: string,
    rule: GivenRule,
    why: WithoutRecordTypeWhy,
    id: string | undefined,
  ): void {
    let tally = this.recordTypesGiven.get(objectApiName);
    if (!tally) {
      tally = { ...rule, rows: 0, why: {}, ids: [] };
      this.recordTypesGiven.set(objectApiName, tally);
    }
    tally.rows++;
    tally.why[why] = (tally.why[why] ?? 0) + 1;
    if (id && tally.ids.length < RECORD_TYPE_READ_BACK_IDS) tally.ids.push(id);
  }

  /**
   * Once the last write is through, however the run came to its end: the
   * lease given back, then the record types the target gave the records
   * created without one read back, and said in each object's outcome.
   */
  private async afterTheWrites(objectOutcomes: Record<string, ObjectOutcome>): Promise<void> {
    await this.giveTheLeaseBack();
    await this.readBackRecordTypes();
    for (const [objectApiName, tally] of this.recordTypesGiven) {
      const outcome = objectOutcomes[objectApiName];
      if (!outcome) continue;
      objectOutcomes[objectApiName] = {
        ...outcome,
        recordTypeGiven: recordTypeGivenOfTally(objectApiName, tally),
      };
    }
  }

  /**
   * Give back the lease its caller took, once the run's last write is
   * through. A lease never throws as it is given back; should one, the run's
   * writes stand, and its caller gives it back again and says what it left.
   */
  private async giveTheLeaseBack(): Promise<void> {
    const lease = this.lease;
    if (!lease) return;
    this.lease = undefined;
    try {
      await lease.giveBack();
    } catch (err: unknown) {
      logger.warn(
        `[autopilot] the mute's lease was not given back as the writes ended: ${extractErrorMessage(err)}`,
      );
    }
  }

  /**
   * Read back, once the writes are through and the lease given back, the
   * record types the target gave the records the run created without one:
   * one request an object, of its first records. A read that fails is said
   * in the org's words, and fails nothing: the records are in. Without a way
   * to read the target, the outcome says what the describe gives them.
   */
  private async readBackRecordTypes(): Promise<void> {
    const query = this.deps.queryTarget;
    if (!query) return;
    await Promise.all(
      [...this.recordTypesGiven].map(async ([objectApiName, tally]) => {
        if (tally.ids.length === 0) return;
        try {
          const rows = await query(recordTypeReadBackSoql(objectApiName, tally.ids));
          tally.readBack = recordTypesReadBack(rows, tally.types);
        } catch (err: unknown) {
          tally.readBack = { read: 0, types: [], unread: extractErrorMessage(err) };
        }
      }),
    );
  }

  /**
   * The records of a page that may go: one on a record type the running user
   * cannot use in the target is held back alone, before its write, counted
   * among the refused under `RECORD_TYPE_UNAVAILABLE` for its record type
   * with what to change in the target, and remembered for the records that
   * name it, held back in their turn under `PARENT_REFUSED`, as Sync holds
   * them. Sent, it was refused INVALID_CROSS_REFERENCE_KEY, which names the
   * id and not the reason. A contact of a person account is the platform's,
   * never sent: `linkPersonContacts` settles it.
   */
  private holdOnClosedRecordTypes(
    objectApiName: string,
    rows: Record<string, unknown>[],
    state: ObjectState,
  ): Record<string, unknown>[] {
    const closed = state.closedRecordTypes;
    if (!closed) return rows;
    const kept: Record<string, unknown>[] = [];
    for (const row of rows) {
      const value = row['RecordTypeId'];
      const platforms = objectApiName === CONTACT && isPersonAccountRow(row);
      const use =
        typeof value === 'string' && value.length >= 15 && !platforms
          ? closed.get(idKey(this.targetRecordTypeOf(value)))
          : undefined;
      if (!use) {
        kept.push(row);
        continue;
      }
      state.failed++;
      const known = state.heldForRecordType.get(use.recordTypeId);
      state.heldForRecordType.set(use.recordTypeId, {
        ...use,
        recordCount: (known?.recordCount ?? 0) + 1,
      });
      const id = row['Id'];
      if (typeof id === 'string' && id !== '') this.refusedRecords.set(idKey(id), objectApiName);
    }
    return kept;
  }

  /**
   * Match the record types of the plan's objects between the two orgs, by
   * object, namespace and API name.
   *
   * Two sandboxes of one production org can hold the same record type — the
   * same object, the same API name — under two different ids, one deployed to
   * each after it was made. Carried as it was read, the source's id was
   * refused by the target: every product of a real run, with
   * INVALID_CROSS_REFERENCE_KEY on `RecordTypeId`. Matched the way Forge
   * matches them; a type the target lacks keeps the source id and says so in
   * the log. Best effort: when either org cannot say, record types are sent
   * as they were read.
   */
  private async mapRecordTypes(plan: ExecutionPlan): Promise<void> {
    const { querySource, queryTarget } = this.deps;
    if (!querySource || !queryTarget) return;
    const objects = [...new Set(plan.waves.flatMap((wave) => wave.objects))];
    if (objects.length === 0) return;
    try {
      const matched = await matchRecordTypes(objects, querySource, queryTarget);
      this.targetRecordTypes = matched.targetTypes;
      this.recordTypeMappings = matched.mappings;
      for (const warning of matched.warnings) logger.warn(`[autopilot] ${warning}`);
    } catch (err) {
      logger.warn('Autopilot could not match the record types of the two orgs', {
        error: extractErrorMessage(err),
      });
    }
  }

  /**
   * Match the two orgs' standard price books, when the plan carries price
   * books or prices at all.
   *
   * Every org has exactly one standard price book and none can be created,
   * so it is matched — by `IsStandard`, never by its name, which a French org
   * translates — and never inserted. Copied like any other book, it left
   * another custom book named after it in the target on every run, and the
   * standard prices read from the source were remapped into that copy, where
   * the platform refuses a price for a product with no standard one. Best
   * effort: when either org cannot say, the run goes on as it did before.
   */
  private async matchStandardPricebooks(plan: ExecutionPlan): Promise<void> {
    const { querySource, queryTarget } = this.deps;
    if (!querySource || !queryTarget) return;
    const objects = new Set<string>(plan.waves.flatMap((wave) => wave.objects));
    if (!objects.has(PRICEBOOK_OBJECT) && !objects.has(PRICEBOOK_ENTRY_OBJECT)) return;
    try {
      const [sourceBook, targetBook] = await Promise.all([
        querySource(STANDARD_PRICEBOOK_SOQL),
        queryTarget(STANDARD_PRICEBOOK_SOQL),
      ]);
      const source = sourceBook[0]?.['Id'];
      const target = targetBook[0]?.['Id'];
      if (typeof source !== 'string' || typeof target !== 'string') return;
      this.standardPricebook = { source, target };
      this.deps.remapper.registerMappings(PRICEBOOK_OBJECT as ApiName, [[source, target]]);
    } catch (err) {
      logger.warn('Autopilot could not match the standard price books', {
        error: extractErrorMessage(err),
      });
    }
  }

  /**
   * Execute the full plan wave by wave.
   * @param plan - The execution plan with waves
   * @param edges - Dependency edges for ID remapping
   * @param rules - Anonymization rules to apply
   * @param recordCounts - Map of object API name to record count
   * @param signal - Stops the run between two calls: the batch in flight is
   *   answered and counted, and nothing is written after it
   * @param parentIds - The objects read by id, with the ids: the parents the
   *   selected objects reference, as the scan found them. Their counts in
   *   `recordCounts` are those ids.
   * @returns Execution result summary
   */
  async execute(
    plan: ExecutionPlan,
    edges: AutopilotEdge[],
    rules: AnonymizationRule[],
    recordCounts: Map<string, number>,
    signal?: AbortSignal,
    parentIds: ReadonlyMap<string, readonly string[]> = new Map(),
    options: AutopilotRunOptions = {},
  ): Promise<ExecutionResult> {
    // A plan whose parents are read by id, run by a caller that cannot read
    // by id, would read their whole tables: the plan said otherwise.
    if (!this.deps.queryByIds && [...parentIds.values()].some((ids) => ids.length > 0)) {
      throw new Error(
        'This plan reads the parents its objects reference by id, and the run has no read by id.',
      );
    }
    const everything = plan.complianceFramework === 'every_personal_field';
    if (everything && !options.sourceDescribes) {
      throw new Error(
        'This plan anonymizes every personal field, and the run was not given the fields of ' +
          'its source: its one-line texts would go unread. Nothing was written.',
      );
    }
    this.parentIds = parentIds;
    this.scope = plan.scope;
    // Every record's emails and phone numbers made unreachable before it is
    // written, as a Forge run's are, unless the run keeps them as read.
    this.contactPoints =
      options.keepContactPoints === true ? undefined : new ContactPointNeutralizer();
    this.oneLineTexts = undefined;
    this.deps.anonymizer.keepsLayouts = everything;
    const { querySource } = this.deps;
    this.readMasked =
      options.sourceDescribes && querySource
        ? new FieldsReadMasked({ describes: options.sourceDescribes, rules, query: querySource })
        : undefined;
    this.lease = options.lease;
    this.kept = options.kept;
    this.leftOutOfThePlan = options.leftOutOfThePlan;
    this.yetToLeaveOut = options.leftOutOfThePlan
      ? rowsNotWritten(options.leftOutOfThePlan)
      : new Map();
    this.calls = new AutopilotCalls(options.splitAllowance);
    this.updateCalls = 0;
    this.fit = options.fit ? fitHeldToOf(options.fit) : undefined;
    const startTime = Date.now();
    this.signal = signal;
    // A run stopped while paused stops there, rather than waiting for a resume
    // nobody will send: the pause is let go, and the stop read after it.
    const letThePauseGo = (): void => this.pauseResolve?.();
    signal?.addEventListener('abort', letThePauseGo, { once: true });
    const nodeErrors: Record<string, string> = {};
    const objectOutcomes: Record<string, ObjectOutcome> = {};
    const result: ExecutionResult = {
      totalSuccess: 0,
      totalFailure: 0,
      totalSkipped: 0,
      totalLinked: 0,
      elapsedMs: 0,
      completedObjects: [],
      failedObjects: [],
      skippedObjects: [],
      nodeErrors,
      objectOutcomes,
    };
    const stoppedObjects: string[] = [];

    this.emit(
      'execution-started',
      this.makeEvent({
        type: 'execution-started' as const,
        timestamp: '',
      }),
    );

    const lookups: Record<string, LookupOutcome> = {};
    /** The objects of the waves the run did not get to: none of them written. */
    const leaveUnreached = (): void => {
      const reached = new Set([
        ...result.completedObjects,
        ...result.failedObjects,
        ...result.skippedObjects,
        ...stoppedObjects,
      ]);
      for (const objectApiName of plan.waves.flatMap((wave) => wave.objects)) {
        if (reached.has(objectApiName)) continue;
        const totalRecords = this.ofThePlan(objectApiName, recordCounts.get(objectApiName) ?? 0);
        stoppedObjects.push(objectApiName);
        objectOutcomes[objectApiName] = {
          written: 0,
          linked: 0,
          failed: 0,
          refusals: [],
          ...(totalRecords > 0 ? { notSent: totalRecords } : {}),
        };
      }
    };

    /** Write one object of a wave and, after the tasks, the emails that waited for them. */
    const writeNode = async (objectApiName: string): Promise<void> => {
      await writeObject(objectApiName);
      // The emails that wait for the task each names go in once the task
      // node has had its turn: see `writeEmailsAfterTheirTask`.
      if (objectApiName === TASK) await this.writeEmailsAfterTheirTask(edges, result);
    };

    /** Write one object of a wave, and say how it went. */
    const writeObject = async (objectApiName: string): Promise<void> => {
      if (this.skippedObjects.has(objectApiName)) {
        const totalRecords = recordCounts.get(objectApiName) ?? 0;
        result.skippedObjects.push(objectApiName);
        result.totalSkipped += this.ofThePlan(objectApiName, totalRecords);
        this.notWritten.set(objectApiName, 'skipped');
        return;
      }
      this.reached.add(objectApiName);

      const totalRecords = recordCounts.get(objectApiName) ?? 0;
      if (await this.checkPause()) {
        // Stopped before its turn: none of it went to the target.
        const keptFromIt = this.ofThePlan(objectApiName, totalRecords);
        stoppedObjects.push(objectApiName);
        objectOutcomes[objectApiName] = {
          written: 0,
          linked: 0,
          failed: 0,
          refusals: [],
          ...(keptFromIt > 0 ? { notSent: keptFromIt } : {}),
        };
        return;
      }

      try {
        await this.refusedUndescribed(objectApiName);
        const objResult = await this.executeObject(
          objectApiName as ApiName,
          edges,
          rules,
          totalRecords,
        );

        result.totalSuccess += objResult.success;
        result.totalFailure += objResult.failure;
        result.totalLinked = (result.totalLinked ?? 0) + objResult.linked;
        result.apiCallsUsed = (result.apiCallsUsed ?? 0) + objResult.apiCallsUsed;
        if (objResult.cutSinceFit > 0) {
          result.cutSinceFit = (result.cutSinceFit ?? 0) + objResult.cutSinceFit;
        }
        const leftToThePlatform = this.leftToThePlatform.counts(objectApiName);
        objectOutcomes[objectApiName] = {
          written: objResult.success,
          linked: objResult.linked,
          failed: objResult.failure,
          refusals: objResult.refusals,
          ...(objResult.leftToDefault.length > 0 ? { leftToDefault: objResult.leftToDefault } : {}),
          ...(leftToThePlatform.length > 0 ? { leftToThePlatform } : {}),
          ...(objResult.notSent !== undefined && objResult.notSent > 0
            ? { notSent: objResult.notSent }
            : {}),
          ...this.currenciesReplacedOf(objectApiName),
          ...this.pricesSettledOf(objectApiName),
          ...this.prices.saidOf(objectApiName),
          ...this.picklists.outcomeOf(objectApiName),
          ...(objectApiName === CONTACT && this.personContactsLinked > 0
            ? { withTheirPersonAccount: this.personContactsLinked }
            : {}),
          ...(objectApiName === TASK && this.tasksOfEmailsLinked > 0
            ? { withTheirEmail: this.tasksOfEmailsLinked }
            : {}),
          ...(objectApiName === FEED_ITEM && this.postsLinked > 0
            ? { withWhatTheyTellOf: this.postsLinked }
            : {}),
          ...(objectApiName === FEED_ITEM && this.feedPosts.notLookedUp
            ? { postsNotLookedUp: this.feedPosts.notLookedUp }
            : {}),
          ...(objectApiName === FEED_ITEM && this.feedPosts.notTied > 0
            ? { postsNotTied: this.feedPosts.notTied }
            : {}),
          ...(objResult.cutSinceFit > 0 ? { cutSinceFit: objResult.cutSinceFit } : {}),
          ...(objResult.threw !== undefined ? { threw: objResult.threw } : {}),
          ...(objResult.sentAgainForALock.rows > 0
            ? { sentAgainForALock: objResult.sentAgainForALock }
            : {}),
          ...(objResult.writtenWithoutFields
            ? { writtenWithoutFields: objResult.writtenWithoutFields }
            : {}),
          ...(objResult.directRelations ? { directRelations: objResult.directRelations } : {}),
          ...(objResult.linkedWithout ? { linkedWithout: objResult.linkedWithout } : {}),
        };

        // Cut short by the stop: neither completed nor failed, and said so
        // once the run ends, with what it wrote and what it never sent. One
        // whose read or write threw failed.
        const { threw } = objResult;
        if (objResult.notSent !== undefined && threw === undefined) {
          stoppedObjects.push(objectApiName);
          return;
        }

        // A node that wrote nothing is still whole when every record it
        // holds is in the target: linked to, its children point at it. One
        // whose read or write threw is not, whatever went before it.
        if (
          threw !== undefined ||
          (objResult.errors.length > 0 && objResult.success + objResult.linked === 0)
        ) {
          result.failedObjects.push(objectApiName);
          // What it wrote before the throw is mapped; a record naming any
          // other of its records is held back.
          if (threw !== undefined) this.notWritten.set(objectApiName, 'failed');
          const errors = threw !== undefined ? [threw, ...objResult.errors] : objResult.errors;
          nodeErrors[objectApiName] = errors[0];
          this.emit(
            'node-failed',
            this.makeEvent({
              type: 'node-failed' as const,
              timestamp: '',
              objectApiName: objectApiName as ApiName,
              errors,
              partialSuccessCount: objResult.success,
              failureCount: objResult.failure,
              linkedCount: objResult.linked,
              refusals: objResult.refusals,
              ...(objResult.notSent ? { notSent: objResult.notSent } : {}),
              elapsedMs: objResult.elapsedMs,
            }),
          );
        } else {
          result.completedObjects.push(objectApiName);
          this.emit(
            'node-completed',
            this.makeEvent({
              type: 'node-completed' as const,
              timestamp: '',
              objectApiName: objectApiName as ApiName,
              successCount: objResult.success,
              failureCount: objResult.failure,
              linkedCount: objResult.linked,
              refusals: objResult.refusals,
              elapsedMs: objResult.elapsedMs,
              apiCallsUsed: objResult.apiCallsUsed,
            }),
          );
        }
      } catch (err) {
        result.failedObjects.push(objectApiName);
        // What it wrote before the throw is mapped; a record naming any other
        // of its records is held back.
        this.notWritten.set(objectApiName, 'failed');
        const errorMsg = extractErrorMessage(err);
        nodeErrors[objectApiName] = errorMsg;
        // None of its records was read: every one of them is not sent.
        const keptFromIt = this.ofThePlan(objectApiName, totalRecords);
        const notSent = keptFromIt > 0 ? { notSent: keptFromIt } : {};
        objectOutcomes[objectApiName] ??= {
          written: 0,
          linked: 0,
          failed: 0,
          refusals: [],
          ...notSent,
          threw: errorMsg,
        };
        this.emit(
          'node-failed',
          this.makeEvent({
            type: 'node-failed' as const,
            timestamp: '',
            objectApiName: objectApiName as ApiName,
            errors: [errorMsg],
            partialSuccessCount: 0,
            failureCount: 0,
            linkedCount: 0,
            refusals: [],
            ...notSent,
          }),
        );
      }
    };

    try {
      await this.matchStandardPricebooks(plan);
      await this.mapRecordTypes(plan);
      // Under a lease that assigned a permission set, the record types it may
      // have opened, read before the first write.
      await this.readAgainUnderTheLease(plan, recordCounts);
      this.planned = new Set(plan.waves.flatMap((wave) => wave.objects));
      // Who the run copies, before the first record that may name one of them:
      // an account's note goes in before the contact it names is read.
      if (everything && options.sourceDescribes) {
        this.oneLineTexts = new OneLineTexts({
          objects: [...this.planned].filter((name) => !this.skippedObjects.has(name)),
          describes: options.sourceDescribes,
          rules,
          recordCounts,
          parentIds,
          anonymizer: this.deps.anonymizer,
          addressOf: (address, drawn) => {
            const made = this.deps.anonymizer.addressInText(address, drawn);
            return this.contactPoints?.email(made) ?? made;
          },
          numberOf: (written) => this.deps.anonymizer.numberInText(written),
          ...(this.deps.describeFields ? { targetFields: this.deps.describeFields } : {}),
          ...(this.deps.querySource ? { query: this.deps.querySource } : {}),
          ...(options.describeSource ? { describeSource: options.describeSource } : {}),
          stopped: () => this.stopped(),
        });
        await this.oneLineTexts.readAhead();
      }

      for (const wave of plan.waves) {
        await this.writeWave(wave.objects, edges, writeNode);
        // Stopped: no wave after this one, and none of the updates that
        // follow a wave or the run. Each is a write, and the stop is one of
        // writing nothing more.
        if (this.stopped()) break;
        // What the wave's records went in without, now that what they point
        // at is in: before the next wave, whose records may read it.
        await this.fillOwedLookups(lookups);

        this.emit(
          'wave-completed',
          this.makeEvent({
            type: 'wave-completed' as const,
            timestamp: '',
          }),
        );
      }

      if (this.stopped()) {
        leaveUnreached();
        this.sayTheStop(result, stoppedObjects, objectOutcomes);
        // What is still owed at a record the run refused or did not write is
        // no doing of the stop: said as a run that ends says it.
        await this.sayLookupsLeftOwed(edges, lookups);
        // The waves before the stop had their second pass: what it filled and
        // what the target refused it stays said.
        if (Object.keys(lookups).length > 0) result.lookups = lookups;
        // What it created before the stop is in: the lease given back, the
        // record types the target gave them read back.
        await this.afterTheWrites(objectOutcomes);
        this.reportAnonymized(result);
        this.reportCalls(result);
        result.elapsedMs = Date.now() - startTime;
        return result;
      }

      // Emails still waiting for the task each names — the task node never
      // had its turn — go in with what the run could give them.
      if (this.emailsAfterTheirTask.length > 0) {
        await this.writeEmailsAfterTheirTask(edges, result);
        await this.fillOwedLookups(lookups);
      }

      // Whatever is still owed points at a record no wave wrote: said where
      // the run set out to write it.
      await this.sayLookupsLeftOwed(edges, lookups);

      // Statuses set aside at insert, now that every record's children are in.
      const statuses = await this.applyDeferredStatuses();
      if (Object.keys(statuses).length > 0) result.statuses = statuses;
      if (Object.keys(lookups).length > 0) result.lookups = lookups;
      // Every write is done: the lease given back, and the record types the
      // target gave the records created without one are final, and read back.
      await this.afterTheWrites(objectOutcomes);
      // Stopped during the passes after the waves: every object was reached,
      // and the updates after the stop were not sent.
      if (this.stopped()) {
        this.sayTheStop(result, stoppedObjects, objectOutcomes);
      }

      this.reportAnonymized(result);
      this.reportCalls(result);
      result.elapsedMs = Date.now() - startTime;
      this.emit(
        'execution-completed',
        this.makeEvent({
          type: 'execution-completed' as const,
          timestamp: '',
        }),
      );

      return result;
    } catch (err) {
      result.elapsedMs = Date.now() - startTime;
      result.fatalError = extractErrorMessage(err);
      logger.error('Autopilot execution crashed', { error: result.fatalError });
      this.emit(
        'execution-failed',
        this.makeEvent({
          type: 'execution-failed' as const,
          timestamp: '',
          error: result.fatalError,
        }),
      );
      // Nothing went in: why it died is all there is to say, and no caller can
      // take it for a run that ended.
      if (result.totalSuccess === 0 && this.lostInserts.size === 0) throw err;
      // Something did. Thrown on, the error took with it what each object
      // wrote, and nobody was told of the records left in the target.
      leaveUnreached();
      this.countEmailsTheStopHeld(result, stoppedObjects, objectOutcomes);
      this.countWhatTheStopLeft(stoppedObjects, objectOutcomes);
      if (stoppedObjects.length > 0) result.stoppedObjects = stoppedObjects;
      if (Object.keys(lookups).length > 0) result.lookups = lookups;
      await this.afterTheWrites(objectOutcomes);
      this.reportAnonymized(result);
      this.reportCalls(result);
      return result;
    } finally {
      signal?.removeEventListener('abort', letThePauseGo);
      // A run that died gives the lease back too, before its caller does.
      await this.giveTheLeaseBack();
    }
  }

  /**
   * Write the objects of one wave: those that point at each other one after
   * the other, parents first, and the others side by side.
   *
   * A wave is a level of the plan, and the objects of a cycle share one:
   * `Account` and `Contact` point at each other, and so do an opportunity
   * and its synced quote. Written all at once, whichever came first lost its
   * lookup — a real run left 18 contacts out of 18 without their account and
   * 8 opportunities out of 8 without theirs. Ordered the way Frozen Dataset
   * orders its load: each cycle a group, written after the groups it depends
   * on and, inside, after what its members cannot be written without. What
   * still points forward is filled by the second pass at the end of the wave.
   */
  private async writeWave(
    objects: readonly string[],
    edges: readonly AutopilotEdge[],
    writeNode: (objectApiName: string) => Promise<void>,
  ): Promise<void> {
    const { within, deps, groups } = waveGroupsOf(objects, edges);
    const groupOf = new Map<string, number>();
    groups.forEach((group, index) => group.forEach((name) => groupOf.set(name, index)));

    // A group starts once the groups it depends on are written; groups that
    // depend on nothing of the wave — every group of a wave the plan built —
    // are written side by side, as they always were.
    const written: Array<Promise<void>> = [];
    for (const [index, group] of groups.entries()) {
      const before = new Set<Promise<void>>();
      for (const name of group) {
        for (const parent of deps.get(name) ?? []) {
          const other = groupOf.get(parent);
          if (other !== undefined && other !== index) before.add(written[other]);
        }
      }
      written.push(
        (async () => {
          await Promise.all(before);
          const order =
            group.length > 1
              ? orderWithinGroup(group, await this.setAtInsert(group, within))
              : group;
          for (const name of order) await writeNode(name);
        })(),
      );
    }
    // Every group settled before the wave ends, failed or not: a run that
    // returned while a group still wrote would report a batch it never
    // counted.
    const settled = await Promise.allSettled(written);
    const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /**
   * Within one cycle, what each object cannot be written without
   * (`atInsertDeps`), from what the target describes of its lookups: the one
   * rule a fit of the plan reads the run's order by too.
   */
  private async setAtInsert(
    group: readonly string[],
    edges: readonly AutopilotEdge[],
  ): Promise<Map<string, Set<string>>> {
    const members = new Set(group);
    const described = new Map<string, readonly DescribedLookup[] | null>();
    for (const edge of edges) {
      if (!members.has(edge.to) || !members.has(edge.from) || described.has(edge.to)) continue;
      described.set(edge.to, await this.lookupsOf(edge.to));
    }
    return atInsertDeps(group, edges, (objectApiName) => described.get(objectApiName));
  }

  /**
   * The second pass: fill the lookups the wave's records went in without,
   * now that the records they point at are in — Forge's pass 2, one update
   * per record however many lookups it owes. A lookup whose record is not in
   * yet stays owed; one whose record never reaches the target stays empty.
   */
  private async fillOwedLookups(outcomes: Record<string, LookupOutcome>): Promise<void> {
    const owed = this.owedLookups.splice(0, this.owedLookups.length);
    const { update } = this.deps;
    // One no update can set stays owed, for the end of the run to say. One
    // at a time: a spread of the lot overflowed the stack past some 125 000
    // of them, after the wave was written.
    const settable: OwedLookup[] = [];
    for (const lookup of owed) {
      if (lookup.unsettable) this.owedLookups.push(lookup);
      else settable.push(lookup);
    }
    if (!update || settable.length === 0) return;
    const patches = new LookupPatchSet();
    for (const lookup of settable) {
      const value = lookup.parents
        .map((parent) => this.deps.remapper.getTargetId(parent, lookup.sourceId))
        .find((id) => id !== undefined);
      if (!value) {
        this.owedLookups.push(lookup);
        continue;
      }
      patches.add({
        objectApiName: lookup.objectApiName,
        recordId: lookup.recordId,
        fieldName: lookup.fieldApiName,
        value,
      });
    }
    for (const [objectApiName, records] of patches.updates()) {
      const known = outcomes[objectApiName];
      let filled = known?.filled ?? 0;
      const refusals = new RefusalTally();
      for (const refusal of known?.refusals ?? []) refusals.addCounted(refusal);
      for (let i = 0; i < records.length; i += this.batchSize) {
        // A pause holds the updates as it holds every other write of the run.
        if (await this.checkPause()) {
          // Never sent: those records keep the lookups empty, and are said so.
          for (const record of records.slice(i)) this.noteLookupsLeft(objectApiName, record);
          break;
        }
        const part = records.slice(i, i + this.batchSize);
        const results = await fillingIn(() =>
          this.updateOwn(update, objectApiName, part, 'lookup update(s)'),
        );
        part.forEach((patch, index) => {
          const outcome = results[index];
          if (outcome?.success) {
            // One someone set since the record went in is theirs: said apart.
            if (takenOf(patch, outcome)) filled++;
            return;
          }
          if (outcome === NEVER_SENT) {
            this.noteLookupsLeft(objectApiName, patch);
            return;
          }
          const lookups = Object.keys(patch).filter((field) => field !== 'Id');
          refusals.add(detailsOf(outcome).map((detail) => ({ ...detail, fields: lookups })));
          this.noteLookupLeftEmpty(objectApiName, String(patch['Id']));
        });
      }
      outcomes[objectApiName] = this.lookupOutcome(objectApiName, filled, refusals);
    }
  }

  /** Note a record, by target id, that stands without a lookup the run tried to fill. */
  private noteLookupLeftEmpty(objectApiName: string, recordId: string): void {
    let left = this.lookupsLeftEmpty.get(objectApiName);
    if (!left) {
      left = new Set();
      this.lookupsLeftEmpty.set(objectApiName, left);
    }
    left.add(recordId);
  }

  /** What the second pass came to on one object so far. */
  private lookupOutcome(
    objectApiName: string,
    filled: number,
    refusals: RefusalTally,
  ): LookupOutcome {
    const leftEmpty = this.lookupsLeftEmpty.get(objectApiName)?.size ?? 0;
    return { filled, refusals: refusals.list(), ...(leftEmpty > 0 ? { leftEmpty } : {}) };
  }

  /**
   * The lookups still owed once every wave is written, each at a record no
   * wave wrote. A record of a cycle went in before the record its lookup
   * names, and that record never followed: the target refused it or the run
   * held it back (`PARENT_REFUSED`), it stayed out of a fitted plan with a
   * record the fit cut (`CUT_WITH_PARENT`), or its object was skipped or its
   * write threw (`PARENT_NOT_WRITTEN`). Or the run never read it: its object
   * had its turn, and none of the records it mapped has the id
   * (`PARENT_OUTSIDE_RUN`) — past the first records of a table cut short,
   * say. The second pass dropped them unsaid, and the record stood in
   * the target without its parent, counted written: run for real, three
   * opportunities of five went in without their accounts, and the result said
   * nothing of it. Counted among the lookups not filled, with the parent's
   * object, why, and what takes it in. So is one no update could set
   * (`PARENT_WRITTEN_AFTER`, its record in the target since), and one at a
   * record the run read and left to the platform (`PARENT_NOT_WRITTEN`): each
   * went in empty and was counted nowhere. A record a fit cut the plan named
   * with the lookup it empties: a lookup at one is not said again. One the
   * fit kept, gone from the source since, is said.
   */
  private async sayLookupsLeftOwed(
    edges: readonly AutopilotEdge[],
    outcomes: Record<string, LookupOutcome>,
  ): Promise<void> {
    const left = new Map<string, RefusalTally>();
    for (const lookup of this.owedLookups.splice(0, this.owedLookups.length)) {
      const said = await this.whyLeftOwed(lookup, edges);
      if (!said) continue;
      let tally = left.get(lookup.objectApiName);
      if (!tally) {
        tally = new RefusalTally();
        for (const refusal of outcomes[lookup.objectApiName]?.refusals ?? []) {
          tally.addCounted(refusal);
        }
        left.set(lookup.objectApiName, tally);
      }
      tally.add([{ ...said, fields: [lookup.fieldApiName] }]);
      this.noteLookupLeftEmpty(lookup.objectApiName, lookup.recordId);
    }
    for (const [objectApiName, tally] of left) {
      const filled = outcomes[objectApiName]?.filled ?? 0;
      outcomes[objectApiName] = this.lookupOutcome(objectApiName, filled, tally);
    }
  }

  /**
   * The object of the record `lookup` names, when that record came to the
   * target after the one that names it, or would have had the run not been
   * stopped: of a lookup to several objects, the one that holds it in the
   * target, else, of those the stop kept from it, the one its Id is of. The
   * first of them is taken only when no Id prefix tells which.
   */
  private async comingAfter(
    lookup: OwedLookup,
    edges: readonly AutopilotEdge[],
  ): Promise<string | undefined> {
    const { objectApiName, fieldApiName, parents, sourceId } = lookup;
    const written = parents.find(
      (parent) => this.deps.remapper.getTargetId(parent, sourceId) !== undefined,
    );
    if (written !== undefined) return written;
    const stopped = parents.filter((parent) => this.stoppedBefore.has(parent));
    for (const parent of stopped) {
      const edge = edges.find(
        (e) => e.from === parent && e.to === objectApiName && e.fieldApiName === fieldApiName,
      );
      if (edge && (await this.namesARecordOf(objectApiName, edge, sourceId, parents.length))) {
        return parent;
      }
    }
    return stopped[0];
  }

  /** Why a lookup still owed at the end stays empty, or nothing when no reason holds. */
  private async whyLeftOwed(
    lookup: OwedLookup,
    edges: readonly AutopilotEdge[],
  ): Promise<{ statusCode: string; message: string } | undefined> {
    const { fieldApiName, sourceId } = lookup;
    const refusedIn = this.refusedRecords.get(idKey(sourceId));
    const refusedParent = lookup.parents.find((parent) => parent === refusedIn);
    if (refusedParent) {
      return {
        statusCode: PARENT_REFUSED,
        message:
          `the ${refusedParent} record its ${fieldApiName} names was refused in this run, ` +
          `and this record, written before it, keeps its ${fieldApiName} empty.`,
      };
    }
    // Read, and kept out since the fit: it came to name a record the fit cut.
    const cutIn = this.fit?.stayedOut.get(idKey(sourceId));
    const cutParent = lookup.parents.find((parent) => parent === cutIn);
    if (cutParent) {
      return {
        statusCode: CUT_WITH_PARENT,
        message:
          `the ${cutParent} record its ${fieldApiName} names stayed out with a record the fit ` +
          `cut, and this record, written before it, keeps its ${fieldApiName} empty.`,
      };
    }
    for (const parent of lookup.parents) {
      const notWritten = this.notWrittenOf(parent);
      if (notWritten === undefined) continue;
      const edge = edges.find(
        (e) =>
          e.from === parent && e.to === lookup.objectApiName && e.fieldApiName === fieldApiName,
      );
      if (
        edge &&
        !(await this.namesARecordOf(lookup.objectApiName, edge, sourceId, lookup.parents.length))
      ) {
        continue;
      }
      return {
        statusCode: PARENT_NOT_WRITTEN,
        message:
          `the ${parent} record its ${fieldApiName} names was not written: ` +
          `${NOT_WRITTEN_SAID[notWritten](parent)}, and this record, written before it, ` +
          `keeps its ${fieldApiName} empty.`,
      };
    }
    // In the target since, or of an object the stop kept from it, and a
    // lookup the second pass cannot set: had the run gone on, the record
    // would have come after this one all the same.
    const writtenAfter = lookup.unsettable ? await this.comingAfter(lookup, edges) : undefined;
    if (writtenAfter && lookup.unsettable) {
      // No later write sets it, and a plan's order is its own at each run: the
      // way through is a record created by other means once the one it names
      // is there, or the lookup left empty.
      return {
        statusCode: PARENT_WRITTEN_AFTER,
        message:
          `the ${writtenAfter} record its ${fieldApiName} names had no copy in the target yet ` +
          `when this record went in, and ${UNSETTABLE_SAID[lookup.unsettable](fieldApiName)}: ` +
          `this record keeps its ${fieldApiName} empty. The same plan run again writes them in ` +
          `the same order: once its ${writtenAfter} is there, delete this record in the target ` +
          `and create it again with its ${fieldApiName} set, by hand or with a data loader, or ` +
          `leave its ${fieldApiName} empty.`,
      };
    }
    // Read, and left to the platform: no record the run set out to write.
    // Said all the same, where the lookup is: the record that names it went
    // in without it, and nothing counted it.
    if (this.leftToThePlatform.has(sourceId)) {
      let parent = lookup.parents[0] ?? lookup.objectApiName;
      for (const candidate of lookup.parents) {
        const edge = edges.find(
          (e) =>
            e.from === candidate &&
            e.to === lookup.objectApiName &&
            e.fieldApiName === fieldApiName,
        );
        if (
          !edge ||
          (await this.namesARecordOf(lookup.objectApiName, edge, sourceId, lookup.parents.length))
        ) {
          parent = candidate;
          break;
        }
      }
      // Noted already: its reason, as the read noted it.
      const why = this.leftToThePlatform.leaveOut(parent, sourceId, {});
      if (why) {
        const what = why.through ? `hangs from a ${why.rows.noun}` : `is a ${why.rows.noun}`;
        return {
          statusCode: PARENT_NOT_WRITTEN,
          message:
            `the ${parent} record its ${fieldApiName} names was not written: it ${what}, which ` +
            `${writtenBy(why.rows)}, and this record keeps its ${fieldApiName} empty.`,
        };
      }
    }
    // Every wave written, the id among none of the records its object's turn
    // mapped: outside what the run read. A stop's are settled before this, as
    // the stop's (`countWhatTheStopLeft`). Of a record of a selected object a
    // fit cut, the plan named the lookup it empties (`fitted.emptied`), and the
    // run did what it set out to: not said again. A record the fit kept is no
    // cut of the fit: gone from the source since, it is said.
    const fit = this.fit;
    const cutByTheFit = (parent: string): boolean => {
      if (!fit) return false;
      const kept = fit.kept.get(parent);
      const fitted = this.scope
        ? this.scope.selected.includes(parent as ApiName)
        : kept !== undefined;
      return fitted && kept?.has(idKey(sourceId)) !== true;
    };
    for (const parent of lookup.parents) {
      if (cutByTheFit(parent)) continue;
      const edge = edges.find(
        (e) =>
          e.from === parent && e.to === lookup.objectApiName && e.fieldApiName === fieldApiName,
      );
      if (
        edge &&
        !(await this.namesARecordOf(lookup.objectApiName, edge, sourceId, lookup.parents.length))
      ) {
        continue;
      }
      return {
        statusCode: PARENT_OUTSIDE_RUN,
        message: outsideTheRunSaid(parent, fieldApiName, this.scope),
      };
    }
    return undefined;
  }

  /**
   * Execute a single object transfer: query, anonymize, remap, insert in batches.
   * @param objectApiName - The object to transfer
   * @param edges - Dependency edges for remapping
   * @param rules - Anonymization rules
   * @param totalRecords - Total records to process
   * @returns Object result with success/failure counts
   */
  private async executeObject(
    objectApiName: ApiName,
    edges: AutopilotEdge[],
    rules: AnonymizationRule[],
    totalRecords: number,
  ): Promise<ObjectResult> {
    const objStart = Date.now();
    const state = emptyObjectState();
    const finish = (): ObjectResult => {
      // Each record type said with the records it held, the first of the
      // node's errors when it held them all.
      const held = [...state.heldForRecordType.values()];
      const notSent = (state.notSent ?? 0) + state.notSentOfABatch;
      return {
        success: state.written,
        linked: state.linked,
        failure: state.failed,
        errors: [...held.map(recordTypeBlockedMessageWithoutMapping), ...state.errors],
        refusals: [...state.refusals.list(), ...held.map(recordTypeRefusal)].sort(
          (a, b) => b.count - a.count,
        ),
        apiCallsUsed: state.apiCallsUsed,
        elapsedMs: Date.now() - objStart,
        leftToDefault: [...state.defaulted].map(([field, count]) => ({ field, count })),
        ...(state.notSent !== undefined || notSent > 0 ? { notSent } : {}),
        cutSinceFit: state.cutSinceFit,
        sentAgainForALock: state.sentAgainForALock,
        ...(state.writtenWithoutFields ? { writtenWithoutFields: state.writtenWithoutFields } : {}),
        ...(state.directRelations ? { directRelations: state.directRelations } : {}),
        ...(state.linkedWithout ? { linkedWithout: state.linkedWithout } : {}),
      };
    };

    try {
      return await this.writeEveryPage(objectApiName, edges, rules, totalRecords, state, finish);
    } catch (err) {
      // What went in before the throw is in the target: counted, and the node
      // failed with what threw. Thrown on, the counts were lost with the
      // state, and a run whose second page timed out said it wrote no record
      // — and a run that wrote nothing else had the checkpoint taken before
      // it deleted, the one way back for the records it had written.
      const platforms = this.leftToThePlatform.counts(objectApiName);
      const left = platforms.reduce((sum, { count }) => sum + count, 0);
      this.countTheThrow(
        objectApiName,
        this.ofThePlan(objectApiName, totalRecords - left),
        err,
        state,
      );
      return { ...finish(), threw: extractErrorMessage(err) };
    }
  }

  /**
   * Of `rows` records of an object the run has yet to write, those of its plan:
   * all of them, but for those the plan counts apart, which the run was never
   * to write. Counted with the others, a run stopped before
   * them had more records to write than the plan it was shown.
   */
  private ofThePlan(objectApiName: string, rows: number): number {
    return Math.max(0, rows - Math.max(0, this.yetToLeaveOut.get(objectApiName) ?? 0));
  }

  /** Note `rows` of an object read, which the plan counts apart. */
  private leftAsPlanned(objectApiName: string, rows: number): void {
    const yet = this.yetToLeaveOut.get(objectApiName);
    if (yet !== undefined) this.yetToLeaveOut.set(objectApiName, yet - rows);
  }

  /**
   * Count the records an object kept from the target as a read or a call of it
   * threw. Those of a call no answer came for are refused with what it threw,
   * as those of a later call of a batch are: the org may hold them
   * (`mayHaveWritten`). Every other it was to write and that no count holds was
   * never sent. Counted nowhere, they left a run that wrote 5 of its 6 records
   * reading "5 of 5".
   *
   * @param planned - The records it was to write, those left to the platform aside.
   * @param thrown - What the read or the call threw.
   */
  private countTheThrow(
    objectApiName: string,
    planned: number,
    thrown: unknown,
    state: ObjectState,
  ): void {
    const lost = this.lostInserts.get(objectApiName);
    if (lost && lost.thrown === thrown) {
      const { statusCode, fields, message } = saveErrorDetail(extractErrorMessage(thrown));
      state.failed += lost.rows;
      state.refusals.addCounted({ statusCode, fields: [...fields], count: lost.rows, message });
    }
    const counted =
      state.written +
      state.linked +
      state.failed +
      state.cutSinceFit +
      state.waiting +
      state.notSentOfABatch;
    state.notSent = Math.max(0, planned - counted);
  }

  /** The reads and writes of {@link executeObject}, counted into `state` as they go. */
  private async writeEveryPage(
    objectApiName: ApiName,
    edges: AutopilotEdge[],
    rules: AnonymizationRule[],
    totalRecords: number,
    state: ObjectState,
    finish: () => ObjectResult,
  ): Promise<ObjectResult> {
    // A run translates a record type into the target's own but never picks
    // another one, so there is no default to fall back on without the user
    // choosing it: a record on a type the running user cannot use in the
    // target is held back, with what to change there. Alone, before its write
    // (`holdOnClosedRecordTypes`). Held back whole, the object lost every
    // record for one: one opportunity of 27 on such a type held back all 27,
    // and every line under them. The node fails only when none of it went.
    const closed = totalRecords > 0 ? await this.recordTypesHeldBack(objectApiName) : [];
    if (closed.length > 0) {
      state.closedRecordTypes = new Map(closed.map((use) => [idKey(use.recordTypeId), use]));
    }

    const progress = (processed: number): void => {
      const done = Math.min(processed, totalRecords);
      this.emit(
        'node-progress',
        this.makeEvent({
          type: 'node-progress' as const,
          timestamp: '',
          objectApiName,
          progress: totalRecords > 0 ? Math.round((done / totalRecords) * 100) : 100,
          recordsProcessed: done,
          recordsTotal: totalRecords,
          apiCallsUsed: state.apiCallsUsed,
        }),
      );
    };

    let offset = 0;
    // The last id a page of the table ended on: where the next page starts.
    let after: string | undefined;
    const standardBook = this.standardPricebook;
    if (isPricebookEntry(objectApiName) && standardBook) {
      // A custom price is refused for a product with no standard one, and
      // the pages of a read come in no order the run chooses: a product's
      // custom price can sit a page ahead of its standard one. So every page
      // is read first, and the standard prices are written in calls of their
      // own before the custom ones.
      const rows: Record<string, unknown>[] = [];
      while (offset < totalRecords) {
        if (await this.checkPause()) {
          state.notSent = totalRecords;
          return finish();
        }
        const {
          rows: batch,
          advance,
          next,
          last,
        } = await this.readPage(objectApiName, offset, after, totalRecords - offset);
        state.apiCallsUsed++;
        if (advance === 0) break;
        offset += advance;
        after = next;
        const kept = this.leaveToThePlatform(objectApiName, batch, edges);
        if (!(await this.anonymizePage(objectApiName, kept, rules))) {
          state.notSent = totalRecords;
          return finish();
        }
        rows.push(...kept);
        if (last) break;
      }
      // A price in a currency the target does not hold active goes in its
      // corporate currency: read with the source's own price of the same
      // product and book in that currency, the two were the same price twice
      // in the book, and the target refused one (DUPLICATE_VALUE). It is left
      // out, as Sync leaves it out, and linked to that price's copy.
      const settled = await this.pricesInOneCurrencyEach(rows, standardBook.source);
      const { standard, custom } = splitStandardPricebookEntries(settled.rows, standardBook.source);
      const leftOut = splitStandardPricebookEntries(
        rows.filter((row) => settled.standsFor.has(String(row['Id']))),
        standardBook.source,
      );
      if (settled.said.length > 0) {
        this.pricesSettled.set(objectApiName, settledPricesOf(settled.said));
      }
      let processed = 0;
      let linked = 0;
      /** Write `pending` in batches; false when the run was stopped before one of them. */
      const send = async (pending: readonly Record<string, unknown>[]): Promise<boolean> => {
        for (let i = 0; i < pending.length; i += this.batchSize) {
          if (await this.checkPause()) {
            // What the run neither sent nor linked is what it never sent.
            state.notSent = rows.length - processed - linked;
            return false;
          }
          const batch = pending.slice(i, i + this.batchSize);
          await this.writeBatch(objectApiName, batch, edges, state);
          processed += batch.length;
          progress(processed + linked);
        }
        return true;
      };
      for (const [round, left] of [
        [standard, leftOut.standard],
        [custom, leftOut.custom],
      ] as const) {
        if (!(await send(round))) return finish();
        // Each price left out is linked to the copy of the one it stands for;
        // one whose stand-in the target refused goes as it would have, there
        // being nothing in the book it would be twice.
        const unstood = this.linkWhatStoodIn(left, settled.standsFor, state);
        linked += left.length - unstood.length;
        if (!(await send(unstood))) return finish();
      }
      return finish();
    }

    while (offset < totalRecords) {
      if (await this.checkPause()) {
        // What the run never read is what it never sent.
        state.notSent = this.ofThePlan(objectApiName, totalRecords - offset);
        break;
      }

      // 1. Query from source: a page of the table, or the next ids of a parent
      const {
        rows: read,
        advance,
        next,
        last,
      } = await this.readPage(objectApiName, offset, after, totalRecords - offset);
      state.apiCallsUsed++;

      if (advance === 0) {
        break;
      }
      after = next;

      // What the platform writes itself never goes further than the read.
      const batch = this.leaveToThePlatform(objectApiName, read, edges);

      // 2. Anonymize, then make the emails and phone numbers left unreachable
      if (!(await this.anonymizePage(objectApiName, batch, rules))) {
        state.notSent = this.ofThePlan(objectApiName, totalRecords - offset);
        break;
      }

      // 3. Remap, link and insert
      await this.writeBatch(objectApiName, batch, edges, state);

      offset += advance;

      // 4. Emit node-progress
      progress(offset);
      if (last) break;
    }

    return finish();
  }

  /**
   * Anonymize a page of records in place, the encrypted fields read masked
   * left out: by the rules, then their emails and phone numbers, and last,
   * where the run reads them, their texts of one line, which are given what
   * the record ends with. The process is given back between two records.
   *
   * @returns Whether the page can be written: false once the run is stopped,
   *   some of its records anonymized and others not.
   */
  private async anonymizePage(
    objectApiName: ApiName,
    rows: Record<string, unknown>[],
    rules: AnonymizationRule[],
  ): Promise<boolean> {
    const each = <T>(work: RecordByRecord<T>): Promise<T> =>
      lettingOthersAnswer(work, async () => {
        if (await this.checkPause()) throw new StoppedBetweenRecords();
      });
    try {
      await this.anonymizeEach(objectApiName, rows, rules, each);
    } catch (err: unknown) {
      if (err instanceof StoppedBetweenRecords) return false;
      throw err;
    }
    return true;
  }

  /** {@link anonymizePage}, each of its passes over the records done by `each`. */
  private async anonymizeEach(
    objectApiName: ApiName,
    rows: Record<string, unknown>[],
    rules: AnonymizationRule[],
    each: <T>(work: RecordByRecord<T>) => Promise<T>,
  ): Promise<void> {
    await this.readMasked?.takeOutOf(objectApiName, rows, () =>
      this.creatableFieldsOf(objectApiName),
    );
    const wroteOver = this.duplicatesOfOthers.before(rows);
    const redactTexts = await this.oneLineTexts?.take(objectApiName, rows);
    const { describeFields, anonymizer } = this.deps;
    const onTarget = await onTheTargetsUniqueFields(rules, objectApiName, describeFields);
    await this.picklists.anonymizedWith(objectApiName, rows, this.recordTypeMappings, () =>
      each(
        forEachRecord(rows, (row) => {
          anonymizer.anonymize([row], onTarget, objectApiName);
        }),
      ),
    );
    const neutralize = await this.neutralizerOf(objectApiName, rows);
    if (neutralize) await each(forEachRecord(rows, neutralize));
    if (redactTexts) await each(redactTexts());
    wroteOver();
  }

  /**
   * What neutralizes the emails and phone numbers of a page's records, in place:
   * every address under `.invalid`, every number a fictional one. A run into
   * a sandbox whose record-triggered flows email and text the contacts they
   * are written for copied real people, reachable from the sandbox: a
   * compliance framework was asked for at a step of its own, and "None —
   * transfer data as-is" was the default. Nothing for a run that keeps them,
   * or whose target cannot be described: the fields are found by the
   * target's types.
   */
  private async neutralizerOf(
    objectApiName: ApiName,
    rows: Record<string, unknown>[],
  ): Promise<((row: Record<string, unknown>) => void) | undefined> {
    const { contactPoints } = this;
    const describe = this.deps.describeFields;
    if (!contactPoints || !describe || rows.length === 0) return undefined;
    const fields = await describe(objectApiName).catch(() => undefined);
    return (fields && contactPoints.forObject(objectApiName, fields)) ?? undefined;
  }

  /**
   * What the run neutralized, kept on its result, nothing for a run that kept
   * them; the texts of one line it read, with the names it read them for; and
   * the encrypted fields it left out.
   */
  private reportAnonymized(result: ExecutionResult): void {
    if (this.contactPoints) result.contactPoints = this.contactPoints.report();
    Object.assign(result, this.own?.said());
    Object.assign(result, this.oneLineTexts?.report(), this.readMasked?.report());
  }

  /**
   * The next records of an object: a page of its table after the id the last
   * page ended on, or — for a parent the plan reads by id — the records of its
   * ids from `offset`, with how far that moves the read and the id the next
   * page of the table starts after. An id whose record is gone moves it all
   * the same.
   *
   * No more than `left` records: what the object is held to, less what the
   * run already read. A page was the batch size whatever was left, and the
   * run wrote all of it: held to one lead, a run wrote 200, past what its
   * gate had counted. A row the source sends past it is not taken.
   *
   * @param left - The records of the object the run has still to read.
   */
  private async readPage(
    objectApiName: ApiName,
    offset: number,
    after: string | undefined,
    left: number,
  ): Promise<{
    rows: Record<string, unknown>[];
    advance: number;
    next: string | undefined;
    /** No page can follow this one. */
    last: boolean;
  }> {
    const size = Math.max(0, Math.min(this.batchSize, left));
    if (size === 0) return { rows: [], advance: 0, next: after, last: true };
    const ids = this.parentIds.get(objectApiName);
    if (ids && this.deps.queryByIds) {
      const chunk = ids.slice(offset, offset + Math.min(size, IDS_PER_READ));
      if (chunk.length === 0) return { rows: [], advance: 0, next: after, last: true };
      return {
        rows: await this.deps.queryByIds(objectApiName, chunk),
        advance: chunk.length,
        next: after,
        last: false,
      };
    }
    const rows = (await this.deps.query(objectApiName, after, size)).slice(0, size);
    const lastId = rows.at(-1)?.['Id'];
    // A page whose last row carries no id gives the next nowhere to start:
    // read again from the first, it would write the same rows twice.
    return {
      rows,
      advance: rows.length,
      next: typeof lastId === 'string' ? lastId : after,
      last: rows.length > 0 && typeof lastId !== 'string',
    };
  }

  /**
   * The records of a page a copy may send: those the platform writes itself
   * are left out — see `writtenByThePlatform` — and so are those that name
   * one left out in a lookup they may not leave empty, noted for the run.
   *
   * Autopilot reads whole tables. Sent, a tracked change is refused, "Cannot
   * directly insert FeedItem with type TrackedChange", and a comment on it
   * goes without the feed item it answers, which it may not leave empty. Nor
   * does one that names a user there: Autopilot copies none and looks for none
   * in the target, and the relation of an event to a user it invites went
   * without the user, for the target to refuse.
   */
  private leaveToThePlatform(
    objectApiName: string,
    records: Record<string, unknown>[],
    edges: readonly AutopilotEdge[],
  ): Record<string, unknown>[] {
    const required = new Set(
      edges
        .filter(
          (edge) =>
            edge.to === objectApiName &&
            (edge.required || isPlatformRequiredField(edge.to, edge.fieldApiName)),
        )
        .map((edge) => edge.fieldApiName),
    );
    // An owner is the target's to give; an event's relation says whom it is
    // to, whatever a describe says of the field.
    required.delete('OwnerId');
    if (objectApiName === EVENT_RELATION) required.add(TIED_TO);
    const kept = this.leftToThePlatform
      .keep(objectApiName, records, [...required])
      .filter((record) => {
        const through = [...required].find((field) => namesAUser(record[field]));
        if (through === undefined) return true;
        const why = { rows: A_USER, through };
        this.leftToThePlatform.leaveOutAs(objectApiName, String(record['Id']), why);
        return false;
      });
    if (this.leftOutOfThePlan?.ofThePlatform.some((left) => left.objectApiName === objectApiName)) {
      this.leftAsPlanned(objectApiName, records.length - kept.length);
    }
    return kept;
  }

  /**
   * The relations of emails, of `rows`, tied to a record the target holds:
   * the copy of the one the source's names, or one under its own id, noted in
   * `underTheSameId`. The others are left to the platform: see
   * `untiedRelations`. Not sent either, those of an address their email goes
   * in without, once the task it names is written.
   */
  private async leaveUntied(
    read: Record<string, unknown>[],
    state: ObjectState,
    underTheSameId: Set<Record<string, unknown>>,
  ): Promise<Record<string, unknown>[]> {
    const { lists = [], tiedToNobody } = this.leftOutOfThePlan ?? {};
    const rows = read.filter((record) => {
      const id = String(record['Id']);
      if (relationLeftOut(lists, record) || tiedToNobody?.has(id)) {
        this.leftAsPlanned(EMAIL_RELATION, 1);
      }
      if (!this.emailTasks.unlisted.has(id)) return true;
      this.leftToThePlatform.leaveOutAs(EMAIL_RELATION, id, emailRelationUntied('address'));
      return false;
    });
    const writable = await this.creatableFieldsOf(EMAIL_RELATION);
    const target = this.deps.queryTarget;
    const relations = rows.map((record) => {
      const read = record[TIED_TO];
      const copyOf = (parent: string) =>
        this.deps.remapper.getTargetId(parent as ApiName, String(read));
      return { sent: { [TIED_TO]: copyOf(CONTACT) ?? copyOf('Lead') }, read };
    });
    const untied = await untiedRelations(
      relations,
      target
        ? (soql) => {
            state.apiCallsUsed++;
            return target(soql);
          }
        : undefined,
      writable?.has(TIED_TO) ?? true,
    );
    return rows.filter((record, index) => {
      const why = untied.get(index);
      if (why) this.leftToThePlatform.leaveOutAs(EMAIL_RELATION, String(record['Id']), why);
      else if (relations[index].sent[TIED_TO] === record[TIED_TO]) underTheSameId.add(record);
      return why === undefined;
    });
  }

  /**
   * Give each price that uses the standard one the amount the target holds
   * that one at, the only one it takes (`standardPriceAmounts.ts`): the
   * standard prices of the run went in before, in calls of their own.
   */
  private async takeStandardAmounts(
    objectApiName: ApiName,
    payload: Record<string, unknown>[],
    fields: ReadonlySet<string> | null,
    query: SoqlQuery | undefined,
  ): Promise<void> {
    const standardBook = this.standardPricebook?.target;
    const { runningUser } = this.deps;
    const { taken, unread } = await new StandardAmounts({
      query,
      ...(runningUser ? { runningUser } : {}),
      ...(standardBook === undefined ? {} : { standardBook }),
    }).take(objectApiName, payload, fields ? { fields } : {});
    this.prices.noteAtStandard(taken);
    for (const note of standardAmountsUnreadNotes(unread)) {
      logger.warn(`[autopilot] ${objectApiName}: ${note}`);
    }
  }

  /**
   * Write one batch of source records: remap their lookups, link the records
   * the target already holds, insert the rest, and map every source id the
   * target now has a record for — written or already there — for the
   * children still to come.
   */
  private async writeBatch(
    objectApiName: ApiName,
    batch: Record<string, unknown>[],
    edges: AutopilotEdge[],
    state: ObjectState,
  ): Promise<void> {
    const mappings: Array<[string, string]> = [];
    this.shortOfRows.read(objectApiName, batch);
    this.neverRead.read(objectApiName, batch);

    // The standard price book is matched, never inserted — mapped already.
    let rows = batch;
    const standardBook = this.standardPricebook;
    if (objectApiName === PRICEBOOK_OBJECT && standardBook) {
      rows = batch.filter((record) => record['Id'] !== standardBook.source);
      state.linked += batch.length - rows.length;
    }
    // A record on a record type the running user cannot use is held back
    // first, whatever its parents: it would be refused with them in the
    // target, and what it needs is a change there.
    rows = this.holdOnClosedRecordTypes(objectApiName, rows, state);
    // An email's relation goes tied to a record the target holds, or is left
    // to the platform, before one naming a refused contact is counted refused.
    const underTheSameId = new Set<Record<string, unknown>>();
    if (objectApiName === EMAIL_RELATION) {
      rows = await this.leaveUntied(rows, state, underTheSameId);
    }
    // A record naming one the run could not write, or did not, stays out with it.
    rows = await this.holdBehindRefusedParents(objectApiName, rows, edges, state);
    // And of a fitted plan, a record naming one the fit cut.
    rows = this.holdBehindCutParents(objectApiName, rows, state);
    // An email on a case names its task, which the task node still to come
    // would leave without an id in the target: it waits for it. The others go
    // now, and the platform writes their tasks as it takes them.
    // Nor does one a relation is to tie to somebody: it goes in without the
    // task it names, which the platform deletes as it ties the email.
    const tied =
      objectApiName === EMAIL_MESSAGE ? await this.emailsToBeTied(rows, state) : new Set<string>();
    if (objectApiName === EMAIL_MESSAGE) {
      const read = rows.length;
      rows = this.holdEmailsForTheirTask(rows, tied);
      state.waiting += read - rows.length;
    }
    // A person account's contact is the platform's, written with its account:
    // linked to, never sent.
    if (objectApiName === CONTACT) rows = await this.linkPersonContacts(rows, state, mappings);
    if (rows.length === 0) {
      this.register(objectApiName, mappings);
      return;
    }

    const whom = rows.map((record) => record[TIED_TO]);
    // The post read of each entry of a feed, on the record of the source: see below.
    const posts = new Map(
      objectApiName === FEED_ITEM ? rows.map((record) => [record['Id'], { ...record }]) : [],
    );
    const remap = this.deps.remapper.remapRecords(rows, edges, objectApiName);
    // The remap empties a lookup at a record the run did not write.
    rows.forEach((record, index) => {
      if (underTheSameId.has(record)) record[TIED_TO] = whom[index];
    });
    await this.leaveToDefault(objectApiName, rows, edges, state);

    // With the fields the target will take. `Id` and `attributes` stay: the
    // insert function strips them itself, and `Id` is what maps the record.
    const writable = await this.creatableFieldsOf(objectApiName);
    let payload = writable
      ? rows.map((record) => {
          const kept: Record<string, unknown> = {};
          for (const key of Object.keys(record)) {
            if (key === 'Id' || key === 'attributes' || writable.has(key)) {
              kept[key] = record[key];
            }
          }
          return kept;
        })
      : rows;
    payload = this.translateRecordTypes(objectApiName, payload);
    /** The record read of each sent: its emails and phones are counted once it is in. */
    const readOf = new Map(payload.map((record, index) => [record, rows[index]] as const));
    // The records that go without a record type — on Master in the source,
    // or with a field the run does not write — and why: once created, they
    // hold the type the target gives the user the run writes as, which the
    // object's outcome says. By the record sent, as the filters below keep it.
    const withoutType = new Map<Record<string, unknown>, WithoutRecordTypeWhy>();
    payload.forEach((record, index) => {
      if (record['RecordTypeId'] !== undefined) return;
      const read = rows[index]?.['RecordTypeId'];
      const written = !writable || writable.has('RecordTypeId');
      withoutType.set(
        record,
        written && namesMasterRecordType(read) ? 'masterInSource' : 'notRead',
      );
    });
    // Two fields the describe calls createable that the platform takes one
    // of: an opportunity's line sent with its unit and total price was
    // refused, "only one of unit price or total price may be specified". Left
    // out before the amounts are converted, which name the fields they convert.
    for (const record of payload) {
      for (const field of exclusiveFieldsToDrop(objectApiName, record)) delete record[field];
    }
    // A currency the target does not hold active refused the record — "invalid
    // currency code: GBP" — and it was lost: it goes in the target's corporate
    // currency, its amounts converted at the source's rates.
    const currencyChanges = await this.replaceCurrencies(objectApiName, rows, payload, writable);
    for (const record of payload) this.prices.leaveListPrice(objectApiName, record);
    if (objectApiName === ACCOUNT) await this.leaveOutForAccountKind(rows, payload);
    // A picklist value the target does not take refused the record — an
    // email's, for the address it was sent from: left out, or replaced by its
    // record type's default, before the statuses a lifecycle sets aside.
    await this.picklists.settle(objectApiName, payload, {
      recordTypeIdOf: (index) => rows[index]?.['RecordTypeId'],
      writable,
      recordTypeMappings: this.recordTypeMappings,
    });
    // A lookup the platform fills in itself is neither sent nor owed to the
    // second pass: an email's task, unless the email is on a case. Sent with
    // the id read from the source, the email is refused, "you cannot modify
    // this field". See `lookupsThePlatformFills`.
    const filled = new Map<number, readonly string[]>();
    payload.forEach((record, index) => {
      const fields = lookupsThePlatformFills(objectApiName, record, tied.has(String(record['Id'])));
      for (const field of fields) delete record[field];
      if (fields.length > 0) filled.set(index, fields);
    });
    const owedBySource = await this.lookupsOwed(
      objectApiName,
      rows,
      remap.unresolved.filter(
        (lookup) =>
          !filled.get(lookup.index)?.includes(lookup.fieldApiName) &&
          !(lookup.fieldApiName === TIED_TO && underTheSameId.has(rows[lookup.index])),
      ),
      writable,
    );

    // Each read of the target counted as it is made: the lookups below ask
    // nothing when there is nothing to ask about.
    const target = this.deps.queryTarget;
    const queryTarget: SoqlQuery | undefined = target
      ? (soql) => {
          state.apiCallsUsed++;
          return target(soql);
        }
      : undefined;
    // The relation the platform made when it wrote the contact with its
    // account is the one read from the source: inserted again it is refused,
    // and the refusal names no record. Found by its account and contact, now
    // target ids, given what it lacks of the source's, and linked to.
    if (objectApiName === ACCOUNT_CONTACT_RELATION && queryTarget) {
      const direct = await this.directRelations(objectApiName, payload, readOf, queryTarget);
      for (const [index, id] of direct.linked) {
        const { Id: sourceId, [CONTACT_FIELD]: contact } = payload[index];
        if (typeof sourceId !== 'string') continue;
        mappings.push([sourceId, id]);
        // That of a contact the run wrote stands for the record it would have
        // sent, and is owed what that one would be.
        if (this.contactsCreated.has(String(contact))) {
          this.owe(objectApiName, id, owedBySource.get(sourceId));
        }
      }
      state.linked += direct.linked.size;
      if (direct.said) {
        state.directRelations = directRelationsSum(state.directRelations, direct.said);
      }
      payload = payload.filter((_, index) => !direct.linked.has(index));
    }
    // So is the relation it wrote for a task's or an event's who as it wrote
    // the activity: found by the activity and the record it names, now target
    // ids. One of an address its email does not hold there is not sent, and
    // said so. See `existingActivityRelations`.
    if (ACTIVITY_OF_RELATION[objectApiName] !== undefined && queryTarget) {
      const { held, untied } = await existingActivityRelations(queryTarget, objectApiName, payload);
      for (const [index, id] of held) {
        const sourceId = payload[index]['Id'];
        if (typeof sourceId === 'string') mappings.push([sourceId, id]);
      }
      for (const [index, why] of untied) {
        this.leftToThePlatform.leaveOutAs(objectApiName, String(payload[index]['Id']), why);
      }
      state.linked += held.size;
      await this.giveFlagsBack(
        objectApiName,
        [...held].map(([index, id]) => [payload[index], id] as const),
        state,
      );
      payload = payload.filter((_, index) => !held.has(index) && !untied.has(index));
    }
    // The task the platform wrote with one of the run's emails, or as it tied
    // one to its contact, is the one read from the source: linked to, never
    // sent a second time.
    if (objectApiName === TASK && queryTarget) {
      const linked = await this.linkTasksOfTheEmails(
        payload,
        readOf,
        owedBySource,
        queryTarget,
        state,
      );
      for (const [sourceId, id] of linked) mappings.push([sourceId, id]);
      state.linked += linked.size;
      payload = payload.filter((record) => !linked.has(String(record['Id'])));
    }
    // So is the post it added to a feed as it took a record of the run or an
    // email: see `FeedPostsOfTheRun`.
    if (objectApiName === FEED_ITEM && queryTarget) {
      const held = await this.feedPosts.held(queryTarget, objectApiName, payload, {
        rows: payload.map((record) => posts.get(record['Id']) ?? record),
        copyOf: (sourceId) =>
          OBJECTS_TOLD_OF.map((name) =>
            this.deps.remapper.getTargetId(name as ApiName, sourceId),
          ).find((id) => id !== undefined),
        ...tellOfIn(this.deps.querySource),
      });
      for (const [index, id] of held) {
        const sourceId = payload[index]['Id'];
        if (typeof sourceId === 'string') mappings.push([sourceId, id]);
      }
      state.linked += held.size;
      this.postsLinked += held.size;
      payload = payload.filter((_, index) => !held.has(index));
    }
    if (payload.length === 0) {
      this.register(objectApiName, mappings);
      return;
    }

    await this.takeStandardAmounts(objectApiName, payload, writable, queryTarget);
    const drafts = await this.startAsDrafts(objectApiName, payload);
    // Said only of an object of the target with a type besides Master.
    const givenRule = withoutType.size > 0 ? await this.givenRuleOf(objectApiName) : undefined;
    const { outcomes, refused } = await this.sendFormsAgain(
      objectApiName,
      payload,
      await this.insertSendingLocksAgain(objectApiName, payload, state),
      state,
    );

    const keyPrefix = await this.keyPrefixOf(objectApiName);
    const heldByAKey = isHeldByAKey(objectApiName);
    const ofOthers = await this.duplicatesOfOthers.among({
      objectApiName,
      rows,
      payload,
      outcomes,
      keyPrefix,
      query: queryTarget,
    });
    const byNaturalKey: Array<{
      payload: Record<string, unknown>;
      sourceId: string | undefined;
      outcome: SaveOutcome;
    }> = [];
    payload.forEach((record, index) => {
      const sourceId = typeof record['Id'] === 'string' ? record['Id'] : undefined;
      const outcome = outcomes[index];
      if (!outcome) {
        this.refuse(objectApiName, sourceId, state, undefined);
        return;
      }
      // The stop came between two calls of the batch, before this one's.
      if (outcome === NEVER_SENT) {
        state.notSentOfABatch++;
        return;
      }
      if (outcome.success) {
        state.written++;
        this.contactPoints?.wrote(objectApiName, readOf.get(record) ?? record, {
          sent: record,
          refused: refused.get(record),
          writable: writable ?? undefined,
        });
        if (objectApiName === CONTACT && outcome.id) this.contactsCreated.add(outcome.id);
        if (outcome.id) this.feedPosts.wrote(objectApiName, outcome.id);
        const withoutWhy = givenRule ? withoutType.get(record) : undefined;
        if (givenRule && withoutWhy) {
          this.countCreatedWithoutRecordType(objectApiName, givenRule, withoutWhy, outcome.id);
        }
        this.picklists.wrote(objectApiName, record);
        const currencyChange = currencyChanges.get(record);
        this.currencyChanges.add(objectApiName, currencyChange);
        if (currencyChange && outcome.id) {
          this.currencyChangesByWrittenId.set(outcome.id, currencyChange);
        }
        if (outcome.id) this.prices.noteWritten(objectApiName, outcome.id, record);
        if (sourceId && outcome.id) {
          mappings.push([sourceId, outcome.id]);
          if (objectApiName === EMAIL_MESSAGE) this.emailTasks.wrote(sourceId, outcome.id);
        }
        const status = drafts.get(index);
        if (status && outcome.id) {
          this.deferredStatuses.push({
            objectApiName,
            id: outcome.id,
            sourceId: sourceId ?? '',
            status,
            draft: String(record['Status']),
          });
        }
        // Only a record the run wrote owes a lookup: one the target already
        // held is linked to, and never written to.
        if (sourceId && outcome.id) {
          this.owe(objectApiName, outcome.id, owedBySource.get(sourceId));
        }
        return;
      }
      // Refused on a value of the run's own, or on a fictional number another
      // person holds: the record named is not this one's.
      const ofAnother = ofOthers.get(index);
      if (ofAnother) {
        this.refuse(objectApiName, sourceId, state, ofAnother);
        return;
      }
      // Refused because the target holds the record, and says which: its
      // children link to it, and nothing is written to it.
      const existing = existingRecordOf(outcome, keyPrefix);
      if (existing.kind === 'linked') {
        state.linked++;
        if (sourceId) mappings.push([sourceId, existing.id]);
        return;
      }
      if (existing.kind === 'unidentified' && heldByAKey && queryTarget) {
        // Settled below: the record may be found by its key.
        byNaturalKey.push({ payload: record, sourceId, outcome });
        return;
      }
      this.refuse(objectApiName, sourceId, state, outcome);
    });

    if (queryTarget && byNaturalKey.length > 0) {
      // Not read, the duplicates stay refused with the target's words, and
      // what the call wrote stays the run's.
      const found = await recordsHeldByKey(
        queryTarget,
        objectApiName,
        byNaturalKey.map((d) => d.payload),
        (await this.creatableFieldsOf(objectApiName)) ?? undefined,
      ).catch((err: unknown): undefined[] => {
        logger.warn('Autopilot could not look up the records the target holds under a key', {
          objectApiName,
          error: extractErrorMessage(err),
        });
        return [];
      });
      byNaturalKey.forEach((duplicate, index) => {
        const id = found[index];
        if (id && duplicate.sourceId) {
          state.linked++;
          mappings.push([duplicate.sourceId, id]);
          return;
        }
        this.refuse(objectApiName, duplicate.sourceId, state, duplicate.outcome);
      });
    }

    this.register(objectApiName, mappings);
  }

  /** One insert call; one that lost its answer once it was out is noted, and thrown on. */
  private async insertRows(
    objectApiName: string,
    records: Record<string, unknown>[],
  ): Promise<SaveOutcome[]> {
    const send = (): Promise<SaveOutcome[]> => this.deps.insert(objectApiName, records);
    try {
      return await (this.kept?.insert(objectApiName, records, send) ?? send());
    } catch (err: unknown) {
      if (whatTheWriteLeft(err) === 'may-have-written') {
        const rows = records.length;
        const inAll = (this.lostInserts.get(objectApiName)?.inAll ?? 0) + rows;
        this.lostInserts.set(objectApiName, { thrown: err, rows, inAll });
      }
      throw err;
    }
  }

  /**
   * Insert records in calls no limit of the target's automation refuses, as
   * {@link AutopilotCalls.send} sends them, each call counted into `state`.
   */
  private insertInCalls(
    objectApiName: string,
    records: Record<string, unknown>[],
    state: ObjectState,
  ): Promise<SaveOutcome[]> {
    return this.calls.send({
      op: 'insert',
      objectApiName,
      records,
      maxSize: this.batchSize,
      send: (name, part) => {
        state.apiCallsUsed++;
        return this.insertRows(name, part);
      },
      stopped: () => this.checkPause(),
    });
  }

  /** Update records of the target the same way, each call told to `sent`. */
  private updateInCalls(
    update: UpdateFn,
    objectApiName: string,
    records: Record<string, unknown>[],
    sent: () => void,
  ): Promise<SaveOutcome[]> {
    return this.calls.send({
      op: 'update',
      objectApiName,
      records,
      maxSize: this.batchSize,
      send: (name, part) => {
        sent();
        const send = (): Promise<SaveOutcome[]> => update(name, part);
        return this.kept?.update(name, part, send) ?? send();
      },
      stopped: () => this.checkPause(),
    });
  }

  /**
   * What the run's calls came to, what a limit of the target's automation cost
   * it, how many records never went in one, and whether one lost its answer —
   * said of a run the user stopped too: its checkpoint was deleted while the
   * target held a record.
   */
  private reportCalls(result: ExecutionResult): void {
    sayNotSent(result);
    if (this.lostInserts.size > 0) result.mayHaveWritten = true;
    for (const [objectApiName, { inAll }] of this.lostInserts) {
      const outcome = result.objectOutcomes?.[objectApiName];
      if (outcome) Object.assign(outcome, { mayHaveWritten: true, unanswered: inAll });
    }
    result.apiCallsUsed = (result.apiCallsUsed ?? 0) + this.updateCalls + this.picklists.requests;
    const smallerCalls = this.calls.smallerCalls();
    if (smallerCalls.length > 0) result.smallerCalls = smallerCalls;
  }

  /**
   * Insert a batch, then send again the records the target refused because
   * it could not lock a record their write needed: those alone, after a wait
   * that doubles each time, three times at most (`sendLockedRowsAgain`), a
   * pause waited out and a stop sending nothing more. One outcome per record,
   * in order, a record sent again holding its last; one still refused for
   * the lock says how many times it went.
   *
   * A record refused so was not written, the call committing each record on
   * its own: contacts written under an account other writes held were
   * refused, and the lock's hint said to run again. Run again whole, it
   * writes every other record a second time, until the first run is deleted
   * with `sandforge sync --remove`.
   */
  private async insertSendingLocksAgain(
    objectApiName: string,
    payload: Record<string, unknown>[],
    state: ObjectState,
  ): Promise<SaveOutcome[]> {
    const insert = (name: string, records: Record<string, unknown>[]): Promise<SaveOutcome[]> =>
      this.insertInCalls(name, records, state);
    const outcomes = await insert(objectApiName, payload);
    const again = await sendLockedRowsAgain<SaveOutcome>({
      outcomes: outcomes.slice(0, payload.length),
      locked: (outcome) =>
        !outcome.success && refusedForALock(outcome.errors, outcome.errorDetails),
      written: (outcome) => outcome.success,
      // A call sent again that throws leaves its records refused with what it
      // threw, as an update's does: thrown on, it took with it the answers of
      // the first call, whose records are in the target, uncounted and unmapped.
      send: async (at) =>
        untilTheStop(
          await refusedWhenItThrows(
            insert,
            objectApiName,
            at.map((i) => payload[i]),
          ),
        ),
      note: stillLocked,
      wait: async (ms) => {
        await this.wait(ms);
        // A pause holds the records here, as it holds the next batch.
        await this.checkPause();
      },
      stopped: () => this.stopped(),
    });
    if (again.refused === 0) return outcomes;
    state.sentAgainForALock = {
      rows: state.sentAgainForALock.rows + again.sentAgain,
      written: state.sentAgainForALock.written + again.written,
      stillLocked: state.sentAgainForALock.stillLocked + again.stillLocked,
    };
    logger.info(`[autopilot] ${objectApiName}: ${lockedRowsLine('record(s)', again) ?? ''}`);
    return [...again.outcomes, ...outcomes.slice(payload.length)];
  }

  /**
   * Send again the records a validation rule of the target refused on an
   * address or a number the run made unreachable, and on nothing else: each
   * time with the next form of the fields it named, or of those its formula
   * reads when it named none of them (`refusingRules.ts`), as unreachable — an
   * address under `.test`, a number in another layout of the same fictional
   * one (`contactPointForms`) — and, once every form of a field is refused,
   * without it, unless the target requires it. One refused for an address the
   * target takes for none goes again without it, whether the run made it
   * unreachable or kept it as read, and one refused for the value of a list
   * without that value, or with the first its record type takes in a field the
   * target requires: the target names one refusal at a time, and each is
   * answered in its turn, whatever came before (`valuesInTurn.ts`). One outcome
   * per record, in order, a record sent again holding its last; and what each
   * record written went in with, by the record.
   *
   * Run into a client sandbox, its rules refused the address under `.invalid`
   * and the fictional phone, and the contact was not written: a run sends no
   * record again without the other fields a rule refused, and nothing said that
   * a form of the same unreachable value would have been taken. A record refused
   * for anything else stays refused, with the target's words.
   *
   * The records are changed in place, as they were sent: what the write keeps
   * of each, by the record, holds.
   */
  private async sendFormsAgain(
    objectApiName: string,
    payload: Record<string, unknown>[],
    outcomes: SaveOutcome[],
    state: ObjectState,
  ): Promise<{
    outcomes: SaveOutcome[];
    refused: ReadonlyMap<Record<string, unknown>, readonly FormOutcome[]>;
  }> {
    const refused = new Map<Record<string, unknown>, readonly FormOutcome[]>();
    if (outcomes.every((outcome) => outcome?.success !== false)) return { outcomes, refused };
    // Kept as read, nothing but a value the target takes in no record is left out.
    if (!this.contactPoints && !outcomes.some((o) => o && refusedForAValue(o.errorDetails))) {
      return {
        outcomes: await this.picklists.saidOfTheRefused(objectApiName, payload, outcomes),
        refused,
      };
    }
    const fields = await this.deps.describeFields?.(objectApiName).catch(() => undefined);
    const unreachable =
      this.contactPoints && fields ? unreachableFieldsOf(fields, {}, true) : undefined;
    const fieldOf = (field: string): UnreachableField | undefined => unreachable?.(field);
    const required = fields && requiredFieldsOf(fields);
    const rules = this.refusingRules;
    const merged = [...outcomes];
    const tried = payload.map((): FormsTried => new Map());
    const leftOut = payload.map((): FieldToLeaveOut[][] => []);
    /** One whose forms, not its times sent again, say when to stop. */
    const isOther = ({ field }: FieldToLeaveOut): boolean => fieldOf(field) === undefined;
    const byItsWords = payload.map((): string | undefined => undefined);
    const asRefused = (outcome: SaveOutcome, record: Record<string, unknown>): RefusedRow => ({
      objectApiName,
      details: outcome.errorDetails,
      payload: record,
      fieldOf,
      contactPointsOnly: true,
    });
    // Each write gives a record another form of a field, or takes a field off it.
    while (!this.stopped()) {
      const at: number[] = [];
      await rules.load(
        payload.flatMap((record, index) => {
          const outcome = merged[index];
          return !outcome || outcome.success ? [] : [asRefused(outcome, record)];
        }),
      );
      for (const [index, outcome] of merged.entries()) {
        const record = payload[index];
        if (!outcome || outcome.success || !record) continue;
        const refusedRow = asRefused(outcome, record);
        const step = goesAgainWith(refusedRow, {
          named: (details) =>
            valuesRefused(details, record, {
              fieldOf,
              ...(required ? { required } : {}),
              givesRequiredLists: true,
            }),
          tried: tried[index],
          rules,
        });
        byItsWords[index] = step
          ? undefined
          : readByItsWordsNote(refusedRow, { tried: tried[index], rules });
        const before = leftOut[index].map((left) => left.filter(isOther));
        if (!step || kindSpent(step.leftOut.filter(isOther), before)) continue;
        const lists = step.leftOut.filter(isOfAList);
        if (!(await this.picklists.leaveOutRefused(objectApiName, record, lists))) continue;
        for (const left of step.leftOut) if (!isOfAList(left)) delete record[left.field];
        Object.assign(record, step.forms);
        leftOut[index].push(step.leftOut);
        at.push(index);
      }
      if (at.length === 0) break;
      const answers = await refusedWhenItThrows(
        (name, records) => this.insertInCalls(name, records, state),
        objectApiName,
        at.map((index) => payload[index]),
      );
      at.forEach((index, position) => {
        const answer = answers[position];
        // One the stop came before keeps the rule's refusal: it went once.
        if (answer && answer !== NEVER_SENT) merged[index] = answer;
      });
    }
    merged.forEach((outcome, index) => {
      // Said after the error alone: the refusal is told which rule it is of by
      // the words of its details, which stay the target's own.
      if (outcome && byItsWords[index] !== undefined) {
        merged[index] = { ...outcome, errors: saidAfter(outcome.errors, byItsWords[index]) };
      }
      // Those of a list are said with the picklist values the run changed.
      const left = leftOut[index].flat().filter((field) => !isOfAList(field));
      if (!outcome?.success || (tried[index].size === 0 && left.length === 0)) return;
      refused.set(payload[index], formsOutcome(tried[index], left, fieldOf));
      const asRead = left.filter(isOther);
      if (asRead.length === 0) return;
      state.writtenWithoutFields = addWrittenWithoutFields(state.writtenWithoutFields, {
        rows: 1,
        fields: asRead.map((field) => ({ ...field, rows: 1 })),
      });
    });
    return {
      outcomes: await this.picklists.saidOfTheRefused(objectApiName, payload, merged),
      refused,
    };
  }

  /**
   * Update records of the run's own — a lookup filled by the second pass, a
   * status given back, a relation of a contact given its fields — then send again, as {@link insertSendingLocksAgain}
   * does, those the target refused because it could not lock a record their
   * write needed. One outcome per record, in order; a call that throws is
   * every record of it refused with what it threw, and none sent again.
   *
   * Sent once, a record refused so kept its lookup empty or stayed a draft,
   * and the lock's hint said to run again: run again whole, it wrote every
   * record a second time to give one lookup back.
   *
   * @param what - What the records sent are, for the log: `lookup update(s)`.
   */
  private async updateSendingLocksAgain(
    update: UpdateFn,
    objectApiName: string,
    records: Record<string, unknown>[],
    what: string,
  ): Promise<SaveOutcome[]> {
    const send: UpdateFn = (name, part) =>
      this.updateInCalls(update, name, part, () => this.updateCalls++);
    // A call that threw answers under no code, and is never taken for a lock.
    const outcomes = await refusedWhenItThrows(send, objectApiName, records);
    const again = await sendLockedRowsAgain<SaveOutcome>({
      outcomes: outcomes.slice(0, records.length),
      locked: (outcome) =>
        !outcome.success && refusedForALock(outcome.errors, outcome.errorDetails),
      written: (outcome) => outcome.success,
      send: async (at) =>
        untilTheStop(
          await refusedWhenItThrows(
            send,
            objectApiName,
            at.map((i) => records[i]),
          ),
        ),
      note: stillLocked,
      wait: async (ms) => {
        await this.wait(ms);
        await this.checkPause();
      },
      stopped: () => this.stopped(),
    });
    if (again.refused === 0) return outcomes;
    logger.info(`[autopilot] ${objectApiName}: ${lockedRowsLine(what, again) ?? ''}`);
    return [...again.outcomes, ...outcomes.slice(records.length)];
  }

  /**
   * {@link updateSendingLocksAgain}, each value given only where its record
   * still holds what the run, or the platform, left there (`OwnRecords`): what
   * someone typed since stays, and the result names it.
   *
   * @param asLeft - What tells what was left in a field: nothing, unless said.
   */
  private async updateOwn(
    update: UpdateFn,
    objectApiName: string,
    records: readonly Record<string, unknown>[],
    what: string,
    asLeft?: AsLeft,
  ): Promise<Array<SaveOutcome & Pick<OwnRecordUpdated, 'nothingLeft' | 'kept'>>> {
    const { own } = this;
    if (!own) return this.updateSendingLocksAgain(update, objectApiName, [...records], what);
    /** The records the stop came before: answered for by none, and told from those refused. */
    const unsent = new Set<unknown>();
    const answers = await own.update(
      objectApiName,
      records,
      async (rows, condition) => {
        const held: UpdateFn = condition ? (name, part) => update(name, part, condition) : update;
        const outcomes = await this.updateSendingLocksAgain(held, objectApiName, rows, what);
        rows.forEach(({ Id: id }, at) => {
          if (outcomes[at] === NEVER_SENT) unsent.add(id);
        });
        return outcomes;
      },
      asLeft ? { asLeft } : {},
    );
    return answers.map((answer, at) =>
      unsent.has(records[at]['Id']) ? NEVER_SENT : { id: '', ...answer },
    );
  }

  /**
   * Link the relations of a page to those the platform made of the same
   * contacts and accounts, given the source's fields they lack
   * (`linkDirectRelations`). A record of them locked by another write is sent
   * again, as the run's other updates are; none is sent after a stop.
   *
   * @param readOf - The record read of each of the page: the emails and phones
   *   of one are counted once its relation took them.
   */
  private async directRelations(
    objectApiName: string,
    page: Record<string, unknown>[],
    readOf: ReadonlyMap<Record<string, unknown>, Record<string, unknown>>,
    query: SoqlQuery,
  ): Promise<DirectRelationsLinked> {
    const { update } = this.deps;
    const fixed = await this.deps
      .describeFieldsFixedAtInsert?.(objectApiName)
      .catch(() => undefined);
    return linkDirectRelations({
      page,
      created: this.contactsCreated,
      query,
      clock: this.targetClock,
      onGiven: (at, sent) =>
        this.contactPoints?.wrote(objectApiName, readOf.get(page[at]) ?? page[at], { sent }),
      ...(fixed ? { fixed } : {}),
      ...(update
        ? {
            // The first call's own check: a pause waited out, a stop obeyed.
            update: async (records, condition) =>
              (await this.checkPause())
                ? []
                : untilTheStop(
                    await this.updateSendingLocksAgain(
                      (name, part) => update(name, part, condition),
                      objectApiName,
                      records,
                      'relation update(s)',
                    ),
                  ),
          }
        : {}),
    });
  }

  /**
   * Give the relations linked to in place of rows read the flags the rows
   * carried and the platform's relation lacks — an event's who the event also
   * invites — and the invitee's answer, its status, response and when it
   * responded, where the target's describe lets an update set them, and count
   * what it could not give. See `giveLinkedRelationsTheirFlags`. A run given
   * no update of the target asks nothing; a run stopped sends no update after
   * the stop.
   */
  private async giveFlagsBack(
    objectApiName: string,
    linked: ReadonlyArray<readonly [Record<string, unknown>, string]>,
    state: ObjectState,
  ): Promise<void> {
    const update = this.deps.update;
    if (!update || linked.length === 0 || !FLAGS_THE_PLATFORM_LEAVES[objectApiName]) return;
    const fixed = await this.deps
      .describeFieldsFixedAtInsert?.(objectApiName)
      .catch(() => undefined);
    const without = await relationsLeftWithoutFields(
      objectApiName,
      linked,
      (field) => !fixed?.has(field),
      async (records) =>
        // Those the stop came before are not answered for: said as the stop's.
        untilTheStop(
          await this.updateOwn(
            update,
            objectApiName,
            records,
            'relation update(s)',
            asThePlatformLeft,
          ),
        ),
      () => this.stopped(),
    );
    if (without.length > 0) state.linkedWithout = linkedWithoutSum(state.linkedWithout, without);
  }

  /**
   * The emails of a page to write now: an email on a case that names a task
   * waits for the task node's turn, while it is still to come and the run
   * copies tasks (`waitsForItsTask`) — unless a relation is to tie it. The
   * task each names is noted for the task node, which links those the platform
   * wrote.
   */
  private holdEmailsForTheirTask(
    rows: Record<string, unknown>[],
    tied: ReadonlySet<string>,
  ): Record<string, unknown>[] {
    if (this.taskTurnOver || !this.planned.has(TASK)) return rows;
    const now: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (!tied.has(String(row['Id'])) && waitsForItsTask(row)) this.emailsAfterTheirTask.push(row);
      else now.push(row);
    }
    return now;
  }

  /** Whether the run ties its emails to the people their relations name. */
  private get tiesEmails(): boolean {
    return this.planned.has(EMAIL_RELATION) && !this.skippedObjects.has(EMAIL_RELATION);
  }

  /**
   * The emails of a page, by their source ids, that a relation of the run is
   * to tie to a contact, a lead or a user: written, as those that waited, once
   * the tasks are in, a tied email had its task deleted as it was tied.
   */
  private async emailsToBeTied(
    rows: readonly Record<string, unknown>[],
    state: ObjectState,
  ): Promise<ReadonlySet<string>> {
    this.emailTasks.read(rows);
    if (this.taskTurnOver || !this.tiesEmails || !this.planned.has(TASK)) return new Set();
    const { querySource, queryTarget, remapper } = this.deps;
    const counted =
      (query: SoqlQuery): SoqlQuery =>
      (soql) => {
        state.apiCallsUsed++;
        return query(soql);
      };
    const copyOf = (id: string): string | undefined =>
      remapper.getTargetId(CONTACT, id) ?? remapper.getTargetId('Lead' as ApiName, id);
    return this.emailTasks.tiedAmong(
      rows,
      async (emails) => {
        if (!querySource) throw new Error('the run asks its source nothing');
        return relationsOfEmails(counted(querySource), emails);
      },
      copyOf,
      queryTarget && counted(queryTarget),
      (id) => isTiedTo(id) && (copyOf(id) !== undefined || !this.holdsBackWhatNames(id)),
    );
  }

  /**
   * Whether an id is of a contact or a lead the run set out to write and did
   * not: a relation that names one is held back (`holdBehindRefusedParents`).
   */
  private holdsBackWhatNames(id: string): boolean {
    if (this.refusedRecords.has(idKey(id))) return true;
    return isAWho(id) && this.notWrittenOf(id.startsWith('003') ? CONTACT : 'Lead') !== undefined;
  }

  /**
   * Of the tasks about to be written, those the platform wrote itself, with an
   * email the run wrote or as a relation tied one: the target's record of
   * each, by the task's source id, given by an update what the source's holds.
   * A task the platform made none for is not listed, and goes as any other;
   * the email on a case that names it, which went in without it, is owed it.
   *
   * @param readOf - The record read of each task: its emails and phones are
   *   counted once its record took them.
   * @param owed - The lookups the tasks go in without, by source id.
   */
  private async linkTasksOfTheEmails(
    tasks: readonly Record<string, unknown>[],
    readOf: ReadonlyMap<Record<string, unknown>, Record<string, unknown>>,
    owed: ReadonlyMap<string, Array<UnresolvedLookup & { unsettable?: Unsettable }>>,
    query: SoqlQuery,
    state: ObjectState,
  ): Promise<ReadonlyMap<string, string>> {
    const { update } = this.deps;
    const fixed = await this.deps.describeFieldsFixedAtInsert?.(TASK).catch(() => undefined);
    const said = await this.emailTasks.link(
      tasks.map((payload) => ({
        id: String(payload['Id']),
        source: readOf.get(payload) ?? payload,
        payload,
      })),
      {
        ties: this.tiesEmails,
        query,
        updatable: (field) => !fixed?.has(field),
        ...(update
          ? {
              update: async (records, asLeft) =>
                (await this.checkPause())
                  ? []
                  : untilTheStop(
                      await this.updateOwn(update, TASK, records, 'task update(s)', asLeft),
                    ),
            }
          : {}),
        gave: (at, sent) =>
          this.contactPoints?.wrote(TASK, readOf.get(tasks[at]) ?? tasks[at], { sent }),
        stopped: () => this.stopped(),
      },
    );
    if (said.unread !== undefined) {
      // Not looked up, the tasks go as read, and one may stand beside the
      // platform's.
      logger.warn('Autopilot could not look up the tasks written with its emails', {
        error: said.unread,
      });
    }
    this.tasksOfEmailsLinked += said.linked.size;
    if (said.without.length > 0) {
      state.linkedWithout = linkedWithoutSum(state.linkedWithout, said.without);
    }
    for (const [task, id] of said.linked) this.owe(TASK, id, owed.get(task));
    for (const [task, email] of said.withoutTheirs) {
      const lookups = await this.lookupsOwed(
        EMAIL_MESSAGE,
        [{ Id: email.source }],
        [{ index: 0, fieldApiName: EMAIL_TASK_FIELD, sourceId: task, parents: [TASK as ApiName] }],
        null,
      );
      this.owe(EMAIL_MESSAGE, email.id, lookups.get(email.source));
    }
    return said.linked;
  }

  /**
   * The task node has had its turn, whatever it wrote: the emails that
   * waited for the task each names go in, with the id that task has in the
   * target in place of the source's, and are counted with the other emails.
   * The email node is said to have completed once one of them is in.
   *
   * A page at a time, a pause honoured before each, as every other write of
   * the run: written in one call as the task node ended, they went in while
   * the run stood paused.
   */
  private async writeEmailsAfterTheirTask(
    edges: AutopilotEdge[],
    result: ExecutionResult,
  ): Promise<void> {
    this.taskTurnOver = true;
    const emails = this.emailsAfterTheirTask.splice(0, this.emailsAfterTheirTask.length);
    if (emails.length === 0) return;
    const state = emptyObjectState();
    let threw: string | undefined;
    try {
      for (let i = 0; i < emails.length; i += this.batchSize) {
        if (await this.checkPause()) {
          // Stopped before these went: out of the queue and never sent, they
          // are counted as the stop's once the run ends.
          this.emailsHeldAndNotSent += emails.length - i;
          break;
        }
        await this.writeBatch(
          EMAIL_MESSAGE as ApiName,
          emails.slice(i, i + this.batchSize),
          edges,
          state,
        );
      }
    } catch (err: unknown) {
      // The email node fails with what threw, as any other does
      // (`executeObject`): thrown on, a call the org refused whole ended the
      // run without a word of the records of every object already written.
      threw = extractErrorMessage(err);
      this.countTheThrow(EMAIL_MESSAGE, emails.length, err, state);
    }
    this.emailsHeldAndNotSent += state.notSentOfABatch;
    result.apiCallsUsed = (result.apiCallsUsed ?? 0) + state.apiCallsUsed;
    result.totalSuccess += state.written;
    result.totalFailure += state.failed;
    result.totalLinked = (result.totalLinked ?? 0) + state.linked;
    const outcomes = result.objectOutcomes ?? {};
    result.objectOutcomes = outcomes;
    const known = outcomes[EMAIL_MESSAGE];
    const refusals = new RefusalTally();
    for (const refusal of [...(known?.refusals ?? []), ...state.refusals.list()]) {
      refusals.addCounted(refusal);
    }
    const defaulted = new Map((known?.leftToDefault ?? []).map((d) => [d.field, d.count]));
    for (const [field, count] of state.defaulted) {
      defaulted.set(field, (defaulted.get(field) ?? 0) + count);
    }
    const notSent = (known?.notSent ?? 0) + (state.notSent ?? 0);
    const outcome: ObjectOutcome = {
      ...known,
      written: (known?.written ?? 0) + state.written,
      linked: (known?.linked ?? 0) + state.linked,
      failed: (known?.failed ?? 0) + state.failed,
      refusals: refusals.list(),
      ...(defaulted.size > 0
        ? { leftToDefault: [...defaulted].map(([field, count]) => ({ field, count })) }
        : {}),
      ...this.picklists.outcomeOf(EMAIL_MESSAGE),
      ...(notSent > 0 ? { notSent } : {}),
      ...(threw !== undefined ? { threw } : {}),
    };
    outcomes[EMAIL_MESSAGE] = outcome;
    // Now, or as the first of its emails went in.
    if (outcome.threw !== undefined) {
      this.notWritten.set(EMAIL_MESSAGE, 'failed');
      const done = result.completedObjects.indexOf(EMAIL_MESSAGE);
      if (done >= 0) result.completedObjects.splice(done, 1);
      if (!result.failedObjects.includes(EMAIL_MESSAGE)) result.failedObjects.push(EMAIL_MESSAGE);
      const errors = [threw ?? outcome.threw];
      if (result.nodeErrors) result.nodeErrors[EMAIL_MESSAGE] ??= errors[0];
      this.emit(
        'node-failed',
        this.makeEvent({
          type: 'node-failed' as const,
          timestamp: '',
          objectApiName: EMAIL_MESSAGE as ApiName,
          errors,
          partialSuccessCount: outcome.written,
          failureCount: outcome.failed,
          linkedCount: outcome.linked,
          refusals: outcome.refusals,
          ...(notSent > 0 ? { notSent } : {}),
        }),
      );
      return;
    }
    if (outcome.written + outcome.linked > 0 && result.failedObjects.includes(EMAIL_MESSAGE)) {
      result.failedObjects.splice(result.failedObjects.indexOf(EMAIL_MESSAGE), 1);
      delete result.nodeErrors?.[EMAIL_MESSAGE];
      result.completedObjects.push(EMAIL_MESSAGE);
    }
    this.emit(
      'node-completed',
      this.makeEvent({
        type: 'node-completed' as const,
        timestamp: '',
        objectApiName: EMAIL_MESSAGE as ApiName,
        successCount: outcome.written,
        failureCount: outcome.failed,
        linkedCount: outcome.linked,
        refusals: outcome.refusals,
        elapsedMs: 0,
        apiCallsUsed: state.apiCallsUsed,
      }),
    );
  }

  /**
   * Take out of each record the lookups at objects the run does not copy, and
   * count those that held a value.
   *
   * The rule Forge applies to a lookup no copy can remap: every object it may
   * point at is one no wave writes — a `User`, a queue, metadata — so no
   * target id will ever stand for the source's. Carried as read, the source
   * id reached a target that did not hold it: every order of a real run was
   * refused over an `OwnerId`. Left out, the platform fills the field in:
   * `OwnerId` becomes the running user, a custom lookup at a user is empty.
   * `RecordTypeId` has its own translation, by name.
   *
   * Where no describe says which fields are lookups, the ones no edge of the
   * plan stands for are carried, for the target to refuse, but an email's: it
   * takes one with the task of another org, which nobody can delete after
   * (`lookupsTaken.ts`).
   */
  private async leaveToDefault(
    objectApiName: string,
    rows: Record<string, unknown>[],
    edges: readonly AutopilotEdge[],
    state: ObjectState,
  ): Promise<void> {
    const lookups = await this.lookupsOf(objectApiName);
    if (!lookups && !takesLookupsUnchecked(objectApiName)) return;
    const remapped = new Set(
      edges.filter((edge) => edge.to === objectApiName).map((edge) => edge.fieldApiName),
    );
    const fields = lookups
      ? lookupsAtObjectsLeftOut(
          lookups.filter((lookup) => lookup.name !== 'RecordTypeId'),
          (target) => !this.planned.has(target),
        )
      : new Set<string>(EMAIL_LOOKUPS_HELD_ONLY.filter((field) => !remapped.has(field)));
    if (fields.size === 0) return;
    const writable = await this.creatableFieldsOf(objectApiName);
    for (const record of rows) {
      for (const field of fields) {
        const value = record[field];
        // Counted only when it would have been sent: an audit field the
        // target sets itself was never the run's to give.
        const held = value !== null && value !== undefined && value !== '';
        if (held && (!writable || writable.has(field))) {
          state.defaulted.set(field, (state.defaulted.get(field) ?? 0) + 1);
        }
        delete record[field];
      }
    }
  }

  /**
   * Put each record of a batch whose currency the target does not hold
   * active in another, its amounts converted into it (`replaceRowCurrency`) —
   * an opportunity's at the rates of its close date where an org holds dated
   * rates — and answer what changed, by record: counted once the target
   * takes it. A record whose currency is its parent's, which the target will
   * not take one of its own for, has its amounts converted as its parent's
   * were (`followParentCurrency`). Both orgs' currencies are read once a run,
   * the first time a record the target takes a currency of carries one; a
   * run given no read of either org, or one with a single currency, sends
   * the currency as read. Changes `payload` in place, index by index with
   * `rows`.
   */
  private async replaceCurrencies(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    payload: Record<string, unknown>[],
    writable: ReadonlySet<string> | null,
  ): Promise<Map<Record<string, unknown>, CurrencyChange>> {
    const changed = new Map<Record<string, unknown>, CurrencyChange>();
    const { querySource, queryTarget } = this.deps;
    if (!querySource || !queryTarget) return changed;
    const own = !writable || writable.has(CURRENCY_FIELD);
    if (!own && this.currencyChangesByWrittenId.size === 0) return changed;
    const carries = (record: Record<string, unknown> | undefined): boolean =>
      typeof record?.[CURRENCY_FIELD] === 'string' && record[CURRENCY_FIELD] !== '';
    if (!(own ? payload.some(carries) : rows.some(carries))) return changed;
    this.currencies ??= readRunCurrencies(querySource, queryTarget, {
      source: this.deps.toolingSource,
      target: this.deps.toolingTarget,
    });
    const currencies = await this.currencies;
    if (!currencies) return changed;
    const currencyFields =
      (await this.deps.describeCurrencyFields?.(objectApiName).catch(() => undefined)) ??
      new Map<string, number | undefined>();
    const lookups = own
      ? []
      : ((await this.lookupsOf(objectApiName)) ?? []).map((lookup) => lookup.name);
    payload.forEach((record, index) => {
      const row = rows[index];
      const read = row?.[CURRENCY_FIELD];
      const change = own
        ? replaceRowCurrency(
            record,
            { read, currencyFields, ratesOn: datedRateOf(objectApiName, row) },
            currencies,
          )
        : followParentCurrency(
            record,
            {
              read,
              // Its lookups name the target's records by now: remapped.
              parent: row
                ? parentCurrencyChange(objectApiName, row, lookups, (id) =>
                    this.currencyChangesByWrittenId.get(id),
                  )
                : undefined,
              currencyFields,
            },
            currencies,
          );
      if (change) changed.set(record, change);
    });
    return changed;
  }

  /**
   * The prices to write, each product, book and selling model once per
   * currency it goes in, as Sync writes them (`settleSyncPrices`): a price in
   * a currency the target does not hold active goes in its corporate one, and
   * where the source's own price of the same product and book in that one is
   * among the rows, it is left out and stands for that one. Both orgs'
   * currencies are read as a record's are; a run given no read of either, or
   * whose prices carry no currency, has them all.
   *
   * @returns The prices to write, in their order; those left out, by source
   *   id, with the one each stands for; and what was said of each.
   */
  private async pricesInOneCurrencyEach(
    rows: Record<string, unknown>[],
    standardBookId: string,
  ): Promise<{
    rows: Record<string, unknown>[];
    standsFor: ReadonlyMap<string, string>;
    said: readonly PriceCurrencySaid[];
  }> {
    const all = { rows, standsFor: new Map<string, string>(), said: [] };
    const { querySource, queryTarget } = this.deps;
    if (!querySource || !queryTarget) return all;
    const carries = (row: Record<string, unknown>): boolean =>
      typeof row[CURRENCY_FIELD] === 'string' && row[CURRENCY_FIELD] !== '';
    if (!rows.some(carries)) return all;
    this.currencies ??= readRunCurrencies(querySource, queryTarget, {
      source: this.deps.toolingSource,
      target: this.deps.toolingTarget,
    });
    const currencies = await this.currencies;
    if (!currencies) return all;
    const { target } = currencies;
    const plan = settlePriceCurrencies(
      {
        prices: rows,
        standardBookId,
        sellingModels: rows.some(
          (row) => typeof row[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD] === 'string',
        ),
        // As `replaceRowCurrency` writes a price: in its own currency when the
        // target holds it active, in the target's corporate one otherwise.
        writtenIn: (code) =>
          target.active.has(code) ? code : replacementCurrency(undefined, target)?.to,
        active: target.active,
      },
      [],
    );
    return { rows: plan.rows, standsFor: plan.standsFor, said: plan.said };
  }

  /**
   * Link each price left out to the copy of the one it stands for, counted
   * among the linked, and hand back those whose stand-in has no copy — the
   * target refused it — to be written as they are.
   */
  private linkWhatStoodIn(
    left: readonly Record<string, unknown>[],
    standsFor: ReadonlyMap<string, string>,
    state: ObjectState,
  ): Record<string, unknown>[] {
    const object = PRICEBOOK_ENTRY_OBJECT as ApiName;
    const mappings: Array<[string, string]> = [];
    const unstood: Record<string, unknown>[] = [];
    for (const row of left) {
      const id = String(row['Id']);
      const stand = standsFor.get(id);
      const copy = stand === undefined ? undefined : this.deps.remapper.getTargetId(object, stand);
      if (copy === undefined) {
        unstood.push(row);
        continue;
      }
      mappings.push([id, copy]);
      state.linked++;
    }
    this.register(object, mappings);
    return unstood;
  }

  /** The prices of an object read in another currency, as its outcome carries them. */
  private pricesSettledOf(objectApiName: string): Pick<ObjectOutcome, 'pricesSettled'> {
    const entries = this.pricesSettled.get(objectApiName) ?? [];
    return entries.length > 0 ? { pricesSettled: entries } : {};
  }

  /** The records of an object written in another currency, as its outcome carries them. */
  private currenciesReplacedOf(objectApiName: string): Pick<ObjectOutcome, 'currenciesReplaced'> {
    const entries = this.currencyChanges
      .list()
      .filter((entry) => entry.objectApiName === objectApiName);
    return entries.length > 0 ? { currenciesReplaced: entries } : {};
  }

  /**
   * `RecordTypeId` as the target knows it, when the two orgs' record types
   * were matched; none for a record on the master record type, matched or
   * not, which the target refuses as read (`withoutMasterRecordType`).
   */
  private translateRecordTypes(
    objectApiName: string,
    payload: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const mappings = this.recordTypeMappings;
    if (!mappings || !payload.some((record) => typeof record['RecordTypeId'] === 'string')) {
      return payload.map(withoutMasterRecordType);
    }
    return new RecordTypeMapper().apply(payload, mappings, (recordTypeId) => {
      if (this.unmappedRecordTypes.has(recordTypeId)) return;
      this.unmappedRecordTypes.add(recordTypeId);
      warnUnmappedRecordType(objectApiName, recordTypeId, 'autopilot');
    });
  }

  /**
   * The lookups each record goes in without, by the record's source id: the
   * ones the remapper cleared that the insert sends. One an update cannot set
   * — the target lets the user the run writes as set it on a new record
   * only, or the run has no update to send — is owed all the same, marked:
   * the second pass leaves it, and the end of the run says why the record
   * keeps it empty. Dropped here, a lookup at a record written after went in
   * empty and was counted nowhere.
   */
  private async lookupsOwed(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    unresolved: readonly UnresolvedLookup[],
    writable: ReadonlySet<string> | null,
  ): Promise<Map<string, Array<UnresolvedLookup & { unsettable?: Unsettable }>>> {
    const owed = new Map<string, Array<UnresolvedLookup & { unsettable?: Unsettable }>>();
    if (unresolved.length === 0) return owed;
    const update = this.deps.update;
    const lookups = update ? await this.lookupsOf(objectApiName) : null;
    for (const lookup of unresolved) {
      if (writable && !writable.has(lookup.fieldApiName)) continue;
      const described = lookups?.find((l) => l.name === lookup.fieldApiName);
      const unsettable: Unsettable | undefined = !update
        ? 'noUpdate'
        : described && !described.updateable
          ? 'notUpdateable'
          : undefined;
      const sourceId = rows[lookup.index]?.['Id'];
      if (typeof sourceId !== 'string') continue;
      owed.set(sourceId, [
        ...(owed.get(sourceId) ?? []),
        { ...lookup, ...(unsettable ? { unsettable } : {}) },
      ]);
    }
    return owed;
  }

  /** Owe a record of the target the lookups its row went without. */
  private owe(
    objectApiName: string,
    recordId: string,
    lookups: ReadonlyArray<UnresolvedLookup & { unsettable?: Unsettable }> = [],
  ): void {
    for (const { fieldApiName, sourceId, parents, unsettable } of lookups) {
      this.owedLookups.push({
        objectApiName,
        recordId,
        fieldApiName,
        sourceId,
        parents,
        ...(unsettable ? { unsettable } : {}),
      });
    }
  }

  /** Record a refused record with why, and remember it for the records that name it. */
  private refuse(
    objectApiName: string,
    sourceId: string | undefined,
    state: ObjectState,
    outcome: SaveOutcome | undefined,
  ): void {
    state.failed++;
    const details = detailsOf(outcome);
    state.errors.push(outcome?.errors[0] ?? lineOf(details[0]));
    state.refusals.add(details);
    if (sourceId) this.refusedRecords.set(idKey(sourceId), objectApiName);
  }

  /**
   * The records of a page that may go: a record whose lookup names one the
   * run set out to write and did not is held back with it, and the records
   * naming it in turn, as Forge, Sync and Frozen Dataset hold them. Counted
   * among the refused, under `PARENT_REFUSED` when the target refused that
   * record or the run held it back — for its own parent, or its record type
   * (`holdOnClosedRecordTypes`); under `PARENT_NOT_WRITTEN` when its object
   * is one the plan holds and the run did not write — the user skipped it,
   * or its write threw — and of which the run mapped no such record.
   *
   * Written, such a record stands without its parent. Run into an org with
   * person accounts, the twenty accounts of a run were refused and the
   * sixteen opportunities under them went in all the same, each without the
   * account it belonged to. Under a parent the user skipped, or one whose
   * write threw, the remapper emptied the lookup and the record went: the
   * target took an opportunity with no account and said nothing, and refused
   * a line with no opportunity, REQUIRED_FIELD_MISSING, which named the line
   * and not the skip. A lookup the platform fills itself — an email's task —
   * is no parent of the copy's; a lookup of a record already in the target is
   * settled, whatever else the run refused or did not write. A lookup at an
   * object the plan does not hold is no concern of this: the run never meant
   * to write its record.
   */
  private async holdBehindRefusedParents(
    objectApiName: string,
    rows: Record<string, unknown>[],
    edges: readonly AutopilotEdge[],
    state: ObjectState,
  ): Promise<Record<string, unknown>[]> {
    if (
      this.refusedRecords.size === 0 &&
      this.notWritten.size === 0 &&
      this.skippedObjects.size === 0
    ) {
      return rows;
    }
    const lookups = edges.filter((edge) => edge.to === objectApiName);
    if (lookups.length === 0) return rows;
    // A polymorphic lookup has an edge per object of the plan it may point
    // at, and its value is of one of them.
    const parentsOf = new Map<string, number>();
    for (const edge of lookups) {
      parentsOf.set(edge.fieldApiName, (parentsOf.get(edge.fieldApiName) ?? 0) + 1);
    }
    const kept: Record<string, unknown>[] = [];
    for (const row of rows) {
      const filled = lookupsThePlatformFills(objectApiName, row);
      let held: { edge: AutopilotEdge; statusCode: string; message: string } | undefined;
      for (const edge of lookups) {
        const value = row[edge.fieldApiName];
        if (typeof value !== 'string' || value === '' || filled.includes(edge.fieldApiName)) {
          continue;
        }
        if (this.deps.remapper.getTargetId(edge.from, value) !== undefined) continue;
        const refusedRecord = this.refusedRecords.get(idKey(value)) === edge.from;
        const notWritten = this.notWrittenOf(edge.from);
        if (!refusedRecord && notWritten === undefined) continue;
        // Of an object whose records not written the run knows by no id, only
        // a value that is one of its records holds the record back.
        const field = parentsOf.get(edge.fieldApiName) ?? 0;
        if (!refusedRecord && !(await this.namesARecordOf(objectApiName, edge, value, field))) {
          continue;
        }
        const { from, fieldApiName } = edge;
        // Refused by the target or held back by the run: refused in this run.
        // Otherwise not written, and why.
        held =
          refusedRecord || notWritten === undefined
            ? {
                edge,
                statusCode: PARENT_REFUSED,
                message:
                  `the ${from} record its ${fieldApiName} names was refused in this run, ` +
                  `and written without it this record would stand without its ${from}.`,
              }
            : {
                edge,
                statusCode: PARENT_NOT_WRITTEN,
                message:
                  `the ${from} record its ${fieldApiName} names was not written: ` +
                  `${NOT_WRITTEN_SAID[notWritten](from)}, and written without it this ` +
                  `record would stand without its ${from}.`,
              };
        break;
      }
      if (!held) {
        kept.push(row);
        continue;
      }
      const { statusCode, message, edge } = held;
      state.failed++;
      state.errors.push(`${statusCode}: ${message}`);
      state.refusals.add([{ statusCode, message, fields: [edge.fieldApiName] }]);
      const id = row['Id'];
      if (typeof id === 'string' && id !== '') this.refusedRecords.set(idKey(id), objectApiName);
    }
    return kept;
  }

  /**
   * The records of a page of a fitted plan that may go: a record a lookup
   * holds to a fitted object, naming a record outside what the fit kept and
   * that the target has no copy of, stays out (`CUT_WITH_PARENT`), and so do
   * the records naming it.
   *
   * The source can move between a fit and its run: a contact kept with its
   * account is moved under an account the fit cut. Written, the remapper
   * would empty its lookup and it would stand without its account, the orphan
   * a fit promises not to make; refused, a run that did all it was asked would
   * read as partial. It is counted apart, as what the plan no longer holds.
   */
  private holdBehindCutParents(
    objectApiName: string,
    rows: Record<string, unknown>[],
    state: ObjectState,
  ): Record<string, unknown>[] {
    const fit = this.fit;
    const holds = fit?.holds.get(objectApiName);
    if (!fit || !holds) return rows;
    return rows.filter((row) => {
      const cut = holds.some((hold) => {
        const value = row[hold.field];
        if (typeof value !== 'string' || value === '') return false;
        const { prefix } = hold;
        if (prefix !== undefined && (prefix === null || !value.startsWith(prefix))) return false;
        if (this.deps.remapper.getTargetId(hold.parent, value) !== undefined) return false;
        const key = idKey(value);
        return fit.stayedOut.has(key) || fit.kept.get(hold.parent)?.has(key) !== true;
      });
      if (!cut) return true;
      state.cutSinceFit++;
      const id = row['Id'];
      if (typeof id === 'string' && id !== '') fit.stayedOut.set(idKey(id), objectApiName);
      return false;
    });
  }

  /**
   * Why the run did not write an object of its plan — the user skipped it,
   * or its write threw — or nothing when it wrote it, or has it still to
   * write. An object the user skipped before its turn is said skipped from
   * the start: in a cycle, a record written before it would go without it.
   */
  private notWrittenOf(objectApiName: string): NotWrittenReason | undefined {
    if (!this.planned.has(objectApiName)) return undefined;
    const known = this.notWritten.get(objectApiName);
    if (known) return known;
    return this.skippedObjects.has(objectApiName) && !this.reached.has(objectApiName)
      ? 'skipped'
      : undefined;
  }

  /**
   * Whether the id a lookup holds is a record of the edge's parent, for a
   * parent whose records the run did not write are known to it by no id — an
   * object skipped, or whose write threw.
   *
   * The plan has an edge for each object of its own a lookup may point at,
   * and none for the others: a task's `WhatId` has one edge, at the accounts,
   * when the plan holds no opportunity, and a task read with an opportunity
   * there is no record of the accounts. A lookup the target's describe says
   * points at the parent alone holds one of its records; one that may point at
   * several holds one when the id starts with the parent's key prefix in the
   * target, which a standard object shares with every org; and with nothing
   * to say, a lookup with a single edge is taken for its parent's.
   *
   * @param edges - How many edges the plan has for the lookup.
   */
  private async namesARecordOf(
    objectApiName: string,
    edge: AutopilotEdge,
    value: string,
    edges: number,
  ): Promise<boolean> {
    const described = (await this.lookupsOf(objectApiName))?.find(
      (lookup) => lookup.name === edge.fieldApiName,
    );
    if (described?.referenceTo.length === 1) return described.referenceTo[0] === edge.from;
    if (described && described.referenceTo.length > 1) {
      const prefix = await this.keyPrefixOf(edge.from);
      return typeof prefix === 'string' && prefix !== '' && value.startsWith(prefix);
    }
    return edges === 1;
  }

  /**
   * Of a page of contacts, those to send: each contact of a person account is
   * linked to the contact the platform wrote with its account
   * (`personContactsOfAccounts`), and mapped for the records that name it —
   * a case, an opportunity's contact — as Forge links it. None of them is
   * sent.
   *
   * The platform writes a person account's contact as it takes the account,
   * and "you can't create or delete a person contact" (SOAP API Developer
   * Guide, "Person Account Record Types"). Autopilot sent every contact it
   * read: the contact of each person account it wrote went in a second time,
   * as a contact of its own beside the platform's, and what named it named
   * the copy.
   *
   * One whose account the target holds with no contact of the platform's —
   * written or linked to as a business account — goes as any contact, as does
   * every one when the target has no person accounts. One whose account is not
   * in the target is held back (`PERSON_ACCOUNT_NOT_WRITTEN`), and so are all
   * of them when the target could not be asked (`PERSON_CONTACT_NOT_LOOKED_UP`):
   * sent, each would stand as a contact of its own. A run given no read of the
   * target sends them as it always did.
   *
   * @param mappings - Where the source id of each contact linked is mapped to
   *   the target's.
   */
  private async linkPersonContacts(
    rows: Record<string, unknown>[],
    state: ObjectState,
    mappings: Array<[string, string]>,
  ): Promise<Record<string, unknown>[]> {
    const persons = rows.filter(isPersonAccountRow);
    const target = this.deps.queryTarget;
    if (persons.length === 0 || !target) return rows;
    const lookups = await this.lookupsOf(ACCOUNT);
    if (lookups && !lookups.some((lookup) => lookup.name === PERSON_CONTACT_FIELD)) return rows;
    /** The account of each contact of a person account, by its id in the target. */
    const accountOf = new Map<Record<string, unknown>, string>();
    for (const row of persons) {
      const account = row['AccountId'];
      const id =
        typeof account === 'string' && account !== ''
          ? this.deps.remapper.getTargetId(ACCOUNT as ApiName, account)
          : undefined;
      if (id) accountOf.set(row, id);
    }
    let written = new Map<string, string>();
    let unread: string | undefined;
    if (accountOf.size > 0) {
      try {
        state.apiCallsUsed++;
        written = await personContactsOfAccounts(target, [...new Set(accountOf.values())]);
      } catch (err) {
        unread = extractErrorMessage(err);
      }
    }
    const holdBack = (row: Record<string, unknown>, statusCode: string, message: string): void => {
      state.failed++;
      state.errors.push(`${statusCode}: ${message}`);
      state.refusals.add([{ statusCode, message, fields: ['AccountId'] }]);
      const id = row['Id'];
      if (typeof id === 'string' && id !== '') this.refusedRecords.set(idKey(id), CONTACT);
    };
    const kept: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (!isPersonAccountRow(row)) {
        kept.push(row);
        continue;
      }
      const account = accountOf.get(row);
      if (account === undefined) {
        holdBack(
          row,
          PERSON_ACCOUNT_NOT_WRITTEN,
          'the person account this contact belongs to is not in the target: the platform ' +
            'writes the contact with the account, and sent on its own it would stand as a ' +
            'contact of no account.',
        );
        continue;
      }
      if (unread !== undefined) {
        holdBack(
          row,
          PERSON_CONTACT_NOT_LOOKED_UP,
          `the contact the platform wrote with its person account could not be looked up ` +
            `(${unread}): sent, this one would stand beside it as a second contact.`,
        );
        continue;
      }
      const contact = written.get(account);
      const id = row['Id'];
      if (contact === undefined || typeof id !== 'string') {
        // The account is in the target as a business account: no contact of
        // the platform's stands for this one, which goes as any contact.
        kept.push(row);
        continue;
      }
      mappings.push([id, contact]);
      state.linked++;
      this.personContactsLinked++;
    }
    return kept;
  }

  /**
   * Take out of each account row the fields the kind of account it goes in as
   * cannot hold (`leftOutForAccountKind`), as Forge and Sync do: a business
   * account goes without the fields only a person account holds, a person
   * account without the name the platform computes for it.
   *
   * Autopilot sent every field the target let it create. Run into an org with
   * person accounts, every business account went with its empty first name,
   * last name and salutation — "bad field names on insert/update call:
   * LastName, Salutation, FirstName" — and every person account with its name
   * — "Unable to create/update fields: Name" — and the target refused all of
   * them. A person account goes in as a business one, keeping its name, where
   * the target has no person accounts or the record type it is sent with is a
   * business account's.
   *
   * @param rows - The rows as the source holds them, `IsPersonAccount` included.
   * @param payload - What is sent of each, in the same order.
   */
  private async leaveOutForAccountKind(
    rows: readonly Record<string, unknown>[],
    payload: Record<string, unknown>[],
  ): Promise<void> {
    const persons = rows.some(isPersonAccountRow);
    const asBusiness = persons ? await this.takenAsBusiness(payload) : () => false;
    const kinds = rows.map((row, index) => accountKindOf(row, asBusiness(payload[index])));
    payload.forEach((record, index) => {
      for (const field of Object.keys(record)) {
        if (leftOutForAccountKind(ACCOUNT, field, kinds[index])) delete record[field];
      }
    });
  }

  /**
   * Whether the target takes a person account's row, as it is sent, as a
   * business account, as Forge and Sync tell it: the target has no person
   * accounts — its account has no lookup at a person's contact — or the
   * record type the row goes in with, or the one the target gives the user
   * the run writes as when it goes without one (`givenRecordTypeId`), is a
   * type of the target that is no person account's.
   * Nothing to say — a describe or a read that fails, a record type the
   * target does not know — and the row goes in as a person account.
   */
  private async takenAsBusiness(
    payload: readonly Record<string, unknown>[],
  ): Promise<(record: Record<string, unknown>) => boolean> {
    const lookups = await this.lookupsOf(ACCOUNT);
    if (lookups && !lookups.some((lookup) => lookup.name === PERSON_CONTACT_FIELD)) {
      return () => true;
    }
    const target = this.deps.queryTarget;
    if (!target) return () => false;
    this.personTypes ??= target(PERSON_TYPES_SOQL).then(
      (found) =>
        new Set(found.flatMap((row) => (typeof row['Id'] === 'string' ? [idKey(row['Id'])] : []))),
      () => undefined,
    );
    const personTypes = await this.personTypes;
    if (!personTypes) return () => false;
    const infos = await this.deps.describeRecordTypes?.(ACCOUNT).catch(() => undefined);
    const known = new Set((infos ?? []).map((info) => idKey(info.recordTypeId)));
    // A row sent without one gets the type the target gives the user the run
    // writes as, Master among them: read from the default the describe names
    // alone, a row sent without its type into a target whose describe named
    // Master, the person type the only one open, was taken for a business
    // account and sent with its name.
    const fallback = payload.some((record) => typeof record['RecordTypeId'] !== 'string')
      ? givenRecordTypeId(infos)
      : undefined;
    return (record) => {
      const sent = record['RecordTypeId'];
      const type = typeof sent === 'string' && sent !== '' ? sent : fallback;
      if (type === undefined) return false;
      const key = idKey(type);
      return !personTypes.has(key) && known.has(key);
    };
  }

  /** Map source ids to the target records the children will point at. */
  private register(objectApiName: ApiName, mappings: Array<[string, string]>): void {
    if (mappings.length > 0) this.deps.remapper.registerMappings(objectApiName, mappings);
  }

  /**
   * Put records whose status is past Draft in at a Draft status, and keep the
   * one they had, by payload index, for {@link applyDeferredStatuses}.
   *
   * Run for real, an order inserted activated was refused — "for a new order,
   * choose Draft" — and an activated order takes no products, so its lines,
   * a wave later, would be refused as well. The target's own categories say
   * which statuses are drafts; a target that cannot say, or a run that cannot
   * write the status back afterwards, leaves the records as they are.
   */
  private async startAsDrafts(
    objectApiName: string,
    payload: Record<string, unknown>[],
  ): Promise<Map<number, string>> {
    const drafts = new Map<number, string>();
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    const { queryTarget, update } = this.deps;
    if (!lifecycle || !queryTarget || !update) return drafts;
    let categories = this.lifecycleByObject.get(objectApiName);
    if (!categories) {
      categories = statusCategories(queryTarget, lifecycle);
      this.lifecycleByObject.set(objectApiName, categories);
    }
    const known = await categories;
    if (!known) return drafts;
    payload.forEach((record, index) => {
      const draft = draftStartOf(record['Status'], known);
      if (!draft) return;
      drafts.set(index, String(record['Status']));
      record['Status'] = draft;
    });
    return drafts;
  }

  /**
   * Give the records born a draft the status they had in the source, once
   * every wave — and so every child they take — is in.
   */
  private async applyDeferredStatuses(): Promise<Record<string, StatusOutcome>> {
    const outcomes: Record<string, StatusOutcome> = {};
    const { update } = this.deps;
    if (!update || this.deferredStatuses.length === 0) return outcomes;
    const byObject = new Map<string, DeferredStatus[]>();
    for (const entry of this.deferredStatuses) {
      byObject.set(entry.objectApiName, [...(byObject.get(entry.objectApiName) ?? []), entry]);
    }
    if (!this.stopped()) {
      const { querySource } = this.deps;
      await this.neverRead.count(
        this.deferredStatuses,
        (object) => this.readInPart(object as ApiName),
        querySource &&
          ((soql) => {
            this.updateCalls++;
            return querySource(soql);
          }),
      );
    }
    for (const [objectApiName, entries] of byObject) {
      let applied = 0;
      let leftDraft = 0;
      const refusals = new RefusalTally();
      for (let i = 0; i < entries.length; i += this.batchSize) {
        // Held by a pause too: a status given back fires the target's
        // automation on the record, as any update does.
        if (await this.checkPause()) {
          // Never sent: those records stay drafts, and are said so.
          for (const entry of entries.slice(i)) this.noteStatusLeft(objectApiName, entry.id);
          break;
        }
        const part = entries.slice(i, i + this.batchSize);
        const drafts = new Map(part.map((entry) => [entry.id, entry.draft]));
        const results = await this.updateOwn(
          update,
          objectApiName,
          part.map((entry) => ({ Id: entry.id, Status: entry.status })),
          'status update(s)',
          (status, _field, { Id: id }) => status === drafts.get(String(id)),
        );
        part.forEach((entry, index) => {
          const outcome = results[index];
          if (outcome?.success) {
            // Changed by someone since, it is no draft of the run's: said apart.
            if (outcome.kept) return;
            applied++;
            this.shortOfRows.gaveStatus(objectApiName, entry.id, entry.status);
            return;
          }
          if (outcome === NEVER_SENT) {
            this.noteStatusLeft(objectApiName, entry.id);
            return;
          }
          leftDraft++;
          refusals.add(detailsOf(outcome));
        });
      }
      outcomes[objectApiName] = {
        applied,
        refusals: refusals.list(),
        ...(leftDraft > 0 ? { leftDraft } : {}),
      };
    }
    for (const [objectApiName, givenShort] of this.shortOfRows.counted()) {
      Object.assign(outcomes[objectApiName] ?? {}, { givenShort });
    }
    this.deferredStatuses.length = 0;
    return outcomes;
  }

  /**
   * Whether the run read an object of its plan for a part: cut at what a run
   * copies of one, held to the ids a fitted plan kept or to those another
   * object names, or left before its end by a write that threw.
   */
  private readInPart(objectApiName: ApiName): boolean {
    return (
      this.parentIds.has(objectApiName) ||
      this.notWritten.has(objectApiName) ||
      this.scope?.cutShort?.some((cut) => cut.objectApiName === objectApiName) === true
    );
  }

  /** What a stop left of the records written of an object. */
  private leftOf(objectApiName: string): {
    lookups: Map<string, Set<string>>;
    statuses: Set<string>;
  } {
    let left = this.leftByStop.get(objectApiName);
    if (!left) {
      left = { lookups: new Map(), statuses: new Set() };
      this.leftByStop.set(objectApiName, left);
    }
    return left;
  }

  /** Note a record a stop left without lookups, by the update that would have filled them. */
  private noteLookupsLeft(objectApiName: string, update: Readonly<Record<string, unknown>>): void {
    const { lookups } = this.leftOf(objectApiName);
    const recordId = String(update['Id']);
    const fields = lookups.get(recordId) ?? new Set<string>();
    for (const field of Object.keys(update)) if (field !== 'Id') fields.add(field);
    lookups.set(recordId, fields);
  }

  /** Note a record, by target id, that a stop left at a draft status. */
  private noteStatusLeft(objectApiName: string, recordId: string): void {
    this.leftOf(objectApiName).statuses.add(recordId);
  }

  /**
   * The emails held back for their task that a stop kept from the target,
   * counted into the email node: those still waiting for the task node's
   * turn, and those the stop came before once it had had it.
   *
   * Read and never sent, they were neither written nor failed and counted
   * nowhere: a stop that came before the tasks left an email node whose own
   * emails had all gone reading as written whole, with no word of the ones
   * that waited. They count among its records not sent, and apart, and the
   * node is listed with the objects the stop did not write whole, in plan
   * order. None is sent after the stop.
   */
  private countEmailsTheStopHeld(
    result: ExecutionResult,
    stoppedObjects: string[],
    outcomes: Record<string, ObjectOutcome>,
  ): void {
    const waiting = this.emailsAfterTheirTask.splice(0, this.emailsAfterTheirTask.length);
    const held = this.emailsHeldAndNotSent + waiting.length;
    this.emailsHeldAndNotSent = 0;
    if (held === 0) return;
    const known = outcomes[EMAIL_MESSAGE] ?? { written: 0, linked: 0, failed: 0, refusals: [] };
    outcomes[EMAIL_MESSAGE] = {
      ...known,
      notSent: (known.notSent ?? 0) + held,
      heldForTheirTask: held,
    };
    for (const settled of [result.completedObjects, result.failedObjects]) {
      const at = settled.indexOf(EMAIL_MESSAGE);
      if (at >= 0) settled.splice(at, 1);
    }
    if (stoppedObjects.includes(EMAIL_MESSAGE)) return;
    const order = [...this.planned];
    const place = order.indexOf(EMAIL_MESSAGE);
    const after = stoppedObjects.findIndex((name) => order.indexOf(name) > place);
    stoppedObjects.splice(after < 0 ? stoppedObjects.length : after, 0, EMAIL_MESSAGE);
  }

  /**
   * Say on the result what the stop kept from the run: the objects it cut
   * short or never reached, the emails that waited, what it left undone in
   * the records it wrote. One that came as the last write went in kept
   * nothing, and the run is no stopped run: every record of it was written,
   * and it said it had been cut short. A run that lost a record stays a
   * stopped one: the stop may be what kept it from going again, by itself or
   * in a smaller call.
   */
  private sayTheStop(
    result: ExecutionResult,
    stoppedObjects: string[],
    outcomes: Record<string, ObjectOutcome>,
  ): void {
    this.countEmailsTheStopHeld(result, stoppedObjects, outcomes);
    this.countWhatTheStopLeft(stoppedObjects, outcomes);
    const lost = result.totalFailure > 0 || this.lostInserts.size > 0;
    if (stoppedObjects.length === 0 && this.leftByStop.size === 0 && !lost) return;
    result.stopped = true;
    result.stoppedObjects = stoppedObjects;
  }

  /**
   * What a stopped run leaves undone in the records it wrote, counted per
   * object into its outcome: the stop sends neither the second pass nor the
   * statuses set aside at insert, and nothing said so. A record of the
   * stopped wave kept the lookups the second pass would have filled empty,
   * and an order born a draft stayed one, counted nowhere.
   *
   * A lookup still owed is counted when the second pass could have filled
   * it — the record it points at is in the target — or when that record was
   * in an object the stop cut short or kept from the target: the stop is what
   * left it empty. One whose record the run refused or did not write would
   * have stayed empty all the same: it stays owed, for `sayLookupsLeftOwed`
   * to say as it says it of a run that was not stopped. So does one no
   * update can set (`unsettable`): no second pass would have filled it.
   */
  private countWhatTheStopLeft(
    stoppedObjects: readonly string[],
    outcomes: Record<string, ObjectOutcome>,
  ): void {
    const cutShort = new Set(stoppedObjects);
    this.stoppedBefore = cutShort;
    for (const lookup of this.owedLookups.splice(0, this.owedLookups.length)) {
      // One no update could set stayed empty whatever the stop did: no
      // second pass would have filled it, whether its record came after it or
      // the stop kept it out. Said as a run that ends says it
      // (`PARENT_WRITTEN_AFTER`), not counted as the stop's.
      const keptByTheStop =
        !lookup.unsettable &&
        lookup.parents.some(
          (parent) =>
            cutShort.has(parent) ||
            this.deps.remapper.getTargetId(parent, lookup.sourceId) !== undefined,
        );
      if (keptByTheStop) {
        const { recordId, fieldApiName, sourceId } = lookup;
        this.noteLookupsLeft(lookup.objectApiName, { Id: recordId, [fieldApiName]: sourceId });
      } else this.owedLookups.push(lookup);
    }
    const statuses = this.deferredStatuses.splice(0, this.deferredStatuses.length);
    for (const entry of statuses) this.noteStatusLeft(entry.objectApiName, entry.id);
    for (const [objectApiName, left] of this.leftByStop) {
      const outcome = outcomes[objectApiName] ?? { written: 0, linked: 0, failed: 0, refusals: [] };
      outcomes[objectApiName] = {
        ...outcome,
        ...(left.lookups.size > 0
          ? { lookupsLeftEmpty: left.lookups.size, lookupsLeftByField: byField(left.lookups) }
          : {}),
        ...(left.statuses.size > 0 ? { statusesNotGivenBack: left.statuses.size } : {}),
      };
    }
  }

  /** Pause execution. Subsequent batch iterations will wait until resumed. */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.pausePromise = new Promise<void>((resolve) => {
      this.pauseResolve = resolve;
    });
    this.emit(
      'paused',
      this.makeEvent({
        type: 'paused' as const,
        timestamp: '',
      }),
    );
  }

  /** Resume execution after a pause. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.pauseResolve?.();
    this.pausePromise = null;
    this.pauseResolve = null;
    this.emit(
      'resumed',
      this.makeEvent({
        type: 'resumed' as const,
        timestamp: '',
      }),
    );
  }

  /**
   * Skip an object. If called before execution reaches that object, it will be skipped.
   * @param objectApiName - The object to skip
   */
  skip(objectApiName: string): void {
    this.skippedObjects.add(objectApiName);
  }

  /** Whether the run's stop has come. */
  private stopped(): boolean {
    return this.signal?.aborted === true;
  }

  /** Wait out the delay before records refused for a lock go again: see `AutopilotExecutorDeps.wait`. */
  private wait(ms: number): Promise<void> {
    return this.deps.wait ? this.deps.wait(ms) : waitUnlessStopped(ms, this.signal);
  }

  /**
   * Wait out a pause, before each batch, and say whether the run is stopped:
   * stopped before the pause or during it, the caller writes nothing more.
   */
  private async checkPause(): Promise<boolean> {
    if (this.stopped()) return true;
    if (this.paused && this.pausePromise) {
      await this.pausePromise;
    }
    return this.stopped();
  }

  /** Create a timestamped event, overriding the timestamp field. */
  private makeEvent<T extends AutopilotEvent>(event: T): T {
    return { ...event, timestamp: new Date().toISOString() };
  }
}

/** The lookups each of these records lacks, by its id, counted by field: the most lacked first. */
function byField(lacks: ReadonlyMap<string, ReadonlySet<string>>): LookupLeftByStop[] {
  const counts = new Map<string, number>();
  for (const fields of lacks.values()) {
    for (const field of fields) counts.set(field, (counts.get(field) ?? 0) + 1);
  }
  return [...counts]
    .map(([field, records]) => ({ field, records }))
    .sort((a, b) => b.records - a.records || a.field.localeCompare(b.field));
}

/**
 * A refused record's errors with their codes — never none, so every refused
 * record is counted under some reason. A writer that gave messages only has
 * them read as they are, under no code.
 */
function detailsOf(outcome: SaveOutcome | undefined): SaveErrorDetail[] {
  if (!outcome) return [NO_RESULT_DETAIL];
  if (outcome.errorDetails && outcome.errorDetails.length > 0) return outcome.errorDetails;
  if (outcome.errors.length > 0) return outcome.errors.map((message) => saveErrorDetail(message));
  return [NO_REASON_DETAIL];
}

/** `STATUS_CODE: message`, or the message alone when the target gave no code. */
function lineOf(detail: SaveErrorDetail): string {
  return detail.statusCode === NO_STATUS_CODE
    ? detail.message
    : `${detail.statusCode}: ${detail.message}`;
}
