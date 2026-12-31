import { randomUUID } from 'node:crypto';
import type { Connection } from 'jsforce';
import type {
  ForgeFoundAtResume,
  ForgeChangeBefore,
  ForgeLastModified,
  ForgeRedatedByAutomation,
  ForgeRelationsGivenBack,
  ForgeStampedAtResume,
  ForgeRemovalCount,
  ForgeRemovalPlan,
  ForgeRemovalSpan,
  ForgeRunObjectRecords,
  ForgeUndoObjectResult,
  ForgeStatusSent,
  ForgeUpdateSent,
  ForgeWrittenBetween,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  SELLING_MODEL_OPTION_OBJECT,
  isPricebookEntry,
} from '@sandforge/shared';

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { isArticleVersionObject } from '../../core/common/articleReads.js';
import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { limitSplitting, type LimitSplitting } from '../../core/common/governorLimit.js';
import { OrgClock, secondOf } from '../../core/common/orgClock.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  LOCKED_PAST_DRAFT,
  RECORD_CREATED_POST,
  STATUS_LIFECYCLES,
  TASK,
  standardPriceIds,
  statusCategories,
  type StatusCategories,
} from '../../core/common/platformRecords.js';
import { COPY_FLAG, EVENT, isCopyForAnInvitee } from '../../core/common/calendarRows.js';
import { POST_COUNTS, unansweredPlatformPost } from '../../core/common/platformPosts.js';
import { archivedAsked } from '../dataops/archivedActivities.js';
import { describedObjectSchema } from '../dataops/DataQualityScanner.js';
import type { OrgSession } from '../dataops/RecordRemoval.js';
import {
  idLists,
  inPool,
  orgSession,
  readRecordsById,
  RECORDS_PER_CALL,
  workedObjects,
} from '../dataops/RecordRemoval.js';
import { ChangedAsItWrote, listenedTo } from '../../core/engine/changedAsItWrote.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { takingChanged } from '../../core/engine/sameSentTwice.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import {
  BULK_DELETE_JOB_RECORDS,
  bulkDeleteJob,
  deleteLimitNotes,
  goesByJob,
  lockResendNote,
  queryOf,
  removalOrder,
  retryRounds,
  sendDeletes,
  takenAlong,
  type BulkDeleteAnswer,
  type DeleteOutcome,
} from '../../core/removal/deleteRecords.js';
import {
  freeAccounts,
  relationsToOthers,
  type HoldingRelation,
} from '../../core/removal/contactRelations.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { backToDraft, putBackStatuses, type Drafted } from '../../core/removal/recordsToDraft.js';
import { recycleBinOf } from '../../core/removal/recycleBin.js';
import { alwaysRefused } from '../../core/removal/refusingCascades.js';
import { unlessChanged, type Looked } from '../../core/removal/unlessChanged.js';
import type { ChangesAhead } from '../../core/removal/changesAhead.js';
import { emailsSaidOnce } from '../../core/removal/undeletableEmails.js';
import { OTHER_VERSIONS_KEPT, versionsKeptOf, withArticleRemoval } from '../seed/articleRemoval.js';
import {
  QUOTE_OBJECT,
  quoteSyncCopiesOf,
  quoteSyncCopyObjectsOf,
  type PlatformCopies,
  type QuoteSyncRun,
  type PlatformCopy,
} from './quoteSyncCopies.js';
import {
  foundByRecord,
  ownLaterWrites,
  type LaterPart,
  type ModifiedLater,
} from './changedAtResume.js';
import { asItWas, changesBefore, type ChangesFound } from './changedBefore.js';
import {
  byItsCreator,
  ChangesWhileWriting,
  countedRecords,
  countsTelling,
  createdAlone,
  LAST_CHANGE_COLUMNS,
  LastModifiedCount,
  lastChangeOf,
  PlaceChanges,
  PLATFORM_USER_TYPES,
  redatedAlso,
  userNamesOf,
  type CountedByParts,
  type LastChange,
  type RunPartNamed,
  type Wrote,
} from './changedWhileWriting.js';
import {
  changedOnceStopped,
  landingAfter,
  LATE_BY_MS,
  type Landing,
  type LateCall,
} from './lateLanding.js';
import {
  relationsToGiveBack,
  type FilledByAPart,
  type RelationsFilled,
} from './relationsGivenBack.js';
import type { DatesOfRemoval } from './movedDates.js';
import { postedWithRunsWrite } from './sweepPlatformRows.js';
import { TasksGoneWithEmails } from './tasksGoneWithEmails.js';
import { heldByRefusedOf, heldForRefusals } from './heldByRefusals.js';
import { MADE_WITHIN_MS, SAME_SAVE_MS, TIE_LEAD_MS } from './sweepTies.js';
import { unansweredByRecord, type StatusUnanswered } from './statusSent.js';
import { updatesLanded, type UpdatesOfPart } from './updatesSent.js';
import { takenUnder, underKeptRead, type TakenUnderKept, type UnderKept } from './underKept.js';
import {
  notCountedUnderOthers,
  parentsAmong,
  takenUnderOthers,
  underOtherPartsRead,
  type OtherPartsParents,
} from './underOtherParts.js';
import {
  DUPLICATE_SET_OBJECT,
  duplicateSetsRead,
  stopUnlessSetsRead,
  modifiedOf,
  type DuplicateSetRead,
} from './duplicateRecordSets.js';
import { writesNoted, type NotedCall } from '../sync/sessionCallsOut.js';
import { withinAPause, type Stretch } from '../sync/writingTimes.js';
import {
  DEPENDENTS_READ_LIMIT,
  dependentsUnreadWords,
  dependentsUnsaidWords,
  everyDependent,
  mayHoldMore,
} from './everyDependent.js';

// The deletes themselves are the removal core's, shared with whatever else
// deletes records: what the removal's callers have always read from here.
export {
  BULK_DELETE_JOB_RECORDS,
  BULK_DELETE_THRESHOLD,
  bulkDeleteJob,
  deleteBatch,
  deleteLimitNotes,
  deleteSplittingOnLimits,
  removalOrder,
  takenAlong,
  type BulkDeleteAnswer,
  type DeleteOutcome,
  type LimitedDeletes,
  type ReadBack,
} from '../../core/removal/deleteRecords.js';
export { setBackToDraftOf } from '../../core/removal/recordsToDraft.js';

/** Reasons kept per object: an org repeats the same few. */
const REASON_LIMIT = 5;

/** Relations of accounts that stay a reason names: enough to make them again, or to know which contacts to look at. */
const RELATION_NAME_LIMIT = 10;

/**
 * Reads of an object's dependents sent at once. Each answers in a quarter of a
 * second on a scratch org, most of it the way there and back, and a contact
 * lists 23 relationships the check reads per 200 records: 12 000 contacts took
 * 1 380 reads one after the other, nearly six minutes of a removal that spent
 * less than one deleting. Four at a time, as the related records of a delete
 * are counted (`countRelated`).
 */
const DEPENDENT_READS_AT_ONCE = 4;

/**
 * Levels below a record of the run that what goes along with it is read
 * down: an object may be the detail of a detail of a detail of a standard
 * object, three custom levels, and an account takes along an opportunity
 * that takes along a quote and its lines. Past them, what goes along is
 * kept, unread.
 */
const CASCADE_LEVELS_READ = 4;

/**
 * The dates a read of dependents asks for, tried in turn, with who created
 * the record and who last modified it where the object keeps both dates: an
 * object that has neither `CreatedDate` nor `LastModifiedDate` may still keep
 * a system stamp, and one that keeps none is read without dates. Who last
 * modified a record tells a change since the run from what a removal of it
 * made the org write (`DependentsCheck.stays`). A feed item keeps who created
 * it and not who last modified it: read with its system stamp alone, the
 * tracked change a removal's delete of line items made the org write passed
 * for one added since the run, and kept the opportunity and its account.
 */
const DEPENDENT_DATE_COLUMNS: readonly (readonly string[])[] = [
  LAST_CHANGE_COLUMNS,
  ['CreatedDate', 'LastModifiedDate', 'CreatedById'],
  ['SystemModstamp'],
  [],
];

/**
 * The objects of the platform that keep fewer dates than most on every org,
 * with the first of {@link DEPENDENT_DATE_COLUMNS} each keeps whole: asked
 * the others, the org refused the read, and each removal sent one more than
 * its estimate had said for a feed or a file's links. Any other object says
 * so itself, once.
 */
const DATES_KEPT_FROM: ReadonlyMap<string, number> = new Map([
  ['FeedItem', 1],
  ['ContentDocumentLink', 2],
  ['EmailMessageRelation', 2],
  ['FeedComment', 2],
]);

/**
 * Leeway on a date this machine's clock gave, once read on the org's: the
 * drift of one clock from the other between a run and its removal, and the
 * second the org rounds its dates to. A Frozen reload judges the records of a
 * load the org did not date by it too, as that load's removal will.
 */
export const CLOCK_LEEWAY_MS = 10_000;

/** Key prefix of a user: the owner a file's first link names. */
const USER_KEY_PREFIX = '005';

/** A file's link to a record, which the org deletes with the record. */
const FILE_LINK = 'ContentDocumentLink';

/** A file, which the org keeps when a record it was attached to goes. */
const FILE = 'ContentDocument';

/** A file's version, which the org deletes only with its document. */
const FILE_VERSION = 'ContentVersion';

/** Files named per object: the count says how many there were. */
const FILE_NAME_LIMIT = 5;

/** Records told by their key, as a set of keys tells them, without holding them. */
export interface RecordKeys {
  has(key: string): boolean;
}

/**
 * The records a removal takes, read a page at a time each time it goes
 * through them: per object, in the order the plan gives the objects —
 * children before their parents, as far as the run knows — and the order it
 * gives each object's records.
 *
 * A run past the summary's bound keeps its ids in its journal, a million of
 * them for a run of whole tables; read into memory whole, a removal held each
 * several times over — its plan, its records' keys, their dates: removing a
 * million records so took some 650 MB more of the extension host than it held
 * before. Read from the journal a page at a time (`ForgeRunJournal.recordsOf`),
 * it holds a page of ids, a few bytes a record besides, and the records it
 * could not take: some 150 MB for the same million.
 */
export interface RunRecords {
  /** The objects, in the plan's order, with how many records of each. */
  readonly objects: ReadonlyArray<{ readonly objectApiName: string; readonly count: number }>;
  /** The ids of an object's records, a page at a time: the same pages each time it is asked. */
  pages(objectApiName: string): AsyncIterable<readonly string[]>;
  /** Whether a record, by its key — the first fifteen characters of its id — is one of them. */
  has(key: string): boolean;
  /** What someone had changed of them before the run wrote to them again, where they are read from its journal. */
  readonly changedBefore?: readonly ForgeLastModified[];
}

/** What a run found changed of a part's records before it wrote to them again, wherever it kept it. */
const changesFoundBy = ({
  span,
  records,
}: Pick<PartRead, 'span' | 'records'>): readonly ForgeLastModified[] => [
  ...(span.lastModified ?? []),
  ...(records.changedBefore ?? []),
];

/** The records of a plan held in memory, as a removal reads them: each object one page. */
export function runRecordsOf(plan: readonly ForgeRunObjectRecords[]): RunRecords {
  const keys = new Set(plan.flatMap((object) => object.ids.map(recordKey)));
  const idsOf = new Map<string, string[]>();
  for (const { objectApiName, ids } of plan) {
    idsOf.set(objectApiName, [...(idsOf.get(objectApiName) ?? []), ...ids]);
  }
  return {
    objects: [...idsOf].map(([objectApiName, ids]) => ({ objectApiName, count: ids.length })),
    pages: async function* (objectApiName) {
      const ids = idsOf.get(objectApiName);
      if (ids && ids.length > 0) yield ids;
    },
    has: (key) => keys.has(key),
  };
}

/** Whether `plan` is records read a page at a time rather than a plan held in memory. */
export function isRunRecords(
  plan: readonly ForgeRunObjectRecords[] | RunRecords,
): plan is RunRecords {
  return !Array.isArray(plan);
}

/** How many records a plan holds, in memory or read a page at a time. */
export function recordsIn(plan: readonly ForgeRunObjectRecords[] | RunRecords): number {
  return isRunRecords(plan)
    ? plan.objects.reduce((sum, object) => sum + object.count, 0)
    : plan.reduce((sum, object) => sum + object.ids.length, 0);
}

/** The objects of a plan, in its order. */
export function objectsIn(plan: readonly ForgeRunObjectRecords[] | RunRecords): string[] {
  return (isRunRecords(plan) ? plan.objects : plan).map((object) => object.objectApiName);
}

/**
 * A mark for each of an object's records by its place among them, a bit
 * each: which a removal took, without holding their ids.
 */
class PlaceMarks {
  private bits = new Uint8Array(0);

  add(place: number): void {
    const byte = place >> 3;
    if (byte >= this.bits.length) {
      const grown = new Uint8Array(Math.max(byte + 1, this.bits.length * 2, 64));
      grown.set(this.bits);
      this.bits = grown;
    }
    this.bits[byte] |= 1 << (place & 7);
  }

  has(place: number): boolean {
    const byte = place >> 3;
    return byte < this.bits.length && (this.bits[byte] & (1 << (place & 7))) !== 0;
  }
}

/** A date for each of an object's records by its place among them; NaN where none was read. */
class PlaceDates {
  private dates = new Float64Array(0);

  set(place: number, date: number): void {
    if (place >= this.dates.length) {
      const grown = new Float64Array(Math.max(place + 1, this.dates.length * 2, 64)).fill(
        Number.NaN,
      );
      grown.set(this.dates);
      this.dates = grown;
    }
    this.dates[place] = date;
  }

  at(place: number): number {
    return place < this.dates.length ? this.dates[place] : Number.NaN;
  }

  /** The latest of the dates from `from` to `to`, both included; NaN when none is. */
  latestWithin(from: number, to: number): number {
    let latest = Number.NaN;
    for (const date of this.dates) {
      if (date >= from && date <= to && !(date <= latest)) latest = date;
    }
    return latest;
  }
}

/** Whether `value` is the id of one of the run's records. */
function isRunRecord(value: unknown, runRecords: RecordKeys): boolean {
  return typeof value === 'string' && runRecords.has(recordKey(value));
}

/**
 * The dates a snapshot of the run's records reads them by, tried in turn: when
 * each was created, which dates a run that kept no dates of its own by the
 * org's clock, and when each was last modified; or, for an object that keeps
 * no `LastModifiedDate` — a relation of an email message — its system stamp
 * alone.
 */
const SNAPSHOT_DATE_COLUMNS: readonly { created?: string; modified: string; who?: true }[] = [
  // With who did both, for a removal that asks it (`readWhoChanged`).
  { created: 'CreatedDate', modified: 'LastModifiedDate', who: true },
  { created: 'CreatedDate', modified: 'LastModifiedDate' },
  { modified: 'SystemModstamp' },
];

/**
 * A record the platform adds on its own to a record it has just written: the
 * fields that tie it to the run, read with it, and whether they do.
 */
interface PlatformAdded {
  /** The fields read with the record to tell. */
  ends: readonly string[];
  /** Those read with them that an org may refuse: it is then told without. */
  counts?: readonly string[];
  /** Whether the record came with the run, by those fields. */
  cameWithRun: (
    row: Record<string, unknown>,
    runRecords: RecordKeys,
    wrote: Parameters<typeof postedWithRunsWrite>[1],
  ) => boolean;
}

/**
 * The records the platform adds on its own to a record right after it is
 * written, which come with the run and go with it: they never hold a record
 * of the run in the org. Each is read by the ends that tie it to the run
 * rather than by its date, because the platform writes it a moment after the
 * record — after the run's last write when that record was the last — and
 * dated, it read as added since the run and held the record. Seen on a
 * sandbox, cloning a quote with its account and files, and an account alone:
 *
 * - `ContentDocumentLink`: the owner's link and the record's link to a file
 *   the run wrote, stamped a second after the file. It came with the run when
 *   it links a document the run created to one of the run's records or to a
 *   user; a link to a file from before the run is someone's since.
 * - `DuplicateRecordItem`: a duplicate rule's report that the record matches
 *   others, written up to two seconds after the record, into a set the org
 *   already held. Cloning an account alone, it came after the run's last
 *   write and held the account. It is bookkeeping about the run's record,
 *   whenever it was written: the org deletes it with the record. Nor does it
 *   hold a set the removal takes, whichever record it names, when made in the
 *   time such a set is ({@link MADE_WITHIN_MS}): the contact a Frozen reload
 *   deactivated and the one it wrote again had a set of their own, which the
 *   item of the first, two seconds after the load, held. One added later may
 *   be someone's, and holds it.
 * - `ContentVersion`: a file's version, made with the file — the first one
 *   makes it — or as a new version of it, which moves the file's own dates
 *   (P-A6, a scratch org). A version of a file of the run's comes and goes
 *   with it, the file's dates saying whether it changed since: read by its
 *   own, a file made while a checkpoint was taken was held by its first
 *   version, dated before the checkpoint's end, and a rewind kept it.
 * - `FeedItem` of a record's creation (`RECORD_CREATED_POST`), posted on a
 *   record of the run as the run wrote it or what goes under it, in the same
 *   second or the next. Of a clone cut short and taken up, the 50 cases of
 *   the cut part's last call had theirs a second after it: read as added
 *   since, they held the cases and their account, and the removal of the
 *   whole run took them only with `--include-changed`. So are its posts of a
 *   change the run made to a record of its own, told from a change made since
 *   by their author and their date: see `postedWithRunsWrite`. A tracked
 *   change that came later goes too, when nobody commented or liked it
 *   (`unansweredPlatformPost`): the platform's own word of a change, it says
 *   nothing the record's own dates do not, and those keep a record someone
 *   changed since. Another run had written over two accounts and been taken
 *   back: the four tracked changes it left kept both, live.
 * - `AccountContactRelation` that is direct (`IsDirect`): the relation the
 *   platform writes for a contact saved with an account, and deletes with
 *   it. Of a Frozen load stopped and swept on a scratch org, the relations
 *   of 150 contacts read as records that stay and kept the contacts until
 *   `--include-changed`. Read by its contact, whatever its date; an indirect
 *   relation is someone's and is read by its dates.
 * - `Event` that is a copy in the calendar of a user the event invites
 *   (`IsChild`): written, changed and deleted with its event, whose own dates
 *   say whose it is. An invitee who set a reminder on theirs since the run
 *   would have kept the account the event is on.
 *
 * The same clone had the platform write QuoteHistory, Pricebook2History and
 * ContentDocumentHistory rows, which this check never reads (the org gives
 * them no page layout), and restamp each file's version seconds after the run,
 * which is read by its created and modified dates, both inside the run.
 */
const PLATFORM_ADDED: Readonly<Record<string, PlatformAdded>> = {
  ContentDocumentLink: {
    ends: ['ContentDocumentId', 'LinkedEntityId'],
    cameWithRun: (row, runRecords) => {
      const linked = row.LinkedEntityId;
      return (
        isRunRecord(row.ContentDocumentId, runRecords) &&
        (isRunRecord(linked, runRecords) ||
          (typeof linked === 'string' && linked.startsWith(USER_KEY_PREFIX)))
      );
    },
  },
  DuplicateRecordItem: {
    ends: ['RecordId', 'DuplicateRecordSetId'],
    cameWithRun: (row, runRecords, { spans }) =>
      isRunRecord(row.RecordId, runRecords) ||
      (isRunRecord(row.DuplicateRecordSetId, runRecords) &&
        spans.some(({ end }) => epochOf(row.CreatedDate) <= end + MADE_WITHIN_MS)),
  },
  AccountContactRelation: {
    ends: ['ContactId', 'IsDirect'],
    cameWithRun: (row, runRecords) =>
      row.IsDirect === true && isRunRecord(row.ContactId, runRecords),
  },
  [EVENT]: { ends: [COPY_FLAG], cameWithRun: (row) => isCopyForAnInvitee(EVENT, row) },
  ContentVersion: {
    ends: ['ContentDocumentId'],
    cameWithRun: (row, runRecords) => isRunRecord(row.ContentDocumentId, runRecords),
  },
  [RECORD_CREATED_POST.objectApiName]: {
    ends: [RECORD_CREATED_POST.parent, RECORD_CREATED_POST.field, 'CreatedById', 'CreatedDate'],
    counts: POST_COUNTS,
    cameWithRun: (row, runRecords, wrote) =>
      isRunRecord(row[RECORD_CREATED_POST.parent], runRecords) &&
      (row[RECORD_CREATED_POST.field] === RECORD_CREATED_POST.value ||
        unansweredPlatformPost(row) ||
        postedWithRunsWrite(row, wrote)),
  },
};

/** What the removal of a run's records needs from the org it wrote to. */
export type RemovalOrg = Pick<
  OrgSession,
  'query' | 'destroy' | 'describe' | 'describeGlobal' | 'update'
> & {
  /**
   * The org's clock now, as the org writes a date: the removal dates its own
   * start by it, as the org dates what the removal makes it do.
   */
  serverTime(): Promise<string>;
  /**
   * The id of the user the session writes as: what the org creates in answer
   * to the removal is created by that user.
   */
  userId(): Promise<string>;
  /**
   * A query that reads the org's recycle bin too (`queryAll`): what tells a
   * record deleted from one the session cannot see.
   */
  queryDeleted(soql: string): Promise<{ records: unknown[] }>;
  /**
   * Delete `ids` of one object through one Bulk API 2.0 `delete` job — to the
   * recycle bin, as a delete over REST sends them, never `hardDelete` — and
   * answer each of them, in their order. A removal sends this way the records
   * of an object past {@link BULK_DELETE_THRESHOLD}; absent, every delete
   * goes over REST.
   *
   * @param signal - A stop before the job is closed aborts it, and the org
   *   deletes none of its records; once closed, the job is awaited.
   * @param opened - Told the job's Id once the org opened it, awaited before
   *   the job has its records: what a journal of the deletes names it by.
   */
  bulkDestroy?(
    objectApiName: string,
    ids: readonly string[],
    signal?: AbortSignal,
    opened?: (jobId: string) => Promise<void>,
  ): Promise<BulkDeleteAnswer>;
  /**
   * When rewinds that gave records of the run back ran, and as which user,
   * on an org that reads those records as they were before (`asGivenBack`):
   * what that user made meanwhile is the org's answer to the rewind, as it is
   * to an earlier removal of the run ({@link RunRemovalOptions.removalSpans}).
   */
  givenBackSpans?(): Promise<readonly ForgeRemovalSpan[]>;
  /**
   * How a Bulk API job is read back by its id: whether one a killed run left
   * is still running as the run is taken back. Absent, none is read.
   */
  ingestJobs?: IngestJobReading;
  /**
   * What keeps the dates the removal moves on records of other runs, on an
   * org watched for them (`MovedDates.watching`): it is told what goes, and
   * what comes back outside of this session.
   */
  readonly dates?: DatesOfRemoval;
  /** Send a write the org's own calls do not cover, an undelete, noted as they are. */
  noted?: NotedCall;
  /** Forget the calls earlier removals left without an answer that the org ran (`callsDone.ts`). */
  earlierDone?: () => Promise<void>;
};

/** What only reads that org: nothing given it can write. */
export type ReadsOrg = Pick<RemovalOrg, 'query' | 'describe' | 'describeGlobal'>;

/** `options` with the spans `org` says of the rewinds that gave records of the run back. */
export async function withGivenBackSpans<T extends { removalSpans?: readonly ForgeRemovalSpan[] }>(
  org: Pick<RemovalOrg, 'givenBackSpans'>,
  options: T,
): Promise<T> {
  const spans = (await org.givenBackSpans?.()) ?? [];
  return spans.length === 0
    ? options
    : { ...options, removalSpans: [...(options.removalSpans ?? []), ...spans] };
}

/**
 * The org a removal works on, over a jsforce connection: the session the
 * cleanup work uses, the org's clock and the session's user, which only the
 * SOAP API tells, and its Bulk API 2.0 for the deletes past
 * {@link BULK_DELETE_THRESHOLD}.
 *
 * Each of its writes is noted on this machine while it is out: killed during
 * one, a rewind of the org waits for it (`writesNoted`).
 *
 * @param conn - The run's target org.
 * @param context - Names the work in the API-usage warnings.
 * @param noting - False for a rewind, which reads its own calls in its journal
 *   and would wait here for the one it takes up.
 */
export function removalOrg(conn: Connection, context: string, noting = true): RemovalOrg {
  const session = orgSession(conn, context);
  let asked: ReturnType<Connection['soap']['getUserInfo']> | undefined;
  /** Who the session is, asked once: the user it writes as, and its org. */
  const who = async (): ReturnType<Connection['soap']['getUserInfo']> => {
    try {
      return await (asked ??= conn.soap.getUserInfo());
    } catch (err: unknown) {
      asked = undefined;
      throw err;
    }
  };
  const org: RemovalOrg = {
    ...session,
    // With the tasks and events the org archived since they were written, which
    // a plain query leaves out: a removal took them for gone, and left them.
    query: (statement, given) => {
      const { soql, options } = archivedAsked(statement, given);
      return session.query(soql, options);
    },
    serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    userId: async () => (await who()).userId,
    queryDeleted: async (soql) => {
      const answer = await conn.query<Record<string, unknown>>(soql, { scanAll: true });
      return { records: answer.records };
    },
    bulkDestroy: (objectApiName, ids, signal, opened) =>
      bulkDeleteJob(jsforceBulk(conn), objectApiName, ids, signal, 'delete', opened),
    ingestJobs: jsforceBulk(conn),
  };
  if (!noting) return org;
  return writesNoted(org, {
    by: 'removal',
    runId: `${context} ${randomUUID()}`,
    orgId: async () => (await who()).organizationId,
  });
}

/** The ids of what a granted sweep takes: see {@link RunRemovalOptions.automationMade}. */
export interface SweptRecords extends ReadonlySet<string> {
  /**
   * Of those, the ones a record of the run hangs from, however far down, by
   * lookups the org deletes along: read below when the record they hang from
   * goes. Unread, the account of a run took the contact its flow made and,
   * with it, the task of the run on that contact someone had changed since.
   */
  readonly overRunRecords?: ReadonlySet<string>;
  /**
   * The date the sweep read of each, by its key: one someone changed later is
   * kept, and holds the record of the run it would have gone along with.
   */
  readonly dated?: (key: string) => number | undefined;
  /**
   * What someone changed of what the sweep and the removal have yet to
   * delete: a delete of either dates anew the records of the other.
   */
  readonly ahead?: ChangesAhead;
}

/**
 * How a removal of a run's records goes.
 *
 * The run's span is the target's, never this machine's: every date the
 * removal compares with it is the org's own, and against a clock a second
 * behind the org's, the records a run wrote last would read as changed since.
 * Given, it is what the run read back from the org as it ended
 * (`ForgeExecutionResult.writtenBetween`); absent — a run recorded before runs
 * kept it, or one whose dates could not all be read back — it is read from the
 * records and from when the run was recorded.
 */
export interface RunRemovalOptions {
  /**
   * The target's date of the run's first write: a record older than this did
   * not come with it. Absent, the earliest `CreatedDate` of the run's records,
   * or when the run began if that is later.
   */
  runStartedAt?: Date;
  /**
   * The target's date of the last stamp the run left: a record modified after
   * it was changed since. Absent, when the run was recorded, read on the
   * org's clock; or, with no such time, the start plus `runDurationMs`.
   */
  runEndedAt?: Date;
  /**
   * When the run stopped writing, on this machine's clock, for one whose end
   * is that of a call or a Bulk API job the org ended later
   * (`ForgeWrittenBetween.stoppedAt`):
   * what someone else than its user modified between the two is theirs, a
   * record of the run or one under it. A clone killed then removed took the
   * account a colleague had changed while its last call was landing.
   */
  runStoppedAt?: Date;
  /**
   * The objects such a call or job wrote, when it ended long after the run had
   * stopped (`ForgeWrittenBetween.landedLate`): what was there before and it
   * dated anew stays, whether someone changed it too being told by nothing.
   */
  landedLate?: readonly string[];
  /**
   * The statuses the run was giving back when it was killed
   * (`ForgeWrittenBetween.statusesSent`): a record the org dates after its end
   * for one of them is the run's, not one someone changed.
   */
  statusesSent?: readonly ForgeStatusSent[];
  /**
   * The updates the run had no answer of (`ForgeWrittenBetween.updatesSent`):
   * a record the org dates after its end for one of them is the run's too.
   */
  updatesSent?: readonly ForgeUpdateSent[];
  /** How long the run took, for a run whose end the target did not date. */
  runDurationMs?: number;
  /**
   * When the run was recorded, on this machine's clock, right after its last
   * write: for a run the target did not date, the latest that write can have
   * been, once read on the org's clock.
   */
  runRecordedAt?: Date;
  /**
   * How far the org's clock stood ahead of this machine's then, or as the run
   * stopped (`runStoppedAt`), in milliseconds, when the run kept it: measured as the removal starts
   * otherwise, which moves the run by whatever this machine's clock was set
   * by since. A record a colleague changed after a run dated an hour late by
   * it read as unchanged, and was deleted.
   */
  runRecordedAheadMs?: number;
  /**
   * For a run dated by `runRecordedAt` alone: end it with its last write as
   * the org dated it — the latest `CreatedDate` or `LastModifiedDate` of its
   * records, as the removal reads them, that falls within the run as this
   * machine's clock dates it, and the rest of that second — rather than
   * {@link CLOCK_LEEWAY_MS} after it was recorded. The leeway stands where
   * the org gave no such date: no record left, none written within it.
   *
   * A part of a clone cut and taken up is dated by its journal, on the
   * machine's clock. Live, a contact role the run's user made by hand under
   * the cut part's opportunity, eight seconds after that part ended, fell
   * within that leeway: removed by the journal, it was read as the run's and
   * went with the opportunity, unsaid. What the part's second pass wrote to its own
   * records is within it still: a lookup filled in, a status given back.
   */
  endedByItsWrites?: boolean;
  /**
   * When the run was not writing between its first write and its last, on the
   * org's clock, given how far that clock stands ahead now for a run that
   * kept no reading of it (`SyncRunKept.pauses`): what the user it wrote as
   * changed or made then, a person did by hand. A record of the run so
   * changed is kept as one changed since, and one so made holds the record it
   * hangs from. Absent, all that user did until the run's end is the run's.
   */
  writingPauses?: (orgAheadMs: number) => readonly Stretch[];
  /**
   * When the run had created its last record, on the org's clock, given as
   * {@link writingPauses} is, for one that wrote on after: with
   * `readWhoChanged`, a user who changed nearly all it created since is
   * someone, not the target's automation. Absent, it created until its end.
   */
  createdUntil?: (orgAheadMs: number) => number;
  /**
   * When a Bulk API job the run closed ended, as the org dated it
   * (`jobEndedLine`): the run ends no earlier, and the rest of that second,
   * however it is otherwise dated. The job writes on after its sender
   * stopped, and the platform makes records under what it writes as it does.
   * Ended with its last write, a part cut once its job had closed ended with
   * the job's last batch, live: the feed items the platform made a second
   * later under those 120 cases read as added since the run, and kept them.
   */
  writtenUntil?: Date;
  /**
   * The records of the calls the run was killed during, found in the org
   * since (`FOUND_AFTER_STOP`): created after the run's last line, they say
   * when those calls landed, and are read against that, the run's end
   * unmoved: a record that was there already and the org dated anew as they
   * landed stays, as one someone may have changed before (`lateLanding`).
   */
  foundSince?: readonly ForgeRunObjectRecords[];
  /**
   * What earlier removals of the run wrote to records they left in the org,
   * by record id: the `LastModifiedDate` the org left on each. A record last
   * modified no later than that was not changed since the run.
   */
  removalStamps?: Readonly<Record<string, string>>;
  /**
   * When earlier removals of the run that wrote to the org ran, and as which
   * user: what that user created meanwhile is the org's answer to one of
   * them, as what the removal's user creates once it is under way is its own.
   */
  removalSpans?: readonly ForgeRemovalSpan[];
  /**
   * What a call of the run whose answer was lost wrote to its records after
   * its last line, by record id: the `LastModifiedDate` the org left on each
   * (`landedLate`), read as {@link removalStamps} are, no removal having run.
   */
  lateStamps?: Readonly<Record<string, string>>;
  /**
   * Delete the records the run created that were modified since it ended too,
   * and let what was added to its records since go with them.
   */
  includeChanged: boolean;
  /**
   * What the run filled of the relations of contacts the target held before
   * it: emptied again before anything is deleted, those someone wrote to
   * since left as they are (`relationsGivenBack.ts`). None is deleted. One
   * entry a part of a run cut and taken up, the first first, each read
   * against its own end.
   */
  relationsFilled?: readonly RelationsFilled[];
  /**
   * The sweep of what the target's automation created during the run
   * (`sweepRunRecords`), made once the removal has read the run's records —
   * and so what changed since the run — and before its first write; it
   * resolves to whether it deleted anything. Made before that reading, a
   * sweep that deleted a child of one of the run's records with a roll-up
   * summary restamped that record as the org recalculated the summary, and
   * the removal then kept it as changed since the run. A stop during the
   * sweep stops the removal before its first write. It is handed the
   * removal's sizes and smaller calls ({@link splitting}): a sweep whose
   * deletes the target's automation refuses for a limit spends them with
   * the removal, one bound for the two.
   */
  sweep?: (splitting?: LimitSplitting) => Promise<boolean>;
  /**
   * The last part of a sweep granted with the removal, made once the run's
   * records are deleted: what the sweep found made for the run that a record
   * of the run points at through a lookup the org restricts the delete by —
   * an Asset a Case of the run names (`Case.AssetId`) — which goes only once
   * that record is gone. It resolves to whether it deleted anything; a
   * record of the run kept leaves what it points at, and says so. Absent,
   * nothing waits for the run's records. Handed the removal's sizes and
   * smaller calls, as {@link sweep} is.
   */
  afterRemoval?: (splitting?: LimitSplitting) => Promise<boolean>;
  /**
   * The size each object's deletes go at once the target's automation
   * refused one of its calls for a Salesforce limit, and the smaller calls
   * the removal allows itself (`sendSplittingOnLimits`): a rewind hands one
   * for the act, from what its gate read of the org's daily requests, shared
   * by its passes. Absent, the removal's own, of 2 000 smaller calls: it reads
   * none of the org's requests.
   */
  splitting?: LimitSplitting;
  /**
   * The ids of the records a granted sweep found made for the run by the
   * target's automation, which it deletes: a child among them, still in the
   * org when its parent's turn comes, holds none of the run's records back,
   * and goes along with it. Absent without a granted sweep: such a child
   * holds its parent as any record that stays.
   */
  automationMade?: SweptRecords;
  /**
   * The user the run wrote as, by Salesforce id, as the run kept it
   * (`ForgeExecutionResult.runUserId`): what the target's automation made
   * under the run's records was created as that user, and the platform's
   * copies of a synced quote's lines too. Absent — a run recorded before it
   * was kept, or whose org did not tell it — the creator of the run's own
   * record each is tied to stands for it; and what someone made under its
   * records as it wrote stays with them, whoever that is where these do not
   * tell it either.
   */
  runUserId?: string;
  /**
   * Asked before the removal's first write, when the user it runs as may not
   * delete the records of some objects of the run, as their describes say:
   * whether to remove the rest, leaving those, or to stop with nothing
   * removed. Absent, the rest is removed. Either way the records of those
   * objects are never sent: each object's result says why they stay. Asked
   * nothing, a removal deleted the children, then had every parent refused.
   * `rest` is what the removal sets out to delete of the other objects.
   */
  onUndeletable?: (
    objects: readonly UndeletableObject[],
    rest: readonly UndeletableObject[],
  ) => Promise<boolean>;
  /**
   * Take the records found neither in the org nor in its recycle bin for gone,
   * at the word of who runs the removal (`acceptedGone`); as not visible all
   * the same while the bin could not be read.
   */
  acceptNotVisible?: boolean;
  /**
   * Called once, right before the removal's first write — its sweep's
   * included —, once `onUndeletable` has been answered and all it reads first
   * is read: where a removal that mutes the target's automation takes its
   * lease. A person answering the question then holds no permission set
   * assigned; taken before it, the sets stayed assigned, renewed, for as long
   * as the question stayed open, and for nothing once it was answered no. Not
   * called by a preview, nor by a removal that stops before it writes.
   */
  beforeFirstWrite?: () => Promise<void>;
  /**
   * Stops the removal before its next call to the org, but for the calls that
   * give a status it changed for a delete back to the records it leaves, and
   * the reads of what it left on them.
   */
  signal?: AbortSignal;
  /** Told how many of the run's records are settled, after each step. */
  onProgress?: (settled: number, total: number, objectApiName: string) => void;
  /**
   * The run's other parts, each removed apart from this one: the part a
   * resume took the run up with, the part it resumed, a retry of it. What
   * this removal's deletes restamp of their records is said back, part by
   * part (`RunRemovalOutcome.otherPartStamps`), for each part's own removal
   * to read as the run's doing, not as a change since.
   */
  otherParts?: readonly RunPartAlongside[];
  /**
   * Parts of the run removed with the plan, by this one removal: those of a
   * journal removed whole, or what earlier removals of the run's other parts
   * left. Each of their records is read against its own part — its span, what
   * the parts after it wrote — as the plan's are against this one's; and they
   * go with the plan's, every object's records before those they hang from,
   * whichever part wrote them. Taken one part after the other, live, a run
   * cut and taken up kept half its cases for tasks the next part's turn then
   * deleted, and the items of an order the other part held activated.
   */
  withParts?: readonly RunPartTaken[];
  /**
   * The run's parts after the one removed, each with what it wrote beyond its
   * own records: see {@link RunLaterPart}. Absent, the plan's records are read
   * against the run's own end alone.
   */
  laterParts?: readonly RunLaterPart[];
  /**
   * Whether a record outside the plan, read hanging from one of its records
   * through a relationship the org deletes along, goes with that record
   * whatever its dates: read with them, against `runEnd`, the run's end on
   * the org's clock. The undo of a rewind names this way what came back with
   * a record the rewind brought back: older than the rewind, such a record
   * would hold its parent; sent on its own before it, Salesforce would keep
   * it in the recycle bin for good once its parent went after it.
   *
   * `theirs` says, with `readWhoChanged`, whether someone else than the run's
   * user changed it while the run was still writing.
   */
  goesWithParent?: (
    row: Readonly<Record<string, unknown>>,
    runEnd: number,
    theirs: boolean,
  ) => boolean;
  /**
   * With {@link goesWithParent}: what it names is read in turn for what hangs
   * from it, by the run's dates, as what came with the run is — it goes
   * whatever its own dates, but what someone hung under it since does not.
   * The undo of a rewind names so what came back with the records it sends
   * back to the recycle bin, which no other removal reads below: a record
   * added since under one of them went with it, unsaid. Absent, what it
   * names goes as it is, unread further down: a Frozen reload names so the
   * records of the other loads it replaces, whose own removal reads them by
   * their own load's dates.
   */
  goesWithParentReadBelow?: true;
  /**
   * Told each record of the plan it leaves counted `keptChanged`, with who had
   * last modified it, where the org says, and when, read before its first
   * write: the undo of a rewind names them.
   */
  onKept?: (objectApiName: string, id: string, last: { by?: string; at: number }) => void;
  /**
   * What someone changed of the records it has yet to delete, kept by the act
   * it is part of too: what that brings back or gives values back before the
   * deletes dates them anew (`changedMeanwhile.ts`).
   */
  ahead?: ChangesAhead;
  /**
   * Set when what goes along with the plan's records was read before the
   * removal, as far down as it hangs, and taken along once accepted: a
   * rewind's plan reads every record of its checkpoint's objects that hangs
   * from what it deletes, keeps what holds a record it leaves, and asks
   * before it takes along what outside them was created since. What hangs
   * from a record that goes along is then not read again, a level further
   * down: the rewind's estimate prices the reads its removal sends.
   */
  alongAccepted?: true;
  /**
   * Records outside the plan that go with a parent of the plan and are set to
   * Draft with its own, before any delete: an order past Draft keeps the
   * account it hangs from from being deleted, which then refuses it whatever
   * goes with it (a rewind of a clone, live). What the removal leaves of them
   * gets its status back as its own do.
   */
  alongToDraft?: RunRecords;
  /**
   * Read the run's records as the removal reads them before its first write —
   * what is still in the org, in its recycle bin or nowhere, what changed
   * since the run and who changed it, which objects the user may not delete —
   * and stop there, writing nothing: what it would do is said per object
   * (`RunRemovalOutcome.preview`). The sweep is not made and `onUndeletable`
   * is not asked. What hangs from the records, which a real removal reads at
   * each object's turn, record by record, is not read: a record kept for
   * records that stay is counted with those it would delete — unless
   * `previewHeld` asks for it.
   */
  previewOnly?: boolean;
  /**
   * With `previewOnly`: read too what hangs from the records it would send,
   * as a real removal reads it at each object's turn, children first — a
   * record of the run kept for one that stays then stays itself, and holds
   * its parents — and count apart the records it would keep for them
   * (`RemovalPreviewObject.keptDependents`). So are the rows locked under an
   * order past Draft that stays: one changed by hand kept its items, their
   * prices, products and account from the removal, which its preview counted
   * to delete. With `automationMade`, what a sweep asked for with the removal
   * takes holds nothing.
   *
   * A Frozen reload's purge deleted the records of the loads it replaced
   * without reading what hung from them: a contact made by hand under one of
   * their accounts went with the account, unsaid, the reload a success.
   */
  previewHeld?: boolean;
  /**
   * With `previewHeld`: the ids of records that stay in the org, the run's or
   * not, with the record of the run each hangs from, and with what that one
   * hangs from in turn, up to the top. Those of the run are counted apart
   * (`RemovalPreviewObject.keptInPlace`), neither held nor deleted, unless a
   * record that stays and is not named here hangs from them too; one changed
   * since the run is counted so as well, its change taking nothing more from
   * it. A Frozen reload names so what its purge deactivates instead of
   * deleting.
   */
  keptInPlace?: ReadonlySet<string>;
  /**
   * With `previewHeld`: of the records `ids` of an object, found hanging from
   * the run's, those a removal gives their values from before back ahead of
   * its first delete, by their first fifteen characters. By then they hang
   * where they did before the run, and hold none of its records: a contact a
   * Sync run moved under an account it created.
   */
  givenBackFirst?: (objectApiName: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /**
   * Say what goes from under the run's records it keeps as changed: what the
   * run wrote under one goes all the same (`ForgeUndoObjectResult.takenUnderKept`).
   * Costs, for each object it keeps some of, its describe and a read per 200
   * of them of each of the run's objects that hangs from it. Without
   * `previewHeld`, a preview counts there those the removal would keep for
   * records that stay. With `otherParts`, it says too what goes from under the
   * records of those parts changed since them
   * (`ForgeUndoObjectResult.takenUnderOtherParts`), which a preview reads for
   * it as the removal does.
   */
  sayTakenUnderKept?: true;
  /**
   * Read who last modified each record of the run, and what hangs from it:
   * one someone else than the run's user changed while it was still writing
   * is kept, as one changed since is, where it went with the rest and nothing
   * said it (`changedWhileWriting`). Costs nothing more to read, but for the
   * kind of the users found, asked once.
   */
  readWhoChanged?: true;
  /**
   * Its records someone changed while a call of it waited to go again, as the
   * run kept them (`changedAsItWrote.ts`): changed since the run, whatever the
   * org dates them and whoever it names, the run's own user included. Read of
   * the span of each of its parts (`spanDatedOf`), whichever is removed.
   */
  changedAsItWrote?: readonly string[];
  /**
   * With `readWhoChanged`: the users the run wrote as, given for that alone,
   * where `runUserId` is not: a rewind may be taken up by another user, and
   * what it brought back was created long before, by anyone, which tells
   * nothing of who brought it back.
   */
  wroteAs?: readonly string[];
  /**
   * With `readWhoChanged`: who was the last to modify the run's records as it
   * ended, where it counted it (`ForgeWrittenBetween.lastModified`).
   */
  lastModified?: readonly ForgeLastModified[];
  /**
   * With `readWhoChanged`, of a run cut and taken up whose parts are all
   * known: what each counted so, a part nothing is left of included, and how
   * many records they created. Absent, the parts given say it of themselves.
   */
  countedByParts?: CountedByParts;
  /**
   * With `readWhoChanged`: which part of the run the plan is, for what this
   * removal counts of it to be kept with when it ran
   * (`ForgeRemovalSpan.counted`) and read by the next one. Absent, a removal
   * after another counts nothing.
   */
  ofPart?: RunPartNamed;
}

/**
 * What a removal would do with one object's records, read before its first
 * write (`RunRemovalOptions.previewOnly`). Every record of the object is
 * counted once: `toDelete`, `alreadyGone`, `keptChanged`, `undeletable`,
 * `notVisible`, `unread` and, when they were read, `keptDependents` and
 * `keptInPlace` add up to `planned`.
 */
export interface RemovalPreviewObject {
  objectApiName: string;
  /** The run's records of the object: what the removal sets out to take. */
  planned: number;
  /**
   * In the org, and sent: unchanged since the run, or changed since and
   * included. The org may still refuse some, and the removal keep some for
   * records that stay, which only a real removal finds out.
   */
  toDelete: number;
  /**
   * Found deleted, as a read of the recycle bin finds them: gone, as the
   * removal counts them, and never counted as records a restore brings back.
   * A record emptied from the bin reads deleted as one still in it, and a
   * child deleted on its own before its parent stays in the bin for good once
   * the parent goes too: no read tells either from one that would come back.
   */
  alreadyGone: number;
  /**
   * In the org and modified since the run ended, by the org's clock, by
   * anyone; or an article version whose article holds a version the run did
   * not write, which deleting the article would take with it.
   */
  changedSince: number;
  /**
   * Of those, the ones the removal keeps for their change: all of them, unless
   * changed records are included, but those counted under `keptInPlace`.
   */
  keptChanged: number;
  /** Of `keptChanged`, as the removal counts them: see `ForgeUndoObjectResult.keptRedated`. */
  keptRedated?: number;
  /** Of `keptChanged` too: see `ForgeUndoObjectResult.keptChangedDuring`. */
  keptChangedDuring?: number;
  /** As the removal counts them: see `ForgeUndoObjectResult.redatedByAutomation`. */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /** What it would take from under those: see `ForgeUndoObjectResult.takenUnderKept`. */
  takenUnderKept?: TakenUnderKept;
  /** Of `toDelete`: see `ForgeUndoObjectResult.takenUnderOtherParts`. */
  takenUnderOtherParts?: TakenUnderKept;
  /** Who last modified the records changed since, by user Id: how many each. */
  changedBy: Record<string, number>;
  /** In the org, of an object the user the removal runs as may not delete: left, never sent. */
  undeletable: number;
  /**
   * Found neither in the org nor in its recycle bin: out of the sight of the
   * user the removal runs as, or deleted for good. Never counted as removed.
   */
  notVisible: number;
  /** Of an object the removal could not read at all: none of them would be sent. */
  unread: number;
  /**
   * Of `planned`, the records the platform copied as the run wrote — the
   * lines of a quote the run synced — that the run's id map does not hold
   * (`ForgeUndoObjectResult.platformCopies`). Absent when none.
   */
  platformCopies?: number;
  /**
   * Read when the preview was asked what hangs from the records
   * (`RunRemovalOptions.previewHeld`): of the records it would send, those a
   * record staying in the org hangs from, which a removal keeps
   * (`ForgeUndoObjectResult.keptDependents`), counted here and no longer in
   * `toDelete`. Absent otherwise.
   */
  keptDependents?: number;
  /** The objects of the records that hold them, by API name, as a removal names them. */
  heldBy?: string[];
  /**
   * Of `keptDependents`, those kept as the org did not say all that hangs from
   * them (`ForgeUndoObjectResult.heldUnread`). Absent when none.
   */
  heldUnread?: number;
  /** Of `keptDependents`, those the user may not delete a record under: see {@link ForgeUndoObjectResult.heldByRefused}. */
  heldByRefused?: number;
  /** The objects of those records, by API name. */
  refusedHolders?: string[];
  /**
   * Of `keptDependents`, those held by nothing but records the target's
   * automation likely made for the run, which a sweep takes first
   * (`ForgeUndoObjectResult.heldByAutomation`). Absent when none.
   */
  heldByAutomation?: number;
  /**
   * Read when the preview was asked what hangs from the records: what the
   * org would take along with the records it would send that the run did not
   * write, come with them as it wrote (`ForgeUndoObjectResult.cameAlong`).
   * Absent when none would go so.
   */
  cameAlong?: { count: number; objects: string[] };
  /**
   * Read when the preview was asked what hangs from the records: what another
   * part of the run wrote under the records it would send, which the org
   * deletes only with them (`ForgeUndoObjectResult.tookOfOtherParts`).
   * Absent when none would go so.
   */
  tookOfOtherParts?: { count: number; objects: string[] };
  /**
   * With changed records included, what hangs from the records it would send
   * that someone added or changed since the run, which the org would take
   * along (`ForgeUndoObjectResult.tookAlong`). Absent when none would go so.
   */
  tookAlong?: { count: number; objects: string[] };
  /**
   * Of the records it would send, or keep as changed since, those named as
   * kept in place, or that stay with one that is
   * (`RunRemovalOptions.keptInPlace`), counted here and no longer in
   * `toDelete` or `keptChanged`. Absent when none does.
   */
  keptInPlace?: number;
  /** Why records stay, or could not be told, in the org's words where it gave them. */
  reasons: string[];
}

/** What a removal of a run's records would do, read before its first write, nothing written. */
export interface RunRemovalPreview {
  /** Per object, in the order the removal would take them: children before their parents. */
  objects: RemovalPreviewObject[];
  /** The names of the users `changedBy` and `redatedByAutomation` name, by user Id, where the org said them. */
  userNames: Record<string, string>;
  /**
   * The objects of the run's other parts whose changes could not be read,
   * where `sayTakenUnderKept` asked for them: what goes from under their
   * records is not counted, as the reasons of the objects under them say.
   */
  otherPartsUnread?: string[];
}

/**
 * Another part of the run a removal takes one part of, as that part's own
 * removal would read it: its records left in the org, its span, and what its
 * earlier removals stamped.
 *
 * Removed part by part from the panel, a clone killed while it wrote an
 * opportunity outside its graph and then resumed lost that opportunity: the
 * resumed part's removal deleted the contact role it had written under it,
 * the org dated the opportunity anew as modified by the removal's user, and
 * the killed part's removal kept it as changed since the run. Its removal
 * spans stay out of it: what the removal's user created meanwhile is read as
 * a removal's doing, and a record a colleague hung under the part's records
 * would go with them.
 */
export interface RunPartAlongside {
  /** Its records left in the org, children before their parents. */
  plan: readonly ForgeRunObjectRecords[] | RunRecords;
  /** Its span, as {@link RunRemovalOptions} takes a run's. */
  span: Pick<
    RunRemovalOptions,
    | 'runStartedAt'
    | 'runEndedAt'
    | 'runStoppedAt'
    | 'landedLate'
    | 'statusesSent'
    | 'updatesSent'
    | 'runDurationMs'
    | 'runRecordedAt'
    | 'runRecordedAheadMs'
    | 'endedByItsWrites'
    | 'writtenUntil'
    | 'foundSince'
    | 'lastModified'
    | 'changedAsItWrote'
  >;
  /** What its earlier removals stamped: see {@link RunRemovalOptions.removalStamps}. */
  removalStamps?: Readonly<Record<string, string>>;
  /** The run's parts after it: see {@link RunRemovalOptions.laterParts}. */
  laterParts?: readonly RunLaterPart[];
}

/** A part of the run removed with others, in one removal: see {@link RunRemovalOptions.withParts}. */
export type RunPartTaken = Pick<RunPartAlongside, 'span' | 'laterParts'> & {
  /** Its records left in the org, children before their parents. */
  plan: readonly ForgeRunObjectRecords[];
  /** Which part of the run it is: see {@link RunRemovalOptions.ofPart}. */
  ofPart?: RunPartNamed;
};

/**
 * A later part of the run — the part a resume took the run up with — as a
 * removal of an earlier part reads what it wrote beyond the records it
 * created: the lookups the earlier part's records owed, filled in, a status
 * given back (`wrote`), and the records it linked to (`linked`).
 *
 * Cut right after its opportunity and taken up, a clone was removed part by
 * part, live: the resume had filled in the opportunity's synced quote, and
 * given the contact role the platform wrote with it the source's fields. The
 * cut part's removal, read against its own end, kept the opportunity as
 * changed since the run, and the contact for a role it took for the target's
 * automation's. What the run wrote is no change since it, and a record it
 * linked to that the org made as the run wrote goes with the record it hangs
 * from: last modified no later than the end of the part that wrote it, as
 * that part's own records are read. Changed after it, by anyone, it stays.
 */
export interface RunLaterPart {
  /**
   * Its span, as {@link RunRemovalOptions} takes a run's. Dated by this
   * machine's clock alone, it ends {@link CLOCK_LEEWAY_MS} after the part was
   * recorded, whatever `endedByItsWrites` says: the only date the org gave
   * what it wrote to an earlier part's record, or to one it linked to, is
   * that record's own, which is what is read against this end.
   */
  span: Pick<
    RunRemovalOptions,
    | 'runStartedAt'
    | 'runEndedAt'
    | 'runDurationMs'
    | 'runRecordedAt'
    | 'runRecordedAheadMs'
    | 'changedAsItWrote'
  >;
  /**
   * When the last write it kept the dates of (`stamped`) went, on this
   * machine's clock: one never answered may have landed until then, after the
   * end of a part killed in its second pass. Nothing else of it is read
   * against this date.
   */
  lastSentAt?: Date;
  /**
   * Set on a retry of the run, and on what took that retry up: asked for once
   * the part before it had ended, hours or days after. A record it linked to
   * that was last modified between the two is one someone changed.
   */
  apart?: true;
  /**
   * Records of earlier parts it wrote to, by id: the run's until it ended,
   * where it noted no date (`stamped`). Not named so of one that went `apart`.
   */
  wrote?: readonly string[];
  /**
   * Records it linked to, by id: one created once the run began, which hangs
   * from a record of the plan, goes with it.
   */
  linked?: readonly string[];
  /** What a part of 1.93.0 found changed as it began, of the records earlier parts created. */
  found?: readonly ForgeFoundAtResume[];
  /**
   * How its writes found and left the records of earlier parts they went to
   * or under: what tells one the org dated anew as it wrote from one someone
   * changed. Absent — a part of a version before —, one it wrote under reads
   * as changed since the run: see `ownLaterWrites`.
   */
  stamped?: readonly ForgeStampedAtResume[];
  /** The statuses it was giving back when it was killed: see {@link RunRemovalOptions.statusesSent}. */
  statusesSent?: readonly ForgeStatusSent[];
  /** The updates it had no answer of: see {@link RunRemovalOptions.updatesSent}. */
  updatesSent?: readonly ForgeUpdateSent[];
  /** What it filled of relations it did not make: of one the part before filled too, no change since. */
  relationsFilled?: RelationsFilled;
}

/**
 * By record key, the statuses a part and those after it were giving back when
 * each was killed, on the org's clock.
 */
function statusesUnanswered(
  part: Pick<RunPartAlongside, 'span' | 'laterParts'>,
  orgAheadMs: number,
): Map<string, StatusUnanswered[]> {
  return unansweredByRecord(
    [
      { sent: part.span.statusesSent, span: part.span },
      ...(part.laterParts ?? []).map(({ statusesSent, span }) => ({ sent: statusesSent, span })),
    ].map(({ sent, span }) => ({ sent, aheadMs: span.runRecordedAheadMs ?? orgAheadMs })),
  );
}

/** The updates a part and those after it had no answer of, each with how far the org's clock stood ahead. */
function updatesUnanswered(
  { span, laterParts = [] }: Pick<RunPartAlongside, 'span' | 'laterParts'>,
  orgAheadMs: number,
): UpdatesOfPart[] {
  return [{ updatesSent: span.updatesSent, span }, ...laterParts].map((part) => ({
    sent: part.updatesSent,
    aheadMs: part.span.runRecordedAheadMs ?? orgAheadMs,
  }));
}

/** When a later part of the run wrote, and whether it was asked for apart: see {@link RunLaterPart.apart}. */
type LinkedSpan = { start: number; end: number; apart?: true };

/**
 * The span of the latest of `parts` that linked to each record, by record
 * key, on the org's clock: a part whose end cannot be read on it names none.
 */
function linkedLaterOf(
  parts: readonly RunLaterPart[] | undefined,
  orgAheadMs: number,
): Map<string, LinkedSpan> {
  const spans = new Map<string, LinkedSpan>();
  for (const part of parts ?? []) {
    const { start, end } = runSpan(part.span, [], orgAheadMs);
    if (!Number.isFinite(end)) continue;
    const span = { start, end, ...(part.apart ? { apart: part.apart } : {}) };
    for (const id of part.linked ?? []) {
      const key = recordKey(id);
      if (!(span.end <= (spans.get(key)?.end ?? Number.NEGATIVE_INFINITY))) spans.set(key, span);
    }
  }
  return spans;
}

/**
 * The records of a run someone changed as it wrote, by key, whichever of its
 * parts told it: a part taken up writes to the records of those before it. An
 * earlier removal of the run was told of some too, as it wrote: theirs until a
 * later one, asked to, gave them back, and left its own date on them.
 */
function changedAsTheyWrote(
  run: Pick<
    RunRemovalOptions,
    | 'changedAsItWrote'
    | 'laterParts'
    | 'withParts'
    | 'otherParts'
    | 'removalSpans'
    | 'removalStamps'
  >,
): Set<string> {
  const parts = [...(run.withParts ?? []), ...(run.otherParts ?? [])];
  const later = [run, ...parts].flatMap(({ laterParts }) => laterParts ?? []);
  const spans = [run, ...[...parts, ...later].map(({ span }) => span)];
  const told = new Set(
    spans.flatMap(({ changedAsItWrote = [] }) => changedAsItWrote.map(recordKey)),
  );
  const ofRemovals = (run.removalSpans ?? []).flatMap(({ last, changedAsItWrote = [] }) =>
    changedAsItWrote.map((id) => ({ key: recordKey(id), last: epochOf(last) })),
  );
  if (ofRemovals.length === 0) return told;
  const stamps = new Map(
    Object.entries(run.removalStamps ?? {}).map(([id, at]) => [recordKey(id), epochOf(at)]),
  );
  for (const { key, last } of ofRemovals) {
    if (!((stamps.get(key) ?? Number.NaN) > last)) told.add(key);
  }
  return told;
}

/** The keys of the records of `parts`, as one: see {@link DependentsContext.otherPartRecords}. */
function otherPartRecordsOf(parts: readonly RunPartAlongside[] = []): RecordKeys | undefined {
  if (parts.length === 0) return undefined;
  const records = parts.map(({ plan }) => (isRunRecords(plan) ? plan : runRecordsOf(plan)));
  return { has: (key) => records.some((part) => part.has(key)) };
}

/** The objects the records of `parts` are of. */
function otherPartObjectsOf(parts: readonly RunPartAlongside[] = []): Set<string> {
  return new Set(parts.flatMap(({ plan }) => objectsIn(plan)));
}

/** A part of the run a removal takes, its records and what the org holds of them now. */
interface PartRead {
  records: RunRecords;
  span: RunPartTaken['span'];
  laterParts?: readonly RunLaterPart[];
  ofPart?: RunPartNamed;
  /** What the org holds of its records, per object. */
  snapshots: Map<string, ObjectSnapshot>;
}

/** When a part of the run wrote, on the org's clock, as what hangs from its records is read against. */
interface PartSpan {
  start: number;
  end: number;
  /** When it had stopped writing, a call of it still under way until `end`: see {@link RunRemovalOptions.runStoppedAt}. */
  stoppedAt?: number;
  /** That call, when it landed long after: see {@link RunRemovalOptions.landedLate}. */
  late?: LateCall;
  /** When it was not writing: see {@link RunRemovalOptions.writingPauses}. */
  pauses?: readonly Stretch[];
  /** When it had created its last record: see {@link RunRemovalOptions.createdUntil}. */
  createdUntil?: number;
  /**
   * By key, the records a later part of the run linked to, with that part's
   * span: see {@link RunLaterPart.linked}.
   */
  linkedLater?: ReadonlyMap<string, LinkedSpan>;
  /** When a call the part was killed during landed, after its end: see {@link RunRemovalOptions.foundSince}. */
  landed?: Landing;
}

/** When a part wrote, until `end`, as whose a change of its records is read from. */
function wroteUntil({ start, pauses, createdUntil }: PartSpan, end: number): Wrote {
  return {
    start,
    end,
    ...(pauses ? { pauses } : {}),
    ...(createdUntil !== undefined ? { createdUntil } : {}),
  };
}

/** Each time a part of `spans` wrote, with its place among them: its span, and a call that landed after it. */
function writtenIn(
  spans: readonly PartSpan[],
): Array<{ part: number; start: number; end: number } & Partial<Pick<Landing, 'created'>>> {
  return spans.flatMap(({ start, end, landed }, part) => [
    { part, start, end },
    ...(landed ? [{ part, ...landed }] : []),
  ]);
}

/** The records of `parts` as one: each object's, part after part. */
function recordsOfParts(parts: readonly RunRecords[]): RunRecords {
  if (parts.length === 1) return parts[0];
  const counts = new Map<string, number>();
  for (const { objectApiName, count } of parts.flatMap((part) => part.objects)) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + count);
  }
  return {
    objects: [...counts].map(([objectApiName, count]) => ({ objectApiName, count })),
    pages: async function* (objectApiName) {
      for (const part of parts) yield* part.pages(objectApiName);
    },
    has: (key) => parts.some((part) => part.has(key)),
  };
}

/** What the org holds of an object's records, from what was read of each part's, in their order. */
function snapshotOfParts(
  parts: ReadonlyArray<{ snapshot: ObjectSnapshot; count: number }>,
): ObjectSnapshot {
  if (parts.length === 1) return parts[0].snapshot;
  const whole = emptySnapshot();
  let at = 0;
  for (const { snapshot, count } of parts) {
    for (let place = 0; place < count; place++) {
      const modified = snapshot.modified.at(place);
      if (snapshot.changes) {
        (whole.changes ??= new PlaceChanges()).set(at, snapshot.changes.at(place, modified));
      }
      const before = snapshot.before?.get(place);
      if (before) (whole.before ??= new Map()).set(at, before);
      whole.modified.set(at++, modified);
    }
    for (const key of snapshot.missing) whole.missing.add(key);
    for (const key of snapshot.binned) whole.binned.add(key);
    whole.firstCreated = earliest(whole.firstCreated, snapshot.firstCreated);
    whole.lastCreated = latest(whole.lastCreated, snapshot.lastCreated);
    whole.modifiedColumn ??= snapshot.modifiedColumn;
    whole.error ??= snapshot.error;
    whole.binError ??= snapshot.binError;
    whole.changesUnread ??= snapshot.changesUnread;
  }
  return whole;
}

/**
 * `parts` as {@link ownLaterWrites} reads them, on the org's clock, the first
 * first; one whose end cannot be read on it is left out.
 */
function laterPartsRead(
  parts: readonly RunLaterPart[] | undefined,
  orgAheadMs: number,
): LaterPart[] {
  const read: LaterPart[] = [];
  for (const { span, lastSentAt, wrote, found, stamped } of parts ?? []) {
    const { end } = runSpan(span, [], orgAheadMs);
    if (!Number.isFinite(end)) continue;
    const aheadMs = span.runRecordedAheadMs ?? orgAheadMs;
    const lastSent = (lastSentAt?.getTime() ?? Number.NaN) + aheadMs + CLOCK_LEEWAY_MS;
    read.push({
      end,
      ...(lastSent > end ? { lastSent } : {}),
      aheadMs,
      wrote: new Set((wrote ?? []).map(recordKey)),
      found: foundByRecord(found),
      ...(stamped ? { stamps: new Map(stamped.map((s) => [recordKey(s.id), s])) } : {}),
    });
  }
  return read.sort((a, b) => a.end - b.end);
}

/** An object of a run whose records the user a removal runs as may not delete, and how many it holds. */
export interface UndeletableObject {
  objectApiName: string;
  records: number;
}

/** Why the records of an object the user may not delete stay, as its result says it. */
export function undeletableReason(objectApiName: string, records: number): string {
  return (
    `The user SandForge connects as may not delete ${objectApiName} records in this org: ` +
    `the ${records} record(s) of the run stay, and were not sent.`
  );
}

/**
 * What an object's result says of its records found neither in the org nor
 * in its recycle bin, never said to be out of a bin that was not read.
 *
 * @param binError - Why the recycle bin could not be read, when it could not.
 */
function notVisibleNoteOf(count: number, binError: string | undefined): string {
  if (binError !== undefined) {
    return (
      `Not visible: ${count} record(s) not found in the org, as the user the removal runs as ` +
      "sees them — out of that user's sight, in the recycle bin, or deleted for good — are not " +
      `counted as deleted (the recycle bin could not be read: ${binError})`
    );
  }
  return (
    `Not visible: ${count} record(s) found neither in the org nor in its ` +
    "recycle bin, as the user the removal runs as sees them — out of that user's sight, " +
    'or deleted for good — are not counted as deleted.'
  );
}

/**
 * `objects`, the results of a removal that was stopped, with what the stop
 * kept it from reaching: on each object it reached, the records it had not
 * settled — deleted, found gone, kept or refused — and, after them, each
 * object of `plan` it never reached, with every record of it. Stopped part
 * way, a removal named only the objects it had reached: its output and its
 * audit entry listed the contacts it deleted, not the account it never got
 * to, which only the next removal's plan named.
 *
 * @param plan - The objects the removal set out to take, in its order.
 * @param copiesOf - How many of an object's records are the platform's copies.
 */
function withNotReached(
  objects: ForgeUndoObjectResult[],
  plan: ReadonlyArray<{ readonly objectApiName: string; readonly count: number }>,
  copiesOf: (objectApiName: string) => number,
): ForgeUndoObjectResult[] {
  for (const object of objects) {
    const settled =
      object.deleted +
      object.alreadyGone +
      object.keptChanged +
      object.keptDependents +
      object.refused +
      (object.notVisible ?? 0) +
      (object.acceptedGone ?? 0);
    if (object.planned > settled) object.notReached = object.planned - settled;
  }
  const named = new Set(objects.map((object) => object.objectApiName));
  for (const { objectApiName, count } of plan) {
    if (count === 0 || named.has(objectApiName)) continue;
    named.add(objectApiName);
    objects.push({
      ...new ObjectRemoval(objectApiName, count, copiesOf(objectApiName)).result,
      notReached: count,
    });
  }
  return objects;
}

/** Whether a removal went through an object: none of its records left to a delete, a first or a second one. */
function wentWhole(object: ForgeUndoObjectResult): boolean {
  return (object.notReached ?? 0) + object.refused + object.keptDependents === 0;
}

/** Of an object's result, what nothing but records the target's automation likely made held. */
export type AutomationHeld = Pick<
  ForgeUndoObjectResult,
  'heldByAutomation' | 'heldByAutomationAfterRun' | 'heldByAutomationAlong' | 'automationHolders'
>;

/** What a removal did, object by object. */
export interface RunRemovalOutcome {
  /**
   * The objects of the run whose records the user the removal runs as may
   * not delete, as their describes say. Absent when there is none.
   */
  undeletable?: UndeletableObject[];
  /**
   * Set when the removal stopped before its first write, asked about
   * {@link undeletable} (`RunRemovalOptions.onUndeletable`): nothing was removed.
   */
  stoppedForUndeletable?: true;
  /**
   * Per object, in the order they were removed. A removal stopped before it
   * was through names every object of the plan, the ones it never reached
   * after the others, each with the records it did not reach
   * (`ForgeUndoObjectResult.notReached`); one stopped for
   * {@link stoppedForUndeletable} names none.
   */
  objects: ForgeUndoObjectResult[];
  /** Whether the removal was stopped before it was through. */
  cancelled: boolean;
  /** What became of what the run filled of relations it did not make (`relationsFilled`). */
  relations?: ForgeRelationsGivenBack;
  /**
   * The run's records the removal deleted, or found gone, by their ids as the
   * plan names them: what a caller that keeps the run's records — a Frozen
   * load's mapping — no longer has in the org. Empty when the records were
   * handed over a page at a time (`RunRecords`): see `left`.
   */
  gone: string[];
  /**
   * The run's records the removal left in the org — kept, refused, not
   * visible, or not reached — per object a page at a time, read again from
   * the records it was handed: what the next removal sets out to take.
   */
  left(): AsyncIterable<ForgeRunObjectRecords>;
  /**
   * The records the org refused to delete, each with what it said of it: the
   * reasons of the object's result are of all its records. Absent when the
   * removal sent nothing.
   */
  refusals?(): Iterable<{ objectApiName: string; id: string; reason: string }>;
  /**
   * What this removal left on records of the run it did not delete — what it
   * wrote to them, and what the org wrote in answer to its deletes — by record
   * id: the `LastModifiedDate` the org left on each, for a later removal to
   * pass back as `removalStamps`. Only records unchanged since the run when it
   * began, and last modified by its user since it started, are named: a change
   * someone made stays a change.
   */
  stamps: Record<string, string>;
  /**
   * When this removal ran, by the org's clock, and as which user, for a later
   * removal to pass back in `removalSpans`. Absent when it wrote nothing, and
   * when the org did not tell its clock or its user.
   */
  span?: ForgeRemovalSpan;
  /**
   * What this removal left on the records of the run's other parts, one map
   * per part in the order `RunRemovalOptions.otherParts` gives them, as
   * {@link stamps} says it of the part removed: only records unchanged since
   * their own part when it began, and last modified by its user since it
   * started. Absent when no other part was given, or when it wrote nothing.
   */
  otherPartStamps?: Array<Record<string, string>>;
  /**
   * The records of each of those parts that went with the ones deleted, which
   * locked them (`ForgeUndoObjectResult.tookOfOtherParts`), in the same order,
   * by the first fifteen letters of their ids: that part has as many fewer
   * left. Absent when none did. Set with {@link preview} too, of those that
   * would go.
   */
  otherPartsTook?: string[][];
  /**
   * What the removal would do, set when it was asked for that alone
   * (`RunRemovalOptions.previewOnly`) and read through: it wrote nothing,
   * `objects` is empty and `left` gives back every record it was handed.
   */
  preview?: RunRemovalPreview;
  /**
   * The duplicate record sets the target's duplicate rules made of the run's
   * records that the removal read and set out to take with them
   * (`duplicateSetsOf`), by id, whatever became of each: counted on its own
   * line. A caller's pass that takes the sets the deletes left empty
   * (`duplicateSetsOfRemoval`) leaves these to it. Absent when it read none.
   * Said by a {@link preview} too, as the removal would read them.
   */
  duplicateSets?: string[];
  /**
   * Of a removal of several parts of the run (`RunRemovalOptions.withParts`),
   * part by part in the order they were handed over, the plan's first: what
   * nothing but records the target's automation likely made held of each
   * part's records, per object. Those are the sweep's of that part alone to
   * take. Absent for a removal of one part.
   */
  automationHeldByPart?: AutomationHeld[][];
  /**
   * Set with {@link preview}: the run's records it would keep, by key, though
   * their object's other records go — changed since the run, changed records
   * not included, an article version kept for its article, or, when it reads
   * what hangs from them, kept for a record that stays. The pass after
   * a removal's deletes takes a duplicate record set once every record it
   * names went: judged by object, a set naming a record the removal sends
   * was one it "may" take, beside one it keeps. Absent when it keeps none so.
   */
  previewKept?: ReadonlySet<string>;
  /**
   * Set with {@link preview}: the run's records, by key, it found neither in
   * the org nor in its recycle bin, and those the org did not let it read. The
   * removal deletes none of them, and a record out of the user's sight is in
   * the org all the same. Absent when it found and read them all.
   */
  previewUnseen?: ReadonlySet<string>;
  /**
   * Set with {@link preview} when it reads what hangs from the records: the
   * ids of what the target's automation likely made for the run that alone
   * holds the records counted under `heldByAutomation`, which a sweep takes
   * first. Absent when it holds none.
   */
  previewMadeByAutomation?: ReadonlySet<string>;
}

/** What a removal that took none of the run's records hands on: a sweep alone. */
export const NOTHING_REMOVED: RunRemovalOutcome = {
  objects: [],
  cancelled: false,
  gone: [],
  stamps: {},
  left: async function* () {},
};

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** Whether a query was refused for a column its object does not have. */
function isMissingColumn(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return code === 'INVALID_FIELD' || /no such column/i.test(extractErrorMessage(err));
}

/**
 * The first of {@link DEPENDENT_DATE_COLUMNS} after `tried` that does not ask
 * for the column the org said the object lacks: a file's link keeps no
 * `CreatedDate`, and is not asked it twice. The next one when the org named
 * none.
 */
function datesWithout(err: unknown, tried: number): number {
  const missing = /no such column '(\w+)'/i.exec(extractErrorMessage(err))?.[1];
  const next = DEPENDENT_DATE_COLUMNS.findIndex(
    (dates, at) => at > tried && (missing === undefined || !dates.includes(missing)),
  );
  return next === -1 ? DEPENDENT_DATE_COLUMNS.length : next;
}

/** A date the org wrote, in epoch milliseconds; NaN when there is none to read. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** What the org holds of one object's records now, before anything is deleted. */
interface ObjectSnapshot {
  /**
   * When each record was last modified, by its place among the object's
   * records; NaN for one not found, or whose date could not be read.
   */
  modified: PlaceDates;
  /** Keys of the records the read did not find: every other one is still there. */
  missing: Set<string>;
  /**
   * The column those dates were read from: `LastModifiedDate`, which the org
   * keeps with who modified the record, or `SystemModstamp`. Absent when the
   * object could not be read.
   */
  modifiedColumn?: string;
  /** By place too, who created and last modified each; absent unless asked, or for an object that keeps neither. */
  changes?: PlaceChanges;
  /**
   * By place, what someone had changed of those the run wrote to again after,
   * as it found each: `changes` names the run for them since. See `changedBefore`.
   */
  before?: Map<number, readonly ForgeChangeBefore[]>;
  /** Why who last modified them could not be read, when it was asked and one was since its creation. */
  changesUnread?: string;
  /** The earliest `CreatedDate` among them; NaN when none could be read. */
  firstCreated: number;
  /** The latest `CreatedDate` among them; NaN when none could be read. */
  lastCreated: number;
  /** Why the object could not be read, when it could not. */
  error?: string;
  /**
   * Keys of the records the read did not find that the org's recycle bin
   * holds: deleted. One found nowhere is out of the session's sight, or gone
   * for good.
   */
  binned: Set<string>;
  /** Why the recycle bin could not be read, when it could not. */
  binError?: string;
}

/** A snapshot of an object nothing has been read of yet. */
function emptySnapshot(): ObjectSnapshot {
  return {
    modified: new PlaceDates(),
    missing: new Set(),
    firstCreated: Number.NaN,
    lastCreated: Number.NaN,
    binned: new Set(),
  };
}

/** Why the org refused to delete one record. */
interface Refusal {
  /** In the org's words. */
  reason: string;
  /** Refused for records still hanging from it: tried again while a round of tries takes something more. */
  dependency: boolean;
  /**
   * Whether the org answered a delete of it. A record of an object the
   * removal could not read is counted refused unsent, with why: never read,
   * it is never sent, nor taken for gone by a read that no longer finds it.
   */
  sent: boolean;
  /**
   * Refused for a Salesforce limit the target's automation hit: sent on its
   * own already, kept from smaller calls because records of its object sent
   * on their own were refused too, or by the removal's allowance; or for an
   * email nobody can delete. The second try does not send it again, which
   * would be refused the same; the next removal of the run does.
   */
  limit?: true;
}

/** How the line that says what became of the records sent a second time begins. */
const SECOND_TRY_WORDS = 'Refused at first, sent again once the rest had gone';

/**
 * Of what a removal says of an object (`reasons`), what is said where one
 * reason alone is: the first — and the one after it when the first says the
 * org refused records again, as that one holds the org's words. "3 refused
 * again." alone was all a rewind said of three accounts the org had refused
 * for the relations of their contacts, which a person could have removed.
 */
export function leadingReason(reasons: readonly string[]): string | undefined {
  const [first, next] = reasons;
  const again = first?.startsWith(SECOND_TRY_WORDS) === true && first.endsWith('refused again.');
  return again && next !== undefined ? `${first} ${next}` : first;
}

/** Where a removal stands with one object's records. */
class ObjectRemoval {
  readonly result: ForgeUndoObjectResult;
  /** Why the object as a whole could not be read or checked. */
  private readonly notes: string[] = [];
  /** Records the org refused, by id. */
  readonly refused = new Map<string, Refusal>();
  /**
   * The object's records refused unsent because the object could not be read
   * at all, and why: every one of them, counted without their ids.
   */
  unread?: { reason: string; count: number };
  /** Records kept because records that stay depend on them. */
  held: string[] = [];
  /**
   * The records deleted, or found gone, at the object's turn, by their place
   * among its records: a bit each, whatever the object holds.
   */
  readonly goneAt = new PlaceMarks();
  /**
   * Keys of the records deleted, or found gone, once their turn was over —
   * sent again, or taken along by a parent: a few, of those refused or held.
   */
  readonly goneLater = new Set<string>();
  /** Keys of the records among those that this removal deleted. */
  readonly deletedLater = new Set<string>();
  /** Records found neither in the org nor in its recycle bin: never taken for gone, but at someone's word. */
  notVisible = 0;
  /** What is said of the records not visible, once the object's turn is over. */
  notVisibleNote?: string;
  /**
   * The records the org had refused that the second try took up, by id: sent
   * again, or kept for a record that stays.
   */
  readonly secondTry = new Set<string>();
  /**
   * The files attached to the records deleted that the run did not create, by
   * their document's key: each named by its title, or its id.
   */
  readonly filesLeft = new Map<string, string>();
  /**
   * Of the records held, by their key, those held by nothing but records the
   * target's automation likely made for the run, with those records' objects:
   * what a sweep takes first. Read against `held` as the object settles.
   */
  readonly automationHeld = new Map<string, ReadonlySet<string>>();
  /**
   * Of `automationHeld`, by key, those one of whose holders was created after
   * the run's last write: see {@link ForgeUndoObjectResult.heldByAutomationAfterRun}.
   */
  readonly automationHeldAfter = new Set<string>();
  /**
   * Of `automationHeld`, by key, those every holder of which hangs from them
   * through a relationship the org deletes along: see
   * {@link ForgeUndoObjectResult.heldByAutomationAlong}.
   */
  readonly automationHeldAlong = new Set<string>();
  /** Of the records held, by their key, those kept as what hangs from them could not be read. */
  readonly heldUnread = new Set<string>();
  /** Of the records held, by their key, the keys of the run's own records that hold them. */
  readonly heldByRun = new Map<string, ReadonlySet<string>>();
  /**
   * The records not the run's that the org took along with the ones deleted,
   * as the request included what was added or changed since the run: each by
   * its key, with its object. See {@link ForgeUndoObjectResult.tookAlong}.
   */
  readonly tookAlong = new Map<string, string>();
  /**
   * The records the run did not write that came with its records and that
   * the org took along with the ones deleted: each by its key, with its
   * object. See {@link ForgeUndoObjectResult.cameAlong}.
   */
  readonly cameAlong = new Map<string, string>();
  /**
   * The relations of contacts to other accounts the removal deleted for the
   * org to let their own account go (`freeAccounts`), by that account's key.
   */
  readonly relationsDeleted = new Map<string, HoldingRelation[]>();
  /**
   * The records another part of the run wrote that went with the ones
   * deleted, which locked them: each by its key, with its object. See
   * {@link ForgeUndoObjectResult.tookOfOtherParts}.
   */
  readonly tookOfOtherParts = new Map<string, string>();
  /**
   * What is said of the calls a limit of the target's automation refused,
   * once the object's turn is over (`deleteLimitNotes`): placed before the
   * org's refusals.
   */
  limitNotes: string[] = [];
  /**
   * The records the org could not lock, sent again (`DeleteOutcome.lockResends`),
   * by key, with what their last answer was: what the object's result says of
   * them (`lockResendNote`).
   */
  readonly lockResent = new Map<string, DeleteOutcome['kind']>();
  /** Of `held`, by key, the person accounts kept as changed since: see {@link HeldVerdict.contactChanged}. */
  readonly contactChanged = new Set<string>();
  /** How many of those `keptChanged` counts already. */
  private contactChangedCounted = 0;
  /** The records {@link keepChanged} counted, by key. */
  private readonly changedMeanwhile = new Set<string>();

  /**
   * @param copies - Of `planned`, the records the platform copied as the run
   *   wrote ({@link ForgeUndoObjectResult.platformCopies}).
   */
  constructor(objectApiName: string, planned: number, copies = 0) {
    this.result = {
      objectApiName,
      planned,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      ...(copies > 0 ? { platformCopies: copies } : {}),
      unchecked: [],
      reasons: [],
    };
  }

  /** Note why the object as a whole could not be read or checked. */
  note(reason: string): void {
    if (!this.notes.includes(reason)) this.notes.push(reason);
  }

  /** Whether the removal deleted the record `id`, at `place` among the object's records, or found it gone. */
  isGone(id: string, place: number): boolean {
    return this.goneAt.has(place) || this.goneLater.has(recordKey(id));
  }

  /**
   * The records worth another try while a round of tries takes something
   * more: the ones refused for a dependency and the ones held by one. They
   * keep their count until they are settled again, so a removal stopped
   * meanwhile still accounts for them.
   */
  waiting(): string[] {
    return [
      ...[...this.refused].filter(([, refusal]) => refusal.dependency).map(([id]) => id),
      ...this.held,
    ];
  }

  /** The records whose delete the org refused, whatever it refused it with, by id. */
  refusedSent(): string[] {
    return [...this.refused].filter(([, refusal]) => refusal.sent).map(([id]) => id);
  }

  /**
   * Of {@link refusedSent}, those the second try sends once more: all but the
   * ones refused for a limit, which went on their own already or were kept
   * from smaller calls, and would only be refused again.
   */
  refusedToSendAgain(): string[] {
    return [...this.refused]
      .filter(([, refusal]) => refusal.sent && refusal.limit !== true)
      .map(([id]) => id);
  }

  /**
   * What became of the records the second try took up, said once: deleted,
   * already gone, kept for records that stay, or refused again — the org's
   * words for those follow, as for any refusal.
   */
  private secondTryNote(): string[] {
    if (this.secondTry.size === 0) return [];
    let deleted = 0;
    let gone = 0;
    let held = 0;
    let unread = 0;
    let refused = 0;
    let changed = 0;
    for (const id of this.secondTry) {
      const key = recordKey(id);
      if (this.deletedLater.has(key)) deleted++;
      else if (this.changedMeanwhile.has(key)) changed++;
      else if (this.goneLater.has(key)) gone++;
      else if (this.refused.has(id)) refused++;
      else if (this.heldUnread.has(key)) unread++;
      else held++;
    }
    const parts = [
      deleted > 0 ? `${deleted} deleted` : '',
      gone > 0 ? `${gone} already gone` : '',
      held > 0 ? `${held} kept for records that stay` : '',
      unread > 0 ? `${unread} kept, what hangs from them not read` : '',
      changed > 0 ? `${changed} kept, changed by someone since they were first sent` : '',
      refused > 0 ? `${refused} refused again` : '',
    ].filter(Boolean);
    return [`${SECOND_TRY_WORDS}: ${parts.join(', ')}.`];
  }

  /** Each record the org refused, with what it said of it: see {@link RunRemovalOutcome.refusals}. */
  refusals(): Array<{ objectApiName: string; id: string; reason: string }> {
    const { objectApiName } = this.result;
    return [...this.refused].map(([id, { reason }]) => ({
      objectApiName,
      id,
      reason: this.secondTry.has(id) ? `Refused again once the rest had gone. ${reason}` : reason,
    }));
  }

  /** Count `id` kept: someone changed it while its delete waited to go again. */
  keepChanged(id: string): void {
    this.refused.delete(id);
    this.changedMeanwhile.add(recordKey(id));
    this.result.keptChanged++;
  }

  /** Note the relations of contacts deleted for their account to go. */
  deletedRelations(relations: readonly HoldingRelation[]): void {
    for (const relation of relations) {
      const key = recordKey(relation.own);
      this.relationsDeleted.set(key, [...(this.relationsDeleted.get(key) ?? []), relation]);
    }
  }

  /**
   * What is said of the relations deleted for accounts to go: how many, that
   * no one brings them back, and those of accounts that stay all the same,
   * refused for another record or not reached, which a person makes again.
   */
  private relationNotes(): string[] {
    const every = [...this.relationsDeleted.values()].flat().length;
    if (every === 0) return [];
    const staying = [...this.relationsDeleted]
      .filter(([account]) => !this.goneLater.has(account))
      .flatMap(([, relations]) => relations);
    const named = staying
      .slice(0, RELATION_NAME_LIMIT)
      .map(({ contact, account }) => `contact ${contact} to account ${account}`);
    if (staying.length > named.length) named.push(`and ${staying.length - named.length} more`);
    return [
      `${every} relation(s) of its contacts to other accounts were deleted first: Salesforce ` +
        'refuses an account while one is there, and never brings one back from the recycle bin.',
      ...(staying.length > 0
        ? [
            `${staying.length} of them are of accounts that stay. Make them again in the org: ` +
              `${named.join(', ')}.`,
          ]
        : []),
    ];
  }

  /** Count a record found nowhere, the one at `place`: gone when `accepted`, not visible otherwise. */
  foundNowhere(place: number, accepted: boolean): void {
    if (!accepted) {
      this.notVisible++;
      return;
    }
    this.result.acceptedGone = (this.result.acceptedGone ?? 0) + 1;
    this.goneAt.add(place);
  }

  /** Say what is known of the records not visible: `binError`, why the recycle bin could not be read. */
  sayNotVisible(binError: string | undefined): void {
    if (this.notVisible === 0) return;
    this.notVisibleNote = notVisibleNoteOf(this.notVisible, binError);
    if (binError !== undefined) this.result.binUnread = true;
  }

  /** Of the records held that `among` takes, what is said of those the automation alone holds. */
  automationHeldAmong(among: (key: string) => boolean): AutomationHeld {
    const keys = this.held
      .map(recordKey)
      .filter((key) => among(key) && this.automationHeld.has(key));
    if (keys.length === 0) return {};
    const after = keys.filter((key) => this.automationHeldAfter.has(key)).length;
    const along = keys.filter((key) => this.automationHeldAlong.has(key)).length;
    return {
      heldByAutomation: keys.length,
      ...(after > 0 ? { heldByAutomationAfterRun: after } : {}),
      ...(along > 0 ? { heldByAutomationAlong: along } : {}),
      automationHolders: [
        ...new Set(keys.flatMap((key) => [...(this.automationHeld.get(key) ?? [])])),
      ],
    };
  }

  /**
   * The object's result, its counts and reasons as they stand.
   *
   * @param refusals - By the key of each record held for one the org refused,
   *   the objects of those ({@link heldForRefusals}).
   */
  settle(refusals: ReadonlyMap<string, ReadonlySet<string>> = new Map()): ForgeUndoObjectResult {
    const changed = this.held.filter((id) => this.contactChanged.has(recordKey(id))).length;
    this.result.keptDependents = this.held.length - changed;
    this.result.keptChanged += changed - this.contactChangedCounted;
    this.contactChangedCounted = changed;
    const heldUnread = this.held.filter((id) => this.heldUnread.has(recordKey(id))).length;
    if (heldUnread > 0) this.result.heldUnread = heldUnread;
    else delete this.result.heldUnread;
    this.result.refused = this.refused.size + (this.unread?.count ?? 0);
    if (this.notVisible > 0) this.result.notVisible = this.notVisible;
    if (this.result.keptDependents === 0) this.result.heldBy = [];
    delete this.result.heldByRefused;
    delete this.result.refusedHolders;
    const heldKeys = this.held.map(recordKey).filter((key) => !this.contactChanged.has(key));
    Object.assign(this.result, heldByRefusedOf(heldKeys, refusals));
    delete this.result.heldByAutomation;
    delete this.result.heldByAutomationAfterRun;
    delete this.result.heldByAutomationAlong;
    delete this.result.automationHolders;
    Object.assign(
      this.result,
      this.automationHeldAmong(() => true),
    );
    const reasons = [
      ...(this.notVisibleNote ? [this.notVisibleNote] : []),
      ...this.relationNotes(),
      ...this.notes,
      ...this.limitNotes,
      ...lockResendNote(this.lockResent.values()),
      ...this.secondTryNote(),
      ...(this.unread ? [this.unread.reason] : []),
      ...[...this.refused.values()].map((r) => r.reason),
    ];
    this.result.reasons = emailsSaidOnce([...new Set(reasons)]).slice(0, REASON_LIMIT);
    if (this.filesLeft.size > 0) {
      this.result.filesLeft = {
        count: this.filesLeft.size,
        names: [...this.filesLeft.values()].slice(0, FILE_NAME_LIMIT),
      };
    }
    if (this.tookAlong.size > 0) {
      this.result.tookAlong = {
        count: this.tookAlong.size,
        objects: [...new Set(this.tookAlong.values())],
      };
    }
    if (this.cameAlong.size > 0) {
      this.result.cameAlong = {
        count: this.cameAlong.size,
        objects: [...new Set(this.cameAlong.values())],
      };
    }
    if (this.tookOfOtherParts.size > 0) {
      this.result.tookOfOtherParts = {
        count: this.tookOfOtherParts.size,
        objects: [...new Set(this.tookOfOtherParts.values())],
      };
    }
    return this.result;
  }
}

/**
 * Remove from the org the records a Forge run created, each object after the
 * objects of the run whose records point at it, and say what became of each.
 *
 * Nothing is deleted before every object has been read, by the sweep it is
 * handed (`RunRemovalOptions.sweep`) no more than by the removal: deleting a
 * child can stamp its parent as modified (a roll-up recalculated), and a
 * parent read afterwards would look changed since the run. A record no longer
 * in the org is counted as already gone; one modified after the run ended is
 * kept unless `includeChanged` says otherwise. What the removal itself and its
 * sweep stamp — a refused delete, a child deleted under a record — is never
 * read as a change, because that reading is the one taken before the first
 * delete; and what it left on a record it did not delete — a status given
 * back, an amount its deleted children changed — a later removal is told
 * (`RunRemovalOutcome.stamps`), with when it ran (`RunRemovalOutcome.span`),
 * whether it ended, was stopped, or was cancelled.
 *
 * An order past Draft is set to Draft before anything is deleted, and one the
 * removal leaves in the org — kept, refused, or not reached when it was
 * cancelled — gets its status back as it ends. A contract past Draft is
 * deleted as it stands (`DELETED_PAST_DRAFT`).
 *
 * The objects go in the order their records can go, not the reverse of the
 * one they were written in. A clone writes its root first and its optional
 * parents after, so reversed, the root opportunity came last: its account
 * was refused ("some opportunities of this account were closed won"), its
 * price book too ("associated with the following opportunities"), and the
 * removal ended partial with both left behind. Once the rest of the plan has
 * gone, every record the org refused is sent once more, whatever it refused
 * it with, with the records held back for one of them; and what it still
 * refuses for records hanging from it — a cycle no order breaks — is tried
 * again while a round of tries takes something more.
 *
 * A record is also kept while records that stay in the org would be deleted
 * along with it — the org deletes what cascades from a record, and those are
 * not all the run's to take: one that was in the org before the run, one of
 * the run's own records kept here or refused by the org, and one added or
 * changed since the run unless `includeChanged` asks for what changed since
 * the run as well. What was created during the run and never touched since —
 * the contact of a person account, a task a flow opened on insert — came with
 * the run and goes with it.
 *
 * And a record is kept while one that stays would have the org refuse its
 * delete, whoever made that one: a record pointing at it through a lookup the
 * org restricts the delete by — an order's item at the price it uses — a
 * custom price at its product's standard price, an active price at its
 * selling model option, and an order or a contract past Draft that stays at
 * the rows the platform locks under it (`LOCKED_PAST_DRAFT`). Run for real, a
 * removal kept two activated orders for the files the org had attached to
 * them, sent the deletes of their items and actions all the same, then of the
 * prices and options behind those: each refused, and the org's refusals were
 * all it said of why the removal ended partial.
 *
 * The rest are deleted {@link RECORDS_PER_CALL} at a time. A call the target's
 * automation refuses for a Salesforce limit — the 116 records of a custom
 * object refused whole by a trigger that ran a query per record, "Too many
 * SOQL queries: 101" — goes again over REST, a record on its own first, then
 * in calls half as large, down to one record; the size the limit called for
 * holds for the object's next calls, within the smaller calls the removal
 * allows itself (`RunRemovalOptions.splitting`). A record the org
 * refuses is counted with its reason, and the rest go on; so does the next
 * object when one cannot be read at all. The files attached to a record
 * deleted, which the run did not create, stay in the org once their record is
 * gone: each object's result names them, and the removal leaves them there.
 *
 * Handed a page at a time (`RunRecords`), the records are read from where
 * they are kept each time the removal goes through them — the snapshot, the
 * records changed since, each object's turn, what it leaves — and it holds a
 * page of ids at a time, a date and a mark for each record by its place, and
 * the records it could not take.
 *
 * @param org - The run's target org.
 * @param plan - The run's records, children before their parents as far as
 *   the run knows — the reverse of the order it wrote them: in memory, or
 *   read a page at a time.
 * @param asked - The run's time span, what earlier removals of it wrote,
 *   whether changed records go, the stop signal.
 */
export async function removeRunRecords(
  org: RemovalOrg,
  plan: readonly ForgeRunObjectRecords[] | RunRecords,
  asked: RunRemovalOptions,
): Promise<RunRemovalOutcome> {
  // Someone's change as a call of the removal waited to go again bears a date
  // and, as often as not, a user of the removal's: kept with when it ran.
  const theirs = new ChangedAsItWrote();
  const outcome = await listenedTo(() => recordsRemoved(org, plan, asked), theirs.tell);
  if (outcome.span) Object.assign(outcome.span, theirs.kept);
  return outcome;
}

/** What {@link removeRunRecords} does. */
async function recordsRemoved(
  org: RemovalOrg,
  plan: readonly ForgeRunObjectRecords[] | RunRecords,
  asked: RunRemovalOptions,
): Promise<RunRemovalOutcome> {
  const options = await withGivenBackSpans(org, asked);
  // Before anything is sent: what is found gone now is no doing of this removal.
  if (options.previewOnly !== true) await org.earlierDone?.();
  /** The parts of the run it takes, the plan's first: one, but for a run cut and taken up. */
  const taken: PartRead[] = [
    { plan, span: options, laterParts: options.laterParts, ofPart: options.ofPart },
    ...(options.withParts ?? []),
  ].map((part) => ({
    records: isRunRecords(part.plan) ? part.plan : runRecordsOf(part.plan),
    span: part.span,
    ...(part.laterParts ? { laterParts: part.laterParts } : {}),
    ...(part.ofPart ? { ofPart: part.ofPart } : {}),
    snapshots: new Map<string, ObjectSnapshot>(),
  }));
  /** The run's records as they were handed over: what is said gone, or left. */
  const handed = recordsOfParts(taken.map((part) => part.records));
  /** What someone had changed of what the run wrote, before it wrote to it again: see `changedBefore`. */
  const foundBefore = changesBefore(taken.flatMap(changesFoundBy));
  org.dates?.taking(handed);
  /**
   * The records the removal takes: those handed over, and the platform's
   * copies of them once they are read ({@link withCopies}).
   */
  let records = handed;
  let total = records.objects.reduce((sum, object) => sum + object.count, 0);
  /** How many of each object's records are the platform's copies. */
  const copiesCount = new Map<string, number>();
  const copiesOf = (objectApiName: string): number => copiesCount.get(objectApiName) ?? 0;
  const stopped = (): boolean => options.signal?.aborted === true;
  /** When it began to read the records, on this machine's clock. */
  const readFrom = Date.now();
  // The sizes the deletes go at and the smaller calls a limit may cost,
  // shared by every object's pages, the second try and the sweep: a size a
  // limit taught one call holds for the rest.
  const splitting = options.splitting ?? limitSplitting();
  /** Every record handed over, left where it is: a removal stopped before it wrote. */
  const untouched = (): RunRemovalOutcome => ({
    objects: withNotReached([], records.objects, copiesOf),
    cancelled: true,
    gone: [],
    stamps: {},
    left: () => everyRecordOf(handed),
  });

  const snapshots = new Map<string, ObjectSnapshot>();
  /** The object of each key prefix of the records handed over, from the first id of each. */
  const objectOfPrefix = new Map<string, string>();
  for (const { objectApiName } of records.objects) {
    const read: Array<{ snapshot: ObjectSnapshot; count: number }> = [];
    for (const part of taken) {
      if (!objectsIn(part.records).includes(objectApiName)) continue;
      const snapshot = emptySnapshot();
      part.snapshots.set(objectApiName, snapshot);
      const before = changesBefore(changesFoundBy(part)).get(objectApiName);
      let at = 0;
      for await (const page of part.records.pages(objectApiName)) {
        if (stopped()) return untouched();
        const first = page[0];
        if (first !== undefined && !objectOfPrefix.has(first.slice(0, 3))) {
          objectOfPrefix.set(first.slice(0, 3), objectApiName);
        }
        const place = at;
        at += page.length;
        if (snapshot.error !== undefined) continue;
        const missing = await readSnapshotPage(
          org,
          objectApiName,
          page,
          place,
          snapshot,
          options.readWhoChanged,
        );
        page.forEach((id, n) => {
          const found = snapshot.changes && before?.get(recordKey(id));
          if (found) (snapshot.before ??= new Map()).set(place + n, found);
        });
        if (snapshot.error !== undefined || missing.length === 0) continue;
        if (stopped()) return untouched();
        const bin = await recycleBinOf(org, objectApiName, missing);
        if ('error' in bin) snapshot.binError = bin.error;
        else for (const key of bin.deleted) snapshot.binned.add(key);
      }
      read.push({ snapshot, count: at });
    }
    snapshots.set(objectApiName, snapshotOfParts(read));
  }

  // Each object described once: the order and the dependents check read it.
  const describes = new Map<string, Promise<unknown>>();
  /** Whether the removal has asked the org to write: until then it stamped nothing. */
  let wrote = false;
  /** When it first did, on this machine's clock. */
  let wroteFrom: number | undefined;
  const writes = (from = Date.now()): void => {
    wrote = true;
    wroteFrom ??= from;
  };
  /** The user it runs as, asked once. */
  let runsAs: Promise<string> | undefined;
  const bulkDestroy = org.bulkDestroy?.bind(org);
  const counted: RemovalOrg = {
    query: (...asked) => org.query(...asked),
    destroy: (objectApiName, ids) => {
      writes();
      const destroy = () => org.destroy(objectApiName, ids);
      return options.includeChanged ? takingChanged(destroy) : destroy();
    },
    ...(bulkDestroy
      ? {
          // The removal's stop aborts a job the org does not have yet.
          bulkDestroy: (objectApiName: string, ids: readonly string[]) => {
            writes();
            return bulkDestroy(objectApiName, ids, options.signal);
          },
        }
      : {}),
    update: (objectApiName, records, condition) => {
      writes();
      return org.update(objectApiName, records, condition);
    },
    serverTime: () => org.serverTime(),
    userId: () => {
      runsAs ??= org.userId().catch((err: unknown) => {
        runsAs = undefined;
        throw err;
      });
      return runsAs;
    },
    queryDeleted: (soql) => org.queryDeleted(soql),
    describeGlobal: () => org.describeGlobal(),
    describe: (objectApiName) => {
      let described = describes.get(objectApiName);
      if (!described) {
        described = org.describe(objectApiName);
        describes.set(objectApiName, described);
      }
      return described;
    },
  };
  // A Knowledge article's version is deleted by deleting its article, which
  // its describe and its own delete both refuse: see `articleRemoval`.
  const articles = withArticleRemoval(counted, { includeChanged: options.includeChanged });
  const orgClock = new OrgClock(articles);
  /** The date each record it is about to send had as it was read, by its key, and who changed it then. */
  const readAs = new Map<string, { modified: number; change?: LastChange }>();
  /** The objects whose turn came, the one being deleted last. */
  const removals: ObjectRemoval[] = [];
  const ahead = options.ahead ?? options.automationMade?.ahead;
  // Read once before the first delete, the dates told nothing of what someone
  // changed while the rest went: each delete reads those of its records again.
  const session: RemovalOrg & Partial<Looked> = options.includeChanged
    ? articles
    : unlessChanged(articles, {
        from: readFrom,
        clock: orgClock,
        // The objects done keep in the org what they left for a second try.
        // The run's other parts, none of whose records goes, are said which it dated anew.
        toGo: () => {
          const toGo = new Map(
            [...(otherPartObjects ?? [])].map((name): [string, number] => [name, Infinity]),
          );
          for (const { objectApiName, count } of order) {
            const done = removals
              .slice(0, -1)
              .find((r) => r.result.objectApiName === objectApiName);
            const left = done ? done.refused.size + done.held.length : count;
            toGo.set(objectApiName, (toGo.get(objectApiName) ?? 0) + left);
          }
          return toGo;
        },
        ...(ahead ? { ahead } : {}),
        dated: (key) => readAs.get(key)?.modified,
        datedBy: (objectApiName) => snapshots.get(objectApiName)?.modifiedColumn,
        wroteFrom: () => wroteFrom,
        itsOwn: (objectApiName, key, { at, by }): boolean => {
          // The platform unpairs its copies of a quote's lines as the run's
          // own go, and dates them so: nothing tells that from a change.
          if (partOfCopy.has(key)) return wroteFrom !== undefined;
          const change = readAs.get(key)?.change;
          return (
            by !== undefined &&
            change !== undefined &&
            changes?.reactedSoon({ ...change, modifier: by, modified: at }, objectApiName) === true
          );
        },
        ...(org.dates?.readsOfDelete ? { alongside: org.dates.readsOfDelete } : {}),
      });
  let order = await removalOrder(session, records.objects);
  // Whether the user may delete each object's records, from the describes the
  // order read, before anything is written: a profile without Delete on
  // Account had the run's contacts deleted, then every account refused.
  const inOrg = (objectApiName: string, count: number): number =>
    count - (snapshots.get(objectApiName)?.missing.size ?? 0);
  const undeletable = await undeletableOf(session, order, inOrg);
  const undeletableNames = new Set(undeletable.map((object) => object.objectApiName));
  // A preview asks nothing: it says which objects stay.
  if (undeletable.length > 0 && options.onUndeletable && options.previewOnly !== true) {
    if (stopped()) return untouched();
    // The versions of a file go with it: counted beside it, twice.
    const rest = order
      .filter(
        ({ objectApiName }) =>
          !undeletableNames.has(objectApiName) && objectApiName !== FILE_VERSION,
      )
      .map(({ objectApiName, count }) => ({ objectApiName, records: inOrg(objectApiName, count) }))
      .filter(({ records }) => records > 0);
    if (!(await options.onUndeletable(undeletable, rest))) {
      return { ...untouched(), objects: [], undeletable, stoppedForUndeletable: true };
    }
  }
  // Read before the removal's first write: what the org creates from then on,
  // as the user the removal runs as, is the removal's doing, dated by the same
  // clock as the run. A preview writes nothing, and needs the clock alone.
  const [clock, removalUser] = await Promise.all([
    removalClockOf(orgClock),
    options.previewOnly === true ? undefined : removalUserOf(session),
  ]);

  // A record in the org is changed when it was modified after the run ended,
  // both by the org's clock — or after what an earlier removal of the run
  // wrote to it, which was that removal's doing. Of a run cut and taken up,
  // after its own part ended: what someone changed between two parts is no
  // more the run's than what they changed after the last.
  const spans: PartSpan[] = [];
  for (const part of taken) {
    const linkedLater = linkedLaterOf(part.laterParts, clock.aheadMs);
    const span = runSpan(part.span, part.snapshots.values(), clock.aheadMs);
    const landed = await landingAfter(session, part.span.foundSince, span.end);
    spans.push({
      ...span,
      ...(linkedLater.size > 0 ? { linkedLater } : {}),
      ...(landed ? { landed } : {}),
    });
  }
  /** By key, the part each of the platform's copies was made with. */
  const partOfCopy = new Map<string, number>();
  /** The part that wrote a record, by its key: the plan's for one of none. */
  const partOf = (key: string): number =>
    taken.length === 1
      ? 0
      : (partOfCopy.get(key) ??
        Math.max(
          0,
          taken.findIndex((part) => part.records.has(key)),
        ));
  // The lines the platform copied as the run wrote under a quote it synced,
  // read before the first write — once the run's quote lines go, the platform
  // deletes the line items they are paired with, and its copies lose what
  // tells them — and taken with the run's own, at their object's turn: left,
  // they held the quote, its opportunity, account, products and price book,
  // and deleted by hand they had the quote's totals recalculated, read by the
  // next removal as a change since the run. Read with the rest, before the
  // first write, the quote they restamp is no change. A preview names them.
  // Of a run cut and taken up, the opportunity may be another part's.
  if (stopped()) return untouched();
  const otherPartRecords = otherPartRecordsOf(options.otherParts);
  const otherPartObjects = otherPartObjectsOf(options.otherParts);
  const otherPartSpans = options.otherParts?.map(({ plan: of, span }) => ({
    records: isRunRecords(of) ? of : runRecordsOf(of),
    span: runSpan(span, [], clock.aheadMs),
  }));
  const copies: PlatformCopies = [];
  for (const { part, start, end, created } of writtenIn(spans)) {
    const made = await platformCopiesOf(session, records, {
      start,
      end,
      ...(options.runUserId ? { user: recordKey(options.runUserId) } : {}),
      ...(otherPartRecords
        ? {
            otherParts: {
              has: (key: string) => otherPartRecords.has(key),
              objects: otherPartObjects,
            },
          }
        : {}),
      undeletable: undeletableNames,
      snapshots,
    });
    for (const { objectApiName, copies: of } of made) {
      const fresh = of.filter((copy) => !partOfCopy.has(recordKey(copy.id)));
      for (const copy of fresh) {
        const key = recordKey(copy.id);
        partOfCopy.set(key, part);
        created?.set(key, end);
      }
      const known = copies.find((object) => object.objectApiName === objectApiName);
      if (known) known.copies.push(...fresh);
      else if (fresh.length > 0) copies.push({ objectApiName, copies: fresh });
    }
  }
  // The sets the target's duplicate rules made of the run's records, read
  // with the copies and taken as they are: left, they stayed empty. Read only
  // when the run's user is known, the last modifier of the sets its records
  // went in, and never by a rewind, whose plan reads what it deletes.
  /** The ids of the sets it reads so, said with its outcome. */
  const duplicateSets: string[] = [];
  let sets: SetOfThePart[] = [];
  if (options.runUserId && options.alongAccepted !== true) {
    sets = await setsOfParts(session, records, spans, options.runUserId);
    if (
      sets.length > 0 &&
      !records.objects.some((object) => object.objectApiName === DUPLICATE_SET_OBJECT) &&
      (await deletable(session, DUPLICATE_SET_OBJECT, stopUnlessSetsRead))
    ) {
      copies.push({ objectApiName: DUPLICATE_SET_OBJECT, copies: sets });
      for (const set of sets) {
        duplicateSets.push(set.id);
        partOfCopy.set(recordKey(set.id), set.part);
      }
    }
  }
  if (copies.length > 0) {
    records = await withCopies(records, copies, { snapshots, objectOfPrefix, foundBefore });
    for (const { objectApiName, copies: of } of copies) copiesCount.set(objectApiName, of.length);
    total = records.objects.reduce((sum, object) => sum + object.count, 0);
    // Described once already, but for an object only its copies bring: the
    // copies go before the prices and products they point at.
    order = await removalOrder(session, records.objects);
  }
  const stampedBefore = new Map(
    [options.removalStamps ?? {}, options.lateStamps ?? {}]
      .flatMap((stamps) => Object.entries(stamps))
      .map(([id, date]) => [recordKey(id), epochOf(date)]),
  );
  // What a later part of the run wrote to a record of an earlier one is the run's doing.
  const later = taken.map((part) => laterPartsRead(part.laterParts, clock.aheadMs));
  const statusesSent = taken.map((part) => statusesUnanswered(part, clock.aheadMs));
  // The user of a run that kept none: its parents' records tell it, the last
  // to go. Its duplicate sets are not taken for it.
  let userRead: Promise<string | undefined> | undefined;
  const runUserRead = (): Promise<string | undefined> =>
    (userRead ??= creatorOfRecords(
      session,
      handed,
      order.map((object) => object.objectApiName).reverse(),
      (key) => spans[partOf(key)],
    ));
  const runUser = options.runUserId ? recordKey(options.runUserId) : undefined;
  const whoWrote =
    runUser !== undefined ? { runUser } : options.alongAccepted === true ? {} : { runUserRead };
  const writtenAs = async (): Promise<string | undefined> => runUser ?? (await runUserRead());
  /** Of each part, what the updates it had no answer of left on its records. */
  const updated: Array<Awaited<ReturnType<typeof updatesLanded>>> = [];
  for (const part of taken) {
    const sent = updatesUnanswered(part, clock.aheadMs);
    updated.push(
      await updatesLanded(session, org.ingestJobs, sent, writtenAs, options.previewOnly),
    );
  }
  // Whose the last change of each record was as the run wrote, the counts of
  // it read before the first: see `changedWhileWriting`.
  const { changes, counted: countedNow } = options.readWhoChanged
    ? await changesWhileWriting(session, taken, spans, copies, {
        runUser: runUser ?? options.wroteAs?.map(recordKey)[0],
        ...(options.wroteAs ? { runUsers: new Set(options.wroteAs.map(recordKey)) } : {}),
        read: writtenAs,
        removals: options.removalSpans ?? [],
        untouched:
          Object.keys(options.removalStamps ?? {}).length + (options.removalSpans ?? []).length ===
          0,
        byParts: options.countedByParts,
        alongside: options.otherParts ?? [],
        takesChanged: options.includeChanged,
        foundBefore,
      })
    : {};
  const changed = new Set<string>();
  /** Of those, the ones the org may alone have dated anew: see `LaterWrites.redated`. */
  const redated = new Set<string>();
  /** Of those, the ones someone else changed while the run was still writing. */
  const during = new Set<string>();
  /** Of those, the change the run wrote over since: the org names the run's for the last. */
  const writtenOver = new Map<string, LastChange>();
  /** By object, those taken for what the target's automation dated anew: see `ForgeUndoObjectResult.redatedByAutomation`. */
  const byAutomation = new Map<string, ForgeRedatedByAutomation>();
  const automations = (
    objectApiName: string,
    { modifier = '' }: LastChange,
    ended: boolean,
  ): void => {
    if (options.includeChanged) return;
    byAutomation.set(objectApiName, redatedAlso(byAutomation.get(objectApiName), modifier, ended));
  };
  /** By object, how many were taken for what an update of the run left without an answer wrote. */
  const byUpdates = new Map<string, number>();
  /** Of them all, those the run was told of as it wrote. */
  const toldChanged = changedAsTheyWrote(options);
  /** By object, those it may keep: see {@link RunRemovalOptions.sayTakenUnderKept}. */
  const mayBeKept = new Map<string, string[]>();
  for (const { objectApiName } of records.objects) {
    const snapshot = snapshots.get(objectApiName);
    if (!snapshot || snapshot.error !== undefined) continue;
    const modifiedSince: string[] | undefined = options.sayTakenUnderKept ? [] : undefined;
    if (modifiedSince) mayBeKept.set(objectApiName, modifiedSince);
    /** Those a later part of the run may have written to last. */
    const modifiedLater: ModifiedLater[] = [];
    /** Those modified as its last call was landing. */
    const onceStopped: Array<{ id: string; part: number }> = [];
    let place = 0;
    for await (const page of records.pages(objectApiName)) {
      for (const id of page) {
        const modified = snapshot.modified.at(place++);
        const key = recordKey(id);
        if (snapshot.missing.has(key)) continue;
        const part = partOf(key);
        const { end: ownEnd, stoppedAt, landed, pauses } = spans[part];
        const change = snapshot.changes?.at(place - 1, modified);
        const wroteAs = wroteUntil(spans[part], ownEnd);
        /** What someone else had changed of it before the run wrote to it again. */
        const before = (snapshot.before?.get(place - 1) ?? []).map((found) => {
          const was = asItWas(change, found);
          return { was, whose: changes?.whose(was, objectApiName, wroteAs) };
        });
        const theirs = before.find(({ whose }) => whose === 'someone')?.was;
        if (theirs) {
          changed.add(key);
          during.add(key);
          writtenOver.set(key, theirs);
          modifiedSince?.push(id);
          continue;
        }
        if (toldChanged.has(key)) {
          changed.add(key);
          modifiedSince?.push(id);
          const byAnother = change && changes?.whose(change, objectApiName, wroteAs) === 'someone';
          if (byAnother && modified <= ownEnd) during.add(key);
          continue;
        }
        if (modified <= (stampedBefore.get(key) ?? Number.NaN)) continue;
        const stoppedBefore =
          stoppedAt !== undefined && modified > stoppedAt && !partOfCopy.has(key);
        // What an automation of the target dates anew right after the run
        // created it is no change since the run, the last records it wrote
        // included, which it dates once the run has ended.
        if (
          change &&
          (stoppedBefore || !(modified <= ownEnd)) &&
          changes?.reactedSoon(change, objectApiName)
        ) {
          automations(objectApiName, change, !(modified <= ownEnd));
          continue;
        }
        // A date that cannot be read cannot show the record was left alone.
        if (modified <= ownEnd) {
          if (stoppedBefore) {
            onceStopped.push({ id, part });
            modifiedSince?.push(id);
            continue;
          }
          const paused = withinAPause(pauses, modified) ? 'paused' : 'run';
          const whose = change ? changes?.whose(change, objectApiName, wroteAs) : paused;
          const [first] = before.filter((found) => found.whose === 'automation');
          if (change && whose === 'automation') automations(objectApiName, change, false);
          else if (first && whose === 'run') automations(objectApiName, first.was, false);
          if (whose !== 'someone' && whose !== 'paused') continue;
          changed.add(key);
          if (whose === 'someone') during.add(key);
          modifiedSince?.push(id);
          continue;
        }
        changed.add(key);
        modifiedSince?.push(id);
        const statusSent = statusesSent[part].get(key);
        const byUpdate = updated[part]?.left(key, modified) === true;
        if (later[part].length > 0 || landed || statusSent || byUpdate) {
          modifiedLater.push({
            id,
            modified,
            ownEnd,
            landed: landed?.created.get(key),
            later: later[part],
            byUpdate,
            ...(statusSent ? { statusSent } : {}),
            ...(change && changes
              ? {
                  theirs: (at: number, modifier: string) =>
                    changes.whose({ ...change, modifier, modified: at }, objectApiName, wroteAs) ===
                    'someone',
                }
              : {}),
          });
        }
      }
    }
    for (const [part, { late }] of snapshot.modifiedColumn === 'LastModifiedDate'
      ? spans.entries()
      : []) {
      const ids = onceStopped.flatMap((record) => (record.part === part ? [record.id] : []));
      if (ids.length === 0) continue;
      const user = await writtenAs();
      const once = await changedOnceStopped(session, objectApiName, ids, user, late);
      for (const key of [...once.theirs, ...once.redated]) changed.add(key);
      for (const key of once.redated) redated.add(key);
    }
    if (modifiedLater.length === 0) continue;
    const writes = await ownLaterWrites(session, objectApiName, modifiedLater, await writtenAs());
    for (const key of writes.own) changed.delete(key);
    for (const key of writes.redated) redated.add(key);
    for (const key of writes.changedBefore) during.add(key);
    const wroteThem = modifiedLater.filter(
      ({ id, byUpdate }) => byUpdate && writes.own.has(recordKey(id)),
    ).length;
    if (wroteThem > 0 && !options.includeChanged) byUpdates.set(objectApiName, wroteThem);
  }
  /** Whether the removal keeps the record as changed since the run. */
  const keptAsChanged = (key: string): boolean => changed.has(key) && !options.includeChanged;
  /** Whether the removal sets out to take the record, whatever hangs from it. */
  const setOutToTake = (objectApiName: string, id: string): boolean => {
    const key = recordKey(id);
    const snapshot = snapshots.get(objectApiName);
    return (
      snapshot !== undefined &&
      snapshot.error === undefined &&
      !undeletableNames.has(objectApiName) &&
      !snapshot.missing.has(key) &&
      !keptAsChanged(key)
    );
  };
  // A set that reports two records or more that stay is no longer the run's:
  // it stays, no part of what the removal takes or leaves. Read as the run's,
  // the one that reported the contact a Frozen reload had deactivated with the
  // one it wrote again was held, and refused every reload after it.
  const inPlace = new Set([...(options.keptInPlace ?? [])].map(recordKey));
  const remains = (key: string): boolean =>
    inPlace.has(key) ||
    keptAsChanged(key) ||
    undeletableNames.has(objectOfPrefix.get(key.slice(0, 3)) ?? '');
  const setsLeft = new Set(
    sets.flatMap(({ id, names, others }) =>
      duplicateSets.includes(id) && others + names.filter(remains).length > 1
        ? [recordKey(id)]
        : [],
    ),
  );
  /** Where each set stands in what was read of them, by key, once some are left out of the records. */
  const readAt = new Map<string, number>();
  if (setsLeft.size > 0) {
    for await (const page of records.pages(DUPLICATE_SET_OBJECT)) {
      for (const id of page) readAt.set(recordKey(id), readAt.size);
    }
    records = withoutSets(records, setsLeft);
    copiesCount.set(DUPLICATE_SET_OBJECT, sets.length - setsLeft.size);
    total = records.objects.reduce((sum, object) => sum + object.count, 0);
    order = order.flatMap((object) =>
      object.objectApiName === DUPLICATE_SET_OBJECT
        ? records.objects.filter(({ objectApiName }) => objectApiName === DUPLICATE_SET_OBJECT)
        : [object],
    );
  }
  /** The run's own records under those it keeps, read before anything goes. */
  const underKept: UnderKept = options.sayTakenUnderKept
    ? await underKeptRead(
        session,
        new Map(
          [...mayBeKept].map(([objectApiName, ids]) => [
            objectApiName,
            ids.filter((id) => keptAsChanged(recordKey(id))),
          ]),
        ),
        records,
        stopped,
      )
    : new Map();
  /** The records of the run's other parts those of this one may go from under. */
  const parents: OtherPartsParents | undefined =
    options.sayTakenUnderKept && otherPartObjects.size > 0
      ? await parentsAmong(
          session,
          otherPartObjects,
          new Set(order.map(({ objectApiName }) => objectApiName)),
        )
      : undefined;
  const earlierRemovals = (options.removalSpans ?? []).map((span) => ({
    start: epochOf(span.first),
    end: epochOf(span.last),
    user: recordKey(span.userId),
  }));
  // Read before the first write, as the records are.
  const relations = options.relationsFilled
    ? await relationsToGiveBack(
        session,
        relationsFilledRead(options, spans[0].end, clock.aheadMs),
        {
          ...(options.runUserId ? { user: recordKey(options.runUserId) } : {}),
          includeChanged: options.includeChanged,
          changedAsItWrote: toldChanged,
          ...(options.acceptNotVisible ? { acceptNotVisible: true } : {}),
          removals: earlierRemovals,
          ...(removalUser === undefined ? {} : { now: { start: clock.start, user: removalUser } }),
        },
        stopped,
        orgClock,
      )
    : undefined;
  // What hangs from a record of a part is read against when the part wrote: a
  // call under way when it was killed, landed after its end, included, save by save.
  const writingSpans = [...spans, ...spans.flatMap(({ landed }) => landed?.saves ?? [])];
  // The preview ends here, every record read and nothing written: what the
  // removal goes on to read — the run's other parts, what hangs from each
  // record — is read for its writes.
  if (options.previewOnly === true) {
    if (stopped()) return untouched();
    let underOthers: UnderKept = new Map();
    if (parents) {
      const read = await unchangedOfOtherParts(
        session,
        options.otherParts ?? [],
        clock.aheadMs,
        writtenAs,
        stopped,
        changes,
        org.ingestJobs,
        { parents, alone: true },
      );
      if (!read) return untouched();
      underOthers = await underOtherPartsRead(session, parents, records, stopped);
    }
    /** The run's records the preview would not send: they stay, and hold their parents. */
    const notSent = new Set<string>();
    const kept = new Set<string>();
    const unseen = new Set<string>();
    const ofOtherParts = new Set<string>();
    let held: PreviewReading['held'];
    if (options.previewHeld === true) {
      const previewed: PreviewedRemoval = {
        unlocking: new Set(),
        withLocking: new Set(),
        along: new Set(),
      };
      // As the removal's own check, but that nothing has gone yet: a record of
      // the run stays when the preview would not send it.
      const check = new DependentsCheck(session, {
        runRecords: records,
        reached: { has: () => false },
        stays: (key) => notSent.has(key) || keptAsChanged(key),
        spans: writingSpans,
        partOf,
        removalStart: clock.start,
        removalUser: undefined,
        earlierRemovals,
        includeChanged: options.includeChanged,
        preview: previewed,
        stopped,
        inPlace,
        stampedBefore,
        ...(options.givenBackFirst ? { givenBackFirst: options.givenBackFirst } : {}),
        ...(options.goesWithParent ? { goesWithParent: options.goesWithParent } : {}),
        ...(options.goesWithParentReadBelow ? { goesWithParentReadBelow: true } : {}),
        ...(options.alongAccepted ? { alongAccepted: options.alongAccepted } : {}),
        ...whoWrote,
        ...(changes ? { changes } : {}),
        ...sweptKeys(options.automationMade),
        ...(otherPartRecords ? { otherPartRecords, otherPartObjects, otherPartSpans } : {}),
      });
      const unlocked = await unlockedByTheRemoval(check, records, order, setOutToTake, {
        stopped,
        ...(otherPartObjects ? { otherPartObjects } : {}),
      });
      for (const key of unlocked.keys) previewed.unlocking.add(key);
      for (const key of unlocked.withThem) previewed.withLocking.add(key);
      if (stopped()) return untouched();
      held = { check, notSent, inPlace, along: previewed.along, madeByAutomation: new Set() };
    }
    const preview = await previewOf(session, records, order, {
      snapshots,
      changed,
      redated,
      during,
      byAutomation,
      byUpdates,
      undeletable: undeletableNames,
      includeChanged: options.includeChanged,
      stopped,
      copiesOf,
      kept,
      unseen,
      ofOtherParts,
      underKept,
      underOthers,
      ...(parents ? { parents } : {}),
      ...(held ? { held } : {}),
    });
    if (!preview) return untouched();
    return {
      ...(undeletable.length > 0 ? { undeletable } : {}),
      objects: [],
      cancelled: false,
      gone: [],
      stamps: {},
      left: () => everyRecordOf(handed),
      preview,
      ...(relations ? { relations: relations.said() } : {}),
      ...(duplicateSets.length > 0 ? { duplicateSets } : {}),
      ...(kept.size > 0 ? { previewKept: kept } : {}),
      ...(unseen.size > 0 ? { previewUnseen: unseen } : {}),
      ...(held && held.madeByAutomation.size > 0
        ? { previewMadeByAutomation: held.madeByAutomation }
        : {}),
      ...(ofOtherParts.size > 0
        ? {
            otherPartsTook: (otherPartSpans ?? []).map(({ records: theirs }) =>
              [...ofOtherParts].filter((key) => theirs.has(key)),
            ),
          }
        : {}),
    };
  }
  // The run's other parts are read before the first write too, as their own
  // removals would read them: what this one stamps of their records is said
  // back only of those that had not changed since their part.
  const otherParts = await unchangedOfOtherParts(
    session,
    options.otherParts ?? [],
    clock.aheadMs,
    writtenAs,
    stopped,
    changes,
    org.ingestJobs,
    parents && { parents, alone: false },
  );
  if (!otherParts) return untouched();
  const underOthers = parents
    ? await underOtherPartsRead(session, parents, records, stopped)
    : new Map<string, Map<string, string>>();

  /** The objects the removal has been through, or is going through. */
  const reachedObjects = new Set<string>();
  /** Records of the run whose object the removal has been through. */
  const reached: RecordKeys = {
    has: (key) => records.has(key) && reachedObjects.has(objectOfPrefix.get(key.slice(0, 3)) ?? ''),
  };
  const dependents = new DependentsCheck(session, {
    runRecords: records,
    reached,
    stays: keptAsChanged,
    spans: writingSpans,
    partOf,
    removalStart: clock.start,
    removalUser,
    earlierRemovals,
    includeChanged: options.includeChanged,
    stopped,
    stampedBefore,
    ...(options.goesWithParent ? { goesWithParent: options.goesWithParent } : {}),
    ...(options.goesWithParentReadBelow ? { goesWithParentReadBelow: true } : {}),
    ...(options.alongAccepted ? { alongAccepted: options.alongAccepted } : {}),
    ...(options.alongToDraft ? { alongToDraft: options.alongToDraft } : {}),
    ...whoWrote,
    ...(changes ? { changes } : {}),
    ...sweptKeys(options.automationMade),
    ...(otherPartRecords ? { otherPartRecords, otherPartObjects, otherPartSpans } : {}),
  });

  if (stopped()) return untouched();
  await options.beforeFirstWrite?.();
  await relations?.give(options.signal);
  // The sweep, once what changed since the run has been read: a roll-up its
  // deletes recalculate stamps a record of the run as modified, which that
  // reading, taken before, never takes for a change. Swept first, on a
  // Developer Edition whose accounts count their opportunities, the sweep
  // took the opportunity created under a cloned account during the run, and
  // the removal kept the account as changed since the run.
  const sweptFrom = Date.now();
  if (options.sweep && (await options.sweep(splitting))) writes(sweptFrom);

  const removalOf = (objectApiName: string): ObjectRemoval | undefined =>
    removals.find((removal) => removal.result.objectApiName === objectApiName);
  /**
   * Of the records of `objects` in `source`, a page at a time, those `keep`
   * keeps, told each record with whether the removal took it — deleted it, or
   * found it gone. The platform's copies come after the records handed over,
   * in each object's pages: a record has the same place in both.
   */
  async function* recordsWhere(
    source: RunRecords,
    objects: ReadonlyArray<{ objectApiName: string }>,
    keep: (objectApiName: string, id: string, gone: boolean) => boolean,
  ): AsyncGenerator<ForgeRunObjectRecords> {
    for (const { objectApiName } of objects) {
      const removal = removalOf(objectApiName);
      let place = 0;
      for await (const page of source.pages(objectApiName)) {
        const ids = page.filter((id) =>
          keep(objectApiName, id, removal?.isGone(id, place++) === true),
        );
        if (ids.length > 0) yield { objectApiName, ids };
      }
    }
  }
  /**
   * The run's records the removal may have left in the org, per object: the
   * ones there and unchanged since the run when it began, read by their
   * `LastModifiedDate`, that it has not deleted or found gone since.
   */
  const leftUnchanged = (): AsyncIterable<ForgeRunObjectRecords> =>
    recordsWhere(records, order, (objectApiName, id, gone) => {
      const snapshot = snapshots.get(objectApiName);
      const key = recordKey(id);
      return (
        snapshot?.modifiedColumn === 'LastModifiedDate' &&
        !snapshot.missing.has(key) &&
        !changed.has(key) &&
        !gone
      );
    });
  /** The records set to Draft for their delete, with the status each had. */
  let drafted: Drafted[] = [];
  /** Whether what a sweep deletes once the run's records are gone was, or there is none. */
  let lastSwept = options.afterRemoval === undefined;
  // Every way out once a status may have been changed: what the removal leaves
  // in the org gets its status back first; then, once it has written, what it
  // left on the run's records is read, and when it ran is said, for the next
  // removal.
  const outcome = async (
    stoppedShort: boolean,
    amongDeletes = false,
  ): Promise<RunRemovalOutcome> => {
    await putBackStatuses(
      session,
      drafted,
      {
        note: (objectApiName, reason, failed) => {
          let removal = removalOf(objectApiName);
          // An object not reached is named only for a record left in Draft:
          // otherwise it is as the removal found it.
          if (!removal) {
            if (!failed) return;
            const planned = records.objects.find(
              (object) => object.objectApiName === objectApiName,
            );
            removal = new ObjectRemoval(
              objectApiName,
              planned?.count ?? 0,
              copiesOf(objectApiName),
            );
            removals.push(removal);
          }
          removal.note(reason);
        },
      },
      orgClock,
    );
    const stamps = wrote
      ? await stampsLeft(session, leftUnchanged(), { start: clock.start, user: removalUser })
      : {};
    const otherPartStamps: Array<Record<string, string>> = [];
    if (wrote) {
      for (const part of otherParts) {
        otherPartStamps.push(
          await stampsLeft(session, part.unchanged(), { start: clock.start, user: removalUser }),
        );
      }
    }
    const ran = wrote ? removalSpanOf(clock, removalUser) : undefined;
    const span = ran && countedNow ? { ...ran, counted: countedNow } : ran;
    // Handed over in memory, the records taken are said by their ids; read a
    // page at a time, they are not gathered — what is left is read instead.
    // The platform's copies are not the run's to keep but the removal's to
    // find again: said neither gone nor left.
    const gone: string[] = [];
    if (!isRunRecords(plan)) {
      for await (const { ids } of recordsWhere(handed, order, (_object, _id, taken) => taken)) {
        for (const id of ids) gone.push(id);
      }
    }
    for (const removal of removals) {
      removal.limitNotes = deleteLimitNotes(removal.result.objectApiName, splitting);
    }
    const refusedKeys = new Map(
      removals.flatMap((removal) =>
        [...removal.refused.keys()].map((id) => [recordKey(id), removal.result.objectApiName]),
      ),
    );
    const refusals = heldForRefusals(
      removals.flatMap((removal) => [...removal.heldByRun]),
      (key) => {
        const object = objectOfPrefix.get(key.slice(0, 3));
        const whole = object !== undefined && removalOf(object)?.unread !== undefined;
        return refusedKeys.get(key) ?? (whole ? object : undefined);
      },
    );
    const settled = removals.map((removal) => removal.settle(refusals));
    const objects = stoppedShort ? withNotReached(settled, order, copiesOf) : settled;
    // A stop that came as the last of its deletes was under way kept nothing
    // from it: said cancelled, a removal that had taken every record of the
    // run ended 3, as one that left some.
    const cancelled = stoppedShort && !(amongDeletes && lastSwept && objects.every(wentWhole));
    if (underKept.size > 0 || underOthers.size > 0) {
      const under = new Set(
        [...underKept.values(), ...underOthers.values()].flatMap((from) => [...from.keys()]),
      );
      const went = new Set<string>();
      const taken = (_object: string, id: string, gone: boolean): boolean =>
        gone && under.has(recordKey(id));
      for await (const { ids } of recordsWhere(records, order, taken)) {
        for (const id of ids) went.add(recordKey(id));
      }
      for (const object of settled) {
        const from = underKept.get(object.objectApiName);
        const takenUnderKept = takenUnder(from, (key) => went.has(key));
        if (takenUnderKept) object.takenUnderKept = takenUnderKept;
      }
      const underTheirs = takenUnderOthers(underOthers, (key) => went.has(key));
      for (const object of settled) {
        const takenUnderOtherParts = underTheirs.get(object.objectApiName);
        if (takenUnderOtherParts) object.takenUnderOtherParts = takenUnderOtherParts;
      }
    }
    const notCounted = parents ? notCountedUnderOthers(parents) : undefined;
    for (const object of settled) {
      if (object.deleted > 0) object.reasons.push(...(notCounted?.get(object.objectApiName) ?? []));
    }
    return {
      ...(undeletable.length > 0 ? { undeletable } : {}),
      objects,
      cancelled,
      ...(relations ? { relations: relations.said() } : {}),
      gone,
      left: () => recordsWhere(handed, handed.objects, (_object, _id, taken) => !taken),
      refusals: () => removals.flatMap((removal) => removal.refusals()),
      stamps,
      ...(span ? { span } : {}),
      ...(otherPartStamps.length > 0 ? { otherPartStamps } : {}),
      ...(removals.some((removal) => removal.tookOfOtherParts.size > 0)
        ? {
            otherPartsTook: (otherPartSpans ?? []).map(({ records: theirs }) =>
              removals.flatMap((removal) =>
                [...removal.tookOfOtherParts.keys()].filter((key) => theirs.has(key)),
              ),
            ),
          }
        : {}),
      ...(duplicateSets.length > 0 ? { duplicateSets } : {}),
      ...(taken.length > 1
        ? {
            automationHeldByPart: taken.map((_, part) =>
              removals.map((removal) => removal.automationHeldAmong((key) => partOf(key) === part)),
            ),
          }
        : {}),
    };
  };
  // Stopped during the sweep: none of the run's records goes, and what the
  // sweep left on them is said for the next removal.
  if (stopped()) return wrote ? outcome(true) : untouched();
  /** Of records about to be set to Draft, those records that stay hang from: they stay as they are. */
  const heldOf = async (
    objectApiName: string,
    candidates: readonly string[],
  ): Promise<ReadonlySet<string>> => (await dependents.heldAmong(objectApiName, candidates)).held;
  const drafting = await backToDraft(session, order, records, setOutToTake, stopped, heldOf);
  drafted = drafting.drafted;
  if (drafting.cancelled) return outcome(true);
  if (options.alongToDraft) {
    const along = await backToDraft(
      session,
      options.alongToDraft.objects,
      options.alongToDraft,
      () => true,
      stopped,
      heldOf,
    );
    drafted = [...drafted, ...along.drafted];
    if (along.cancelled) return outcome(true);
  }
  /** Keep a record someone changed while its delete waited to go again, as one changed before is. */
  const changedMeanwhile =
    (objectApiName: string): CandidateHooks['onChanged'] =>
    (id, change) => {
      changed.add(recordKey(id));
      options.onKept?.(objectApiName, id, change);
    };
  let settled = 0;
  for (const { objectApiName, count } of order) {
    if (stopped()) return outcome(true, true);
    const removal = new ObjectRemoval(objectApiName, count, copiesOf(objectApiName));
    removals.push(removal);
    reachedObjects.add(objectApiName);
    const snapshot = snapshots.get(objectApiName);
    const nowhereIsGone = options.acceptNotVisible === true && snapshot?.binError === undefined;

    if (!snapshot || snapshot.error !== undefined) {
      removal.unread = { reason: snapshot?.error ?? 'The org gave no reason.', count };
      settled += count;
      options.onProgress?.(settled, total, objectApiName);
      continue;
    }
    // Refused unsent, as the object's records the org would refuse each: and
    // they stay, so what they hang from stays with them. A record already in
    // the recycle bin is gone, and one found nowhere is not visible, as at
    // any other object's turn: counted refused with the rest, a record
    // deleted since the run was said to be left in the org.
    if (undeletableNames.has(objectApiName)) {
      let at = 0;
      let staying = 0;
      for await (const page of records.pages(objectApiName)) {
        for (const id of page) {
          const key = recordKey(id);
          const place = at++;
          if (!snapshot.missing.has(key)) staying++;
          else if (snapshot.binned.has(key)) {
            removal.result.alreadyGone++;
            removal.goneAt.add(place);
          } else removal.foundNowhere(place, nowhereIsGone);
        }
      }
      removal.sayNotVisible(snapshot.binError);
      if (staying > 0) {
        removal.unread = { reason: undeletableReason(objectApiName, staying), count: staying };
      }
      settled += count;
      options.onProgress?.(settled, total, objectApiName);
      continue;
    }

    const redatedByAutomation = byAutomation.get(objectApiName);
    if (redatedByAutomation) removal.result.redatedByAutomation = redatedByAutomation;
    if (snapshot.changesUnread !== undefined) {
      removal.note(whoChangedUnread(snapshot.changesUnread));
    }
    const wroteThem = byUpdates.get(objectApiName);
    if (wroteThem !== undefined) removal.note(writtenUnanswered(wroteThem));

    // Records read from a journal come a page of two thousand at a time: an
    // object of a job's worth gathers its pages up to a job before they are
    // checked and sent, or no page would ever reach the threshold, and twelve
    // thousand contacts went in sixty calls. Every other object goes a page at
    // a time, as it did.
    const gathers = goesByJob(session, objectApiName, count);
    let candidates: string[] = [];
    /** The place among the object's records of each candidate, by its key. */
    let placeOf = new Map<string, number>();
    /** Check and send the candidates gathered so far; whether the removal was stopped. */
    const sendGathered = async (): Promise<boolean> => {
      const sent = candidates;
      const places = placeOf;
      candidates = [];
      placeOf = new Map();
      for (const [key, place] of places) {
        // A set is read by the date it was made at, not the org's of it.
        if (objectApiName === DUPLICATE_SET_OBJECT) break;
        const wasAt = readAt.get(key) ?? place;
        const modified = snapshot.modified.at(wasAt);
        const change = snapshot.changes?.at(wasAt, modified);
        readAs.set(key, { modified, ...(change ? { change } : {}) });
      }
      const stoppedPart = await removeCandidates(session, dependents, removal, sent, {
        stopped,
        splitting,
        placeOf: places,
        onChanged: changedMeanwhile(objectApiName),
        onDeleted: (deleted) => {
          settled += deleted;
          options.onProgress?.(settled, total, objectApiName);
        },
        onHeld: (held) => {
          settled += held;
          options.onProgress?.(settled, total, objectApiName);
        },
      });
      // Kept for the second try, of those it may send again.
      const again = new Set([...removal.refused.keys(), ...removal.held].map(recordKey));
      for (const key of places.keys()) if (!again.has(key)) readAs.delete(key);
      return stoppedPart;
    };
    let at = 0;
    for await (const page of records.pages(objectApiName)) {
      if (stopped()) return outcome(true, true);
      const gatheredBefore = candidates.length;
      for (const id of page) {
        const key = recordKey(id);
        const place = at++;
        if (snapshot.missing.has(key)) {
          // Gone only when the recycle bin holds it: a record the session
          // cannot see comes back from a query no more than a deleted one, and
          // taken for gone it was counted removed while it stayed in the org.
          if (snapshot.binned.has(key)) {
            removal.result.alreadyGone++;
            removal.goneAt.add(place);
          } else removal.foundNowhere(place, nowhereIsGone);
        } else if (keptAsChanged(key)) {
          removal.result.keptChanged++;
          const wasAt = readAt.get(key) ?? place;
          const modified = snapshot.modified.at(wasAt);
          const last = writtenOver.get(key) ?? snapshot.changes?.at(wasAt, modified);
          const by = last?.modifier;
          options.onKept?.(objectApiName, id, {
            ...(by ? { by } : {}),
            at: last?.modified ?? modified,
          });
          if (redated.has(key)) {
            removal.result.keptRedated = (removal.result.keptRedated ?? 0) + 1;
          }
          if (during.has(key)) {
            removal.result.keptChangedDuring = (removal.result.keptChangedDuring ?? 0) + 1;
          }
        } else {
          candidates.push(id);
          placeOf.set(key, place);
        }
      }
      removal.sayNotVisible(snapshot.binError);
      settled += page.length - (candidates.length - gatheredBefore);
      if (gathers && candidates.length < BULK_DELETE_JOB_RECORDS) continue;
      if (await sendGathered()) return outcome(true, true);
    }
    if (gathers && candidates.length > 0) {
      if (stopped()) return outcome(true, true);
      if (await sendGathered()) return outcome(true, true);
    }
  }

  // The second try. Once the rest of the plan has gone, every record the org
  // refused is sent once more, children first, whatever it refused it with,
  // with the records held for one of them; then, while a round deletes
  // something more, what is still refused for records hanging from it, or
  // held by one of those. A record refused at its turn stayed refused when
  // what held it went later in the same removal. Run for real on a sandbox,
  // a catalog clone's selling model options were refused while the active
  // prices they are sold under stood ("associated with an active price book
  // entry", as UNKNOWN_EXCEPTION), the prices went next, and the options, the
  // products and the products' classification behind them stayed until a
  // second removal took them all. What the org refuses for any other reason
  // than records hanging from it goes once more, and no more. Settled
  // already, a record is not counted twice.
  const deletedAny = removals.some((removal) => removal.result.deleted > 0);
  const stoppedRetrying = await retryRounds(removals, {
    stopped,
    idsOf: (removal, round) => {
      if (round > 0) return removal.waiting();
      const again = removal.refusedToSendAgain();
      return again.length > 0 || deletedAny ? [...again, ...removal.held] : [];
    },
    send: async (removal, waiting, round) => {
      // What the org had refused that this round takes up: nothing has been
      // sent since the round read it.
      const takenUp = new Set(round === 0 ? removal.refusedToSendAgain() : []);
      const cancelledPart = await removeCandidates(session, dependents, removal, waiting, {
        stopped,
        splitting,
        onChanged: changedMeanwhile(removal.result.objectApiName),
        onSent: (batch) => {
          for (const id of batch) if (takenUp.has(id)) removal.secondTry.add(id);
        },
      });
      for (const id of removal.held) if (takenUp.has(id)) removal.secondTry.add(id);
      return cancelledPart;
    },
    deleted: (removal) => removal.result.deleted,
  });
  if (stoppedRetrying) return outcome(true, true);

  // The last part of a granted sweep, once every record of the run that will
  // go has gone, its second try included: what one of them pointed at through
  // a lookup the org restricts the delete by. Sent before, an Asset a Case of
  // the run named was refused — DELETE_FAILED, "associated with the following
  // cases" — and deleting the Case first, then the Asset, took both.
  if (options.afterRemoval) {
    if (stopped()) return outcome(true, true);
    if (await options.afterRemoval(splitting)) writes();
    lastSwept = true;
  }

  for (const removal of removals) {
    if (stopped()) return outcome(true, true);
    await settleTakenAlong(session, removal, snapshots.get(removal.result.objectApiName));
  }
  return outcome(false);
}

/**
 * Of the run's records past Draft or not, the keys of those a removal takes
 * whose status locks no row under them by the time their turn comes: an order
 * it sets to Draft before its first delete, a contract it deletes as it
 * stands, its item prices with it (`LOCKED_PAST_DRAFT`). One it keeps, changed
 * since the run or held for a record that stays, is not among them, and locks
 * the rows under it. A preview reads them before the objects of those rows,
 * which come first; only when the run wrote both, another of its parts
 * included.
 *
 * @param takes - Whether the removal sets out to take the record, whatever hangs from it.
 * @returns Those keys, and those of the rows another part wrote that go with
 *   them ({@link HeldVerdict.ofOtherParts}).
 */
async function unlockedByTheRemoval(
  check: DependentsCheck,
  records: RunRecords,
  order: ReadonlyArray<{ readonly objectApiName: string }>,
  takes: (objectApiName: string, id: string) => boolean,
  reading: { stopped: () => boolean; otherPartObjects?: ReadonlySet<string> },
): Promise<{ keys: Set<string>; withThem: Set<string> }> {
  const unlocked = { keys: new Set<string>(), withThem: new Set<string>() };
  const { stopped, otherPartObjects } = reading;
  const written = new Set(order.map(({ objectApiName }) => objectApiName));
  const wrote = (object: string): boolean =>
    written.has(object) || otherPartObjects?.has(object) === true;
  for (const [objectApiName, locked] of Object.entries(LOCKED_PAST_DRAFT)) {
    if (!written.has(objectApiName) || !locked.some(({ object }) => wrote(object))) continue;
    for await (const page of records.pages(objectApiName)) {
      if (stopped()) return unlocked;
      const candidates = page.filter((id) => takes(objectApiName, id));
      const { held, ofOtherParts } = await check.heldAmong(objectApiName, candidates);
      for (const key of candidates.map(recordKey)) {
        if (held.has(key)) continue;
        unlocked.keys.add(key);
        for (const theirs of ofOtherParts.get(key)?.keys() ?? []) unlocked.withThem.add(theirs);
      }
    }
  }
  return unlocked;
}

/** What {@link previewOf} reads the run's records against: the removal's own reading of them. */
interface PreviewReading {
  snapshots: ReadonlyMap<string, ObjectSnapshot>;
  /** Keys of the records changed since the run. */
  changed: ReadonlySet<string>;
  /** Of those, the ones the org may alone have dated anew: see `LaterWrites.redated`. */
  redated: ReadonlySet<string>;
  /** Of those, the ones someone else changed while the run was still writing. */
  during: ReadonlySet<string>;
  /** By object, those taken for what the target's automation dated anew. */
  byAutomation: ReadonlyMap<string, ForgeRedatedByAutomation>;
  /** By object, how many were taken for what an update of the run left without an answer wrote. */
  byUpdates: ReadonlyMap<string, number>;
  /** The objects whose records the user may not delete. */
  undeletable: ReadonlySet<string>;
  includeChanged: boolean;
  stopped: () => boolean;
  /** How many of an object's records are the platform's copies. */
  copiesOf: (objectApiName: string) => number;
  /**
   * What hangs from the records, read when asked (`RunRemovalOptions.previewHeld`):
   * the check, and the keys of the run's records the preview would not send,
   * which it fills as it goes, as it does those of the records that stay in
   * place and hold nothing back (`RunRemovalOptions.keptInPlace`), and those
   * of what goes along with a record it would send: the delete of that one's
   * object takes it, and the removal never reads it under a later one. And
   * the ids of what the automation made that alone holds some of them.
   */
  held?: {
    check: DependentsCheck;
    notSent: Set<string>;
    inPlace: Set<string>;
    along: Set<string>;
    madeByAutomation: Set<string>;
  };
  /** The keys of the run's records it keeps one by one, which it fills as it goes. */
  kept?: Set<string>;
  /** The keys of those it found nowhere, or could not read, which it fills as it goes. */
  unseen?: Set<string>;
  /** The keys of the records of the run's other parts that go along with one it sends, which it fills as it goes. */
  ofOtherParts?: Set<string>;
  /** The run's own records under those it keeps as changed: see {@link RunRemovalOptions.sayTakenUnderKept}. */
  underKept: UnderKept;
  /** Those under the records of the run's other parts changed since them. */
  underOthers: UnderKept;
  /** Those records' objects, and what could not be read of them. */
  parents?: OtherPartsParents;
}

/**
 * What the removal would do with each object's records, from what it read
 * of them before its first write, each record counted as its turn would
 * count it: found deleted, nowhere, of an object it may not delete or could
 * not read, kept as changed since, or sent. Of the records changed since, who
 * last changed them is read, a few lists at a time, with those users' names.
 *
 * @returns Undefined when the removal was stopped meanwhile.
 */
/**
 * What a removal reads of the articles of `objectApiName`'s versions before it
 * deletes any: the versions it would keep for their article, or why the org
 * refused the read, which refuses every one of them in a removal. A preview
 * that asked nothing of the articles said "6 to delete of 6", and said it
 * again after the removal had every one refused (`articleRemoval`).
 */
async function articlesReadOf(
  org: RemovalOrg,
  records: RunRecords,
  objectApiName: string,
  missing: ReadonlySet<string>,
  reading: Pick<PreviewReading, 'changed' | 'includeChanged'>,
): Promise<{ kept: ReadonlySet<string>; unread?: string }> {
  const { changed, includeChanged } = reading;
  const sent: string[] = [];
  for await (const page of records.pages(objectApiName)) {
    for (const id of page) {
      const key = recordKey(id);
      if (!missing.has(key) && (includeChanged || !changed.has(key))) sent.push(id);
    }
  }
  try {
    return { kept: await versionsKeptOf(org, objectApiName, sent, { includeChanged }) };
  } catch (err: unknown) {
    return { kept: new Set(), unread: extractErrorMessage(err) };
  }
}

/** Why a record someone changed as the run wrote may go with the others, of an object that does not say who did. */
export function whoChangedUnread(reason: string): string {
  return (
    'Who last modified them could not be read, and one someone changed while the run was still ' +
    `writing is deleted with the others: ${reason}`
  );
}

/**
 * That `count` records dated since the run go with the others, for an update
 * of the run that got no answer: see `updatesSent.ts`. What the run's user
 * typed on one as the org ran that update is not told from it.
 */
export function writtenUnanswered(count: number): string {
  return (
    `${count} record(s) the run's user last changed after an update of the run that got no ` +
    'answer, while the org could still run it, are taken for what that update wrote, not for a ' +
    'change made since.'
  );
}

/**
 * Count under `keptInPlace` those of `ids`, records of `object` it counted as
 * kept for their change, that the caller named as staying in place, or that
 * such a record hangs from, and none that holds them: they stay whatever
 * changed, and what they hang from stays with them, neither held. Kept for
 * its change, an account of a load refused every reload of it, with no way
 * out where its contact is one the user may not delete: a removal told to
 * include the change keeps that account for that contact. So did a contact
 * someone changed, which the reload deactivates and never deletes, where the
 * org says the user may delete it.
 */
async function inPlaceThoughChanged(
  object: RemovalPreviewObject,
  ids: readonly string[],
  held: NonNullable<PreviewReading['held']>,
  reading: Pick<PreviewReading, 'redated' | 'during'>,
): Promise<void> {
  const verdict = await held.check.heldAmong(object.objectApiName, ids);
  const staying = ids
    .map(recordKey)
    .filter((key) => (held.inPlace.has(key) || verdict.inPlace.has(key)) && !verdict.held.has(key));
  if (staying.length === 0) return;
  object.keptChanged -= staying.length;
  object.keptInPlace = (object.keptInPlace ?? 0) + staying.length;
  for (const [count, keys] of [
    ['keptRedated', reading.redated],
    ['keptChangedDuring', reading.during],
  ] as const) {
    const left = (object[count] ?? 0) - staying.filter((key) => keys.has(key)).length;
    if (left > 0) object[count] = left;
    else delete object[count];
  }
  for (const key of staying) {
    held.notSent.delete(key);
    held.inPlace.add(key);
  }
}

async function previewOf(
  org: RemovalOrg,
  records: RunRecords,
  order: ReadonlyArray<{ readonly objectApiName: string; readonly count: number }>,
  reading: PreviewReading,
): Promise<RunRemovalPreview | undefined> {
  const objects: RemovalPreviewObject[] = [];
  const modifiers = new Set<string>();
  /** The records it would not send: with what hangs from them read, those a record that stays holds too. */
  const notSent = reading.held?.notSent ?? new Set<string>();
  /** By the key of a record the org would refuse, its object. */
  const refused = new Map<string, string>();
  /** Of each object, by the key of a record it would keep, the run's own records that hold it. */
  const heldByRun: Array<[RemovalPreviewObject, Map<string, ReadonlySet<string> | undefined>]> = [];
  for (const { objectApiName, count } of order) {
    const copies = reading.copiesOf(objectApiName);
    const wouldRefuse = (key: string): void => {
      notSent.add(key);
      refused.set(key, objectApiName);
    };
    const object: RemovalPreviewObject = {
      objectApiName,
      planned: count,
      toDelete: 0,
      alreadyGone: 0,
      changedSince: 0,
      keptChanged: 0,
      changedBy: {},
      undeletable: 0,
      notVisible: 0,
      unread: 0,
      ...(copies > 0 ? { platformCopies: copies } : {}),
      reasons: [],
    };
    objects.push(object);
    const snapshot = reading.snapshots.get(objectApiName);
    if (!snapshot || snapshot.error !== undefined) {
      object.unread = count;
      object.reasons.push(snapshot?.error ?? 'The org gave no reason.');
      // Never sent, its records stay, and hold their parents.
      for await (const page of records.pages(objectApiName)) {
        for (const id of page) {
          wouldRefuse(recordKey(id));
          reading.unseen?.add(recordKey(id));
        }
      }
      continue;
    }
    const redatedByAutomation = reading.byAutomation.get(objectApiName);
    if (redatedByAutomation) {
      object.redatedByAutomation = redatedByAutomation;
      for (const user of redatedByAutomation.users) modifiers.add(user);
    }
    if (snapshot.changesUnread !== undefined) {
      object.reasons.push(whoChangedUnread(snapshot.changesUnread));
    }
    const wroteThem = reading.byUpdates.get(objectApiName);
    if (wroteThem !== undefined) object.reasons.push(writtenUnanswered(wroteThem));
    const articles =
      isArticleVersionObject(objectApiName) && !reading.undeletable.has(objectApiName)
        ? await articlesReadOf(org, records, objectApiName, snapshot.missing, reading)
        : undefined;
    const changedIds: string[] = [];
    /** Of those, the ones it would keep for their change. */
    const changedKept: string[] = [];
    /** The records it would send, read for what hangs from them when asked. */
    const sent: string[] = [];
    for await (const page of records.pages(objectApiName)) {
      for (const id of page) {
        const key = recordKey(id);
        if (snapshot.missing.has(key)) {
          if (snapshot.binned.has(key)) object.alreadyGone++;
          else {
            object.notVisible++;
            reading.unseen?.add(key);
          }
        } else if (reading.undeletable.has(objectApiName)) {
          object.undeletable++;
          wouldRefuse(key);
        } else if (articles?.unread !== undefined) {
          object.unread++;
          wouldRefuse(key);
          reading.unseen?.add(key);
        } else if (reading.changed.has(key)) {
          object.changedSince++;
          changedIds.push(id);
          if (reading.includeChanged) {
            object.toDelete++;
            sent.push(id);
          } else {
            object.keptChanged++;
            changedKept.push(id);
            if (reading.redated.has(key)) object.keptRedated = (object.keptRedated ?? 0) + 1;
            if (reading.during.has(key)) {
              object.keptChangedDuring = (object.keptChangedDuring ?? 0) + 1;
            }
            notSent.add(key);
            reading.kept?.add(key);
          }
        } else if (articles?.kept.has(key)) {
          object.changedSince++;
          object.keptChanged++;
          notSent.add(key);
          reading.kept?.add(key);
        } else {
          object.toDelete++;
          sent.push(id);
        }
      }
    }
    if (reading.held && reading.held.inPlace.size > 0 && changedKept.length > 0) {
      if (reading.stopped()) return undefined;
      await inPlaceThoughChanged(object, changedKept, reading.held, reading);
    }
    if (reading.held && sent.length > 0) {
      if (reading.stopped()) return undefined;
      const verdict = await reading.held.check.heldAmong(objectApiName, sent);
      const kept = sent.filter((id) => verdict.held.has(recordKey(id)));
      if (kept.length > 0) {
        const changed = kept.filter((id) => verdict.contactChanged.has(recordKey(id))).length;
        object.toDelete -= kept.length;
        object.changedSince += changed;
        object.keptChanged += changed;
        if (kept.length > changed) object.keptDependents = kept.length - changed;
        if (object.keptDependents) object.heldBy = [...verdict.holders];
        const unread = kept.filter((id) => verdict.unread.has(recordKey(id))).length;
        if (unread > 0) object.heldUnread = unread;
        for (const key of kept.map(recordKey)) {
          reading.held.notSent.add(key);
          reading.kept?.add(key);
        }
        const byAutomation = kept.filter((id) => verdict.byAutomation.has(recordKey(id)));
        if (byAutomation.length > 0) object.heldByAutomation = byAutomation.length;
        for (const { id, parent } of verdict.mayBeAutomation) {
          if (verdict.byAutomation.has(recordKey(parent))) reading.held.madeByAutomation.add(id);
        }
        const heldKeys = kept.map(recordKey).filter((key) => !verdict.contactChanged.has(key));
        heldByRun.push([object, new Map(heldKeys.map((key) => [key, verdict.byRun.get(key)]))]);
      }
      // What these hang from, read after them, stays with them in turn.
      const { inPlace, along: namedAlong } = reading.held;
      for (const key of verdict.inPlace) if (!verdict.held.has(key)) inPlace.add(key);
      const staying = sent
        .map(recordKey)
        .filter((key) => inPlace.has(key) && !verdict.held.has(key));
      if (staying.length > 0) {
        object.toDelete -= staying.length;
        object.keptInPlace = (object.keptInPlace ?? 0) + staying.length;
        for (const key of staying) reading.kept?.add(key);
      }
      const came = new Map<string, string>();
      const took = new Map<string, string>();
      const theirs = new Map<string, string>();
      for (const id of sent) {
        const key = recordKey(id);
        // One that stays takes nothing along.
        if (verdict.held.has(key) || inPlace.has(key)) continue;
        for (const [named, along] of [
          [came, verdict.cameAlong],
          [took, verdict.along],
          [theirs, verdict.ofOtherParts],
        ] as const) {
          for (const [taken, under] of along.get(key) ?? []) {
            // Nothing is deleted yet, so what hangs from two of the run's
            // records reads under both: a replay's purge said the relations
            // the platform wrote with its contacts under Contact, and again
            // under Account, 6 939 taken along for 3 470.
            if (namedAlong.has(taken)) continue;
            namedAlong.add(taken);
            named.set(taken, under);
            if (named === theirs) reading.ofOtherParts?.add(taken);
          }
        }
      }
      if (came.size > 0) {
        object.cameAlong = { count: came.size, objects: [...new Set(came.values())] };
      }
      if (theirs.size > 0) {
        object.tookOfOtherParts = {
          count: theirs.size,
          objects: [...new Set(theirs.values())],
        };
      }
      if (took.size > 0) {
        object.tookAlong = { count: took.size, objects: [...new Set(took.values())] };
      }
      if (verdict.reason !== undefined) object.reasons.push(verdict.reason);
      const relations = await relationsInTheWay(
        org,
        reading.held,
        objectApiName,
        sent.filter((id) => !verdict.held.has(recordKey(id)) && !inPlace.has(recordKey(id))),
        reading.stopped,
      );
      if (relations !== undefined) object.reasons.push(relations);
      if (verdict.unchecked.size > 0) {
        object.reasons.push(
          `Not checked: what hangs from them through ${[...verdict.unchecked].join(', ')}, ` +
            'which the org deletes along but does not let be read by the record it hangs from.',
        );
      }
    }
    if (articles?.unread !== undefined) {
      object.reasons.push(`Its articles could not be read: ${articles.unread}`);
    } else if (articles !== undefined && articles.kept.size > 0) {
      object.reasons.push(OTHER_VERSIONS_KEPT);
    }
    if (object.notVisible > 0) {
      object.reasons.push(notVisibleNoteOf(object.notVisible, snapshot.binError));
    }
    if (object.undeletable > 0) {
      object.reasons.push(undeletableReason(objectApiName, object.undeletable));
    }
    // An object whose records keep no `LastModifiedDate` keeps no last
    // modifier either: its changes were read by their system stamp.
    if (changedIds.length === 0 || snapshot.modifiedColumn !== 'LastModifiedDate') continue;
    if (reading.stopped()) return undefined;
    try {
      const rows = await readRecordsById(
        org,
        objectApiName,
        ['LastModifiedById'],
        changedIds,
        DEPENDENT_READS_AT_ONCE,
      );
      for (const row of rows) {
        const by = row.LastModifiedById;
        if (typeof by !== 'string' || by === '') continue;
        object.changedBy[by] = (object.changedBy[by] ?? 0) + 1;
        modifiers.add(by);
      }
    } catch (err: unknown) {
      object.reasons.push(
        `Who changed them since the run could not be read: ${extractErrorMessage(err)}`,
      );
    }
  }
  if (reading.stopped()) return undefined;
  // Once every object is read, what stays under each is known.
  const goes = (key: string): boolean =>
    !notSent.has(key) && reading.held?.inPlace.has(key) !== true;
  for (const object of objects) {
    const takenUnderKept = takenUnder(reading.underKept.get(object.objectApiName), goes);
    if (takenUnderKept) object.takenUnderKept = takenUnderKept;
  }
  const refusals = heldForRefusals(
    heldByRun.flatMap(([, held]) => [...held]),
    (key) => refused.get(key),
  );
  for (const [object, held] of heldByRun) {
    Object.assign(object, heldByRefusedOf(held.keys(), refusals));
  }
  const underTheirs = takenUnderOthers(reading.underOthers, goes);
  const notCounted = reading.parents ? notCountedUnderOthers(reading.parents) : undefined;
  for (const object of objects) {
    const takenUnderOtherParts = underTheirs.get(object.objectApiName);
    if (takenUnderOtherParts) object.takenUnderOtherParts = takenUnderOtherParts;
    if (object.toDelete > 0) {
      object.reasons.push(...(notCounted?.get(object.objectApiName) ?? []));
    }
  }
  const otherPartsUnread = [...(reading.parents?.unread ?? [])];
  return {
    objects,
    userNames: await userNamesOf(org, modifiers),
    ...(otherPartsUnread.length > 0 ? { otherPartsUnread } : {}),
  };
}

/**
 * What a preview says of the relations, to accounts that stay, of the
 * contacts that go along with the accounts `ids`: the removal deletes them
 * when the org refuses the account for them, for good. Undefined when there
 * is none.
 */
async function relationsInTheWay(
  org: RemovalOrg,
  held: Pick<NonNullable<PreviewReading['held']>, 'check' | 'notSent'>,
  objectApiName: string,
  ids: readonly string[],
  stopped: () => boolean,
): Promise<string | undefined> {
  if (!held.check.relatesContactsOf(objectApiName)) return undefined;
  const contacts = held.check.contactsAlong(ids);
  if (contacts.length === 0) return undefined;
  try {
    const relations = (await relationsToOthers(org, contacts, stopped)) ?? [];
    const toStaying = relations.filter(
      ({ account }) => !held.check.removes(account) || held.notSent.has(recordKey(account)),
    ).length;
    return toStaying === 0
      ? undefined
      : `${toStaying} relation(s) to accounts that stay, of contacts that go with them: where ` +
          'Salesforce refuses an account for one, they are deleted first, and it never brings ' +
          'one back from the recycle bin.';
  } catch (err: unknown) {
    return `Relations of its contacts to other accounts could not be read: ${extractErrorMessage(err)}`;
  }
}

/**
 * Count as gone the refused records the org no longer holds: a parent the
 * removal deleted after their last try took them along. Every one the org
 * refused was in the snapshot, read before the first delete; one of an object
 * the removal could not read was never sent, and is not read back either.
 *
 * The org deletes an email message's relations only with their message —
 * "can be updated only in a draft state", on each of them — and the removal
 * reaches the relations first, children before their parents. Their message
 * took them a call later, and the removal still said the org had refused
 * them, and that it ended partial. Sent again once the rest has gone, they
 * now answer that they are gone; read back, what went after its second try.
 *
 * A read back that fails leaves them refused, and says they were not checked.
 */
async function settleTakenAlong(
  org: RemovalOrg,
  removal: ObjectRemoval,
  snapshot: ObjectSnapshot | undefined,
): Promise<void> {
  const { gone, unchecked, failure } = await takenAlong(
    removal.refusedSent(),
    (ids) => readRecordsById(org, removal.result.objectApiName, [], ids),
    (id) =>
      snapshot !== undefined &&
      snapshot.error === undefined &&
      !snapshot.missing.has(recordKey(id)),
  );
  for (const id of gone) {
    removal.refused.delete(id);
    removal.goneLater.add(recordKey(id));
    removal.result.alreadyGone++;
  }
  if (unchecked.length > 0) {
    removal.note(
      `Not checked: ${unchecked.length} refused record(s) could not be read back once the ` +
        `rest had gone, to tell whether deleting a parent after them deleted them too` +
        (failure ? ` — ${failure}` : '.'),
    );
  }
}

/**
 * The objects whose records a removal of a run's `objects` deletes: those,
 * then the objects outside them the platform's copies of the run's lines are
 * on, which it takes with the run's own ({@link quoteSyncCopyObjectsOf}). What
 * the target runs as records go is read on these, the question asked and the
 * mute planned from it: read on the run's objects alone, a clone without
 * quote lines in its plan had its removal delete the copies the platform made
 * of its line items, the flow on quote lines never read. So are the sets the
 * target's duplicate rules made of the run's records, which a removal takes
 * when the run kept the user it wrote as (`duplicateSetsOf`): read without
 * them, what the target runs as a set is deleted was neither read nor asked
 * about.
 *
 * @param otherParts - The objects the run's other parts created records of,
 *   for the removal of one part of a run cut and taken up: the opportunity
 *   whose quote the part synced may be another part's.
 * @param run.userKept - Whether the run kept the user it wrote as
 *   (`ForgeExecutionResult.runUserId`): only then does its removal take the
 *   sets.
 */
export function objectsRemovedOf(
  objects: readonly string[],
  otherParts: readonly string[] = [],
  run: { userKept?: boolean } = {},
): string[] {
  return [
    ...new Set([
      ...objects,
      ...quoteSyncCopyObjectsOf(objects, otherParts),
      ...(run.userKept === true && objects.length > 0 ? [DUPLICATE_SET_OBJECT] : []),
    ]),
  ];
}

/**
 * The objects of the plan whose records the user the removal runs as may not
 * delete, as their describes say (`deletable: false`), with their records
 * still in the org. A file's version is deleted through its document,
 * whatever its own describe says; and a describe that does not say is not
 * taken for a refusal.
 *
 * @param found - How many of an object's records the removal found in the
 *   org: one deleted since the run does not stay on the user's account, and
 *   an object none of whose records is left is not one to ask about.
 */
async function undeletableOf(
  org: RemovalOrg,
  order: ReadonlyArray<{ readonly objectApiName: string; readonly count: number }>,
  found: (objectApiName: string, count: number) => number,
): Promise<UndeletableObject[]> {
  const undeletable: UndeletableObject[] = [];
  for (const { objectApiName, count } of order) {
    if (objectApiName === FILE_VERSION || count === 0) continue;
    const records = found(objectApiName, count);
    if (records === 0) continue;
    try {
      const described = describedObjectSchema.safeParse(await org.describe(objectApiName));
      if (described.success && described.data.deletable === false) {
        undeletable.push({ objectApiName, records });
      }
    } catch {
      // Not described: its deletes answer for it, as they did.
    }
  }
  return undeletable;
}

/**
 * What a removal left on the run's records it did not delete, by id: the
 * `LastModifiedDate` of each that its user last modified once it had started
 * — what a later removal reads as this one's doing, not as a change since the
 * run.
 *
 * Deleting a record's children restamps it: an opportunity's line items
 * deleted, the org recalculates its amount and dates the opportunity then, as
 * modified by whoever deleted them. Cancelled after the line items, a removal
 * left the opportunity so, and the next one read it as changed since the run
 * and kept it, and its account and price book with it. An order given its
 * status back is stamped the same way. A record someone else modified last
 * keeps their change, and so does one that had changed since the run when the
 * removal began: `records` holds only the ones that had not. So does one
 * someone changed before a delete of the removal dated it (`seenChanged`):
 * said its own doing, it went with the next removal, their change with it.
 *
 * Read {@link RECORDS_PER_CALL} at a time, and best effort: an object whose
 * records cannot be read back leaves them unstamped, and an org that did not
 * tell its clock or the removal's user leaves every record so.
 *
 * @param removal - When the removal started, by the org's clock, and the key
 *   of the user it runs as.
 */
async function stampsLeft(
  org: RemovalOrg & Partial<Looked>,
  records: AsyncIterable<ForgeRunObjectRecords>,
  removal: { start: number; user: string | undefined },
): Promise<Record<string, string>> {
  const stamps: Record<string, string> = {};
  const { start, user } = removal;
  if (user === undefined || !Number.isFinite(start)) return stamps;
  for await (const { objectApiName, ids } of records) {
    let rows: Array<Record<string, unknown>>;
    let theirs: ReadonlySet<string> | undefined;
    try {
      rows = await readRecordsById(
        org,
        objectApiName,
        ['LastModifiedDate', 'LastModifiedById'],
        ids,
      );
      theirs = await org.seenChanged?.(objectApiName, ids);
    } catch {
      continue;
    }
    for (const row of rows) {
      if (
        typeof row.Id === 'string' &&
        theirs?.has(recordKey(row.Id)) !== true &&
        typeof row.LastModifiedDate === 'string' &&
        typeof row.LastModifiedById === 'string' &&
        recordKey(row.LastModifiedById) === user &&
        epochOf(row.LastModifiedDate) >= start
      ) {
        stamps[row.Id] = row.LastModifiedDate;
      }
    }
  }
  return stamps;
}

/** Of another part of the run, its records that had not changed since it when the removal began. */
interface PartUnchanged {
  /** Those records, per object a page at a time, read again from the part's records. */
  unchanged(): AsyncIterable<ForgeRunObjectRecords>;
}

/**
 * Of each of the run's other parts, the records that had not changed since it
 * as the removal begins, read before its first write — by `LastModifiedDate`,
 * against the part's own end and what its earlier removals stamped, as its
 * own removal reads a change since the run — and marked by their place, a bit
 * each, so that a part of a million records is read again a page at a time
 * rather than held. What the removal stamps of them is read back as it ends
 * ({@link stampsLeft}): a record a colleague had changed since its part is
 * never among them, and keeps the change.
 *
 * A part whose end cannot be read on the org's clock, and an object whose
 * records cannot be read by their modified date, leave their records
 * unstamped: the part's own removal then reads them as it would have.
 *
 * @param asked - Told, the records changed since their part, of the objects
 *   `parents` names, are said there too; `alone`, no other object is read.
 * @returns Undefined when the removal was stopped while it read them.
 */
async function unchangedOfOtherParts(
  org: RemovalOrg,
  parts: readonly RunPartAlongside[],
  orgAheadMs: number,
  writtenAs: () => Promise<string | undefined>,
  stopped: () => boolean,
  changes: ChangesWhileWriting | undefined,
  jobs: RemovalOrg['ingestJobs'],
  asked?: { parents: OtherPartsParents; alone: boolean },
): Promise<PartUnchanged[] | undefined> {
  const read: PartUnchanged[] = [];
  const toldChanged = changedAsTheyWrote({ otherParts: parts });
  for (const part of parts) {
    const records = isRunRecords(part.plan) ? part.plan : runRecordsOf(part.plan);
    // Read without its records' dates, a part asked to end with its last
    // write ends with its leeway: its own records read the same either way,
    // the dates that would end it being theirs.
    const { start, end, stoppedAt, late } = runSpan(part.span, [], orgAheadMs);
    const stamped = new Map(
      Object.entries(part.removalStamps ?? {}).map(([id, date]) => [recordKey(id), epochOf(date)]),
    );
    const later = laterPartsRead(part.laterParts, orgAheadMs);
    const statusesSent = statusesUnanswered(part, orgAheadMs);
    const landed = await landingAfter(org, part.span.foundSince, end);
    const sent = updatesUnanswered(part, orgAheadMs);
    const updated = await updatesLanded(org, jobs, sent, writtenAs, asked?.alone);
    const marks = new Map<string, PlaceMarks>();
    if (!Number.isFinite(end)) {
      for (const { objectApiName } of records.objects) {
        if (asked?.parents.objects.has(objectApiName)) asked.parents.unread.add(objectApiName);
      }
    } else {
      for (const { objectApiName } of records.objects) {
        const parent = asked?.parents.objects.has(objectApiName) === true;
        if (asked?.alone && !parent) continue;
        /** Those of an object `asked` names that changed since the part. */
        const since: string[] = [];
        const unchanged = new PlaceMarks();
        let at = 0;
        let unread = false;
        for await (const page of records.pages(objectApiName)) {
          if (stopped()) return undefined;
          const place = at;
          at += page.length;
          if (unread) continue;
          let rows: Array<Record<string, unknown>>;
          try {
            rows = await readRecordsById(
              org,
              objectApiName,
              changes ? LAST_CHANGE_COLUMNS : ['LastModifiedDate'],
              page,
              DEPENDENT_READS_AT_ONCE,
            );
          } catch {
            unread = true;
            continue;
          }
          const modifiedOf = new Map<string, number>();
          /** Those someone else changed as that part wrote: its removal keeps them. */
          const theirs = new Set<string>();
          /** Those the target's automation dated anew once that part had ended, right after it created them. */
          const reacted = new Set<string>();
          const wroteAs = { start, end };
          await changes?.learn(rows.map((row) => [lastChangeOf(row), objectApiName, wroteAs]));
          for (const row of rows) {
            if (typeof row.Id === 'string') {
              const key = recordKey(row.Id);
              const change = lastChangeOf(row);
              modifiedOf.set(key, change.modified);
              if (changes?.whose(change, objectApiName, wroteAs) === 'someone') theirs.add(key);
              else if (
                !(change.modified <= (stoppedAt ?? end)) &&
                changes?.reactedSoon(change, objectApiName)
              ) {
                reacted.add(key);
              }
            }
          }
          const modifiedLater: ModifiedLater[] = [];
          const onceStopped: string[] = [];
          page.forEach((id, offset) => {
            const key = recordKey(id);
            const modified = modifiedOf.get(key);
            if (modified === undefined || toldChanged.has(key)) return;
            const stampedByRemoval = modified <= (stamped.get(key) ?? Number.NaN);
            const byUpdate = updated?.left(key, modified) === true;
            if (reacted.has(key)) unchanged.add(place + offset);
            else if (
              !stampedByRemoval &&
              stoppedAt !== undefined &&
              modified > stoppedAt &&
              modified <= end
            ) {
              onceStopped.push(id);
            } else if (modified <= end || stampedByRemoval) {
              if (!theirs.has(key) || stampedByRemoval) unchanged.add(place + offset);
            } else if (later.length > 0 || landed || statusesSent.has(key) || byUpdate) {
              const statusSent = statusesSent.get(key);
              modifiedLater.push({
                id,
                modified,
                ownEnd: end,
                landed: landed?.created.get(key),
                later,
                byUpdate,
                ...(statusSent ? { statusSent } : {}),
              });
            }
          });
          if (onceStopped.length > 0) {
            const { theirs, redated } = await changedOnceStopped(
              org,
              objectApiName,
              onceStopped,
              await writtenAs(),
              late,
            );
            const own = new Set(
              onceStopped.map(recordKey).filter((key) => !theirs.has(key) && !redated.has(key)),
            );
            page.forEach((id, offset) => {
              if (own.has(recordKey(id))) unchanged.add(place + offset);
            });
          }
          if (modifiedLater.length > 0) {
            const { own } = await ownLaterWrites(
              org,
              objectApiName,
              modifiedLater,
              await writtenAs(),
            );
            page.forEach((id, offset) => {
              if (own.has(recordKey(id))) unchanged.add(place + offset);
            });
          }
          if (parent) {
            page.forEach((id, offset) => {
              if (modifiedOf.has(recordKey(id)) && !unchanged.has(place + offset)) since.push(id);
            });
          }
        }
        if (parent && unread) asked?.parents.unread.add(objectApiName);
        if (since.length > 0) {
          const { changed } = asked?.parents ?? {};
          changed?.set(objectApiName, (changed.get(objectApiName) ?? []).concat(since));
        }
        if (!unread) marks.set(objectApiName, unchanged);
      }
    }
    read.push({
      unchanged: async function* () {
        for (const { objectApiName } of records.objects) {
          const unchanged = marks.get(objectApiName);
          if (!unchanged) continue;
          let place = 0;
          for await (const page of records.pages(objectApiName)) {
            const ids = page.filter(() => unchanged.has(place++));
            if (ids.length > 0) yield { objectApiName, ids };
          }
        }
      },
    });
  }
  return read;
}

/** What {@link underOtherPartsOf} finds: by object of the rows that go, how many, and what they hang from. */
export interface RowsUnderOtherParts {
  under: Array<{ objectApiName: string } & TakenUnderKept>;
  /** The objects of the other parts whose changes could not be read: nothing under them is counted. */
  unread: string[];
}

/**
 * What a removal of `plan` would take from under the records of the run's
 * other parts changed since them, for the panel's question: as its preview
 * says it, but for what hangs from the records it takes, which is not read.
 *
 * The preview reads every record of the part, and the question waits for it:
 * only the other parts' records something of the part may hang from are read
 * first, and nothing more when none of them changed, or nothing hangs from
 * those that did. Told from that first read alone, the count held the records
 * of the part a colleague had changed too, which the removal keeps. Nothing
 * is written.
 *
 * @param options - Those of the removal asked about.
 * @returns Undefined when it was stopped while it read.
 */
export async function underOtherPartsOf(
  org: RemovalOrg,
  plan: readonly ForgeRunObjectRecords[] | RunRecords,
  options: RunRemovalOptions,
): Promise<RowsUnderOtherParts | undefined> {
  const stopped = (): boolean => options.signal?.aborted === true;
  const records = isRunRecords(plan) ? plan : runRecordsOf(plan);
  const own = records.objects.map(({ objectApiName }) => objectApiName);
  const others = [...otherPartObjectsOf(options.otherParts)];
  const parents = await parentsAmong(org, others, new Set(objectsRemovedOf(own, others)));
  const none = (): RowsUnderOtherParts => ({ under: [], unread: [...parents.unread] });
  if (parents.objects.size === 0) return none();
  const { aheadMs } = await removalClockOf(new OrgClock(org));
  const runUser = options.runUserId ? recordKey(options.runUserId) : undefined;
  const read = async (): Promise<string | undefined> => runUser;
  const alongside = await unchangedOfOtherParts(
    org,
    options.otherParts ?? [],
    aheadMs,
    read,
    stopped,
    // Told by no count, whoever else changed one as its part wrote is someone:
    // the preview then says which of them the target's automation is.
    new ChangesWhileWriting(org, [], { runUser, read }),
    org.ingestJobs,
    { parents, alone: true },
  );
  if (!alongside) return undefined;
  if (parents.changed.size === 0) return none();
  // The lines the platform copied onto a quote are in no plan: the preview finds them.
  if (
    quoteSyncCopyObjectsOf(own, others).length === 0 &&
    (await underOtherPartsRead(org, parents, records, stopped)).size === 0
  ) {
    return stopped() ? undefined : none();
  }
  const { preview } = await removeRunRecords(org, plan, {
    ...options,
    previewOnly: true,
    sayTakenUnderKept: true,
  });
  if (!preview) return undefined;
  return {
    under: preview.objects.flatMap(({ objectApiName, takenUnderOtherParts }) =>
      takenUnderOtherParts ? [{ objectApiName, ...takenUnderOtherParts }] : [],
    ),
    unread: preview.otherPartsUnread ?? [],
  };
}

/** How {@link removeCandidates} reports as it goes. */
interface CandidateHooks {
  stopped: () => boolean;
  /** The sizes the removal's deletes go at, and the smaller calls it may still make. */
  splitting: LimitSplitting;
  /** Records deleted, or found gone, by one call. */
  onDeleted?: (count: number) => void;
  /** Records kept for their dependents or left for the org's refusal to be read. */
  onHeld?: (count: number) => void;
  /** The records of one delete, once the org answered it. */
  onSent?: (batch: readonly string[]) => void;
  /**
   * Told each record someone changed while its delete waited to go again: it
   * stays, as one changed before the removal does.
   */
  onChanged: (id: string, change: { at: number; by?: string }) => void;
  /**
   * At the object's turn, a page of its records: each candidate's place among
   * them, by its key — where what the removal takes is marked. Without it,
   * the candidates are records taken up again once their turn is over: those
   * held before are among them, and are settled afresh.
   */
  placeOf?: ReadonlyMap<string, number>;
}

/**
 * Settle `candidates` of one object: keep the ones records that stay depend
 * on, delete the rest, and count each in `removal`.
 *
 * @returns Whether the removal was stopped part way.
 */
async function removeCandidates(
  org: RemovalOrg,
  dependents: DependentsCheck,
  removal: ObjectRemoval,
  candidates: readonly string[],
  hooks: CandidateHooks,
): Promise<boolean> {
  const { objectApiName } = removal.result;
  const verdict = await dependents.heldAmong(objectApiName, candidates);
  if (verdict.reason !== undefined) removal.note(verdict.reason);
  for (const name of verdict.unchecked) {
    if (!removal.result.unchecked.includes(name)) removal.result.unchecked.push(name);
  }
  const heldNow = candidates.filter((id) => verdict.held.has(recordKey(id)));
  if (hooks.placeOf) {
    // A page of the object's turn: what the pages before it held stays held.
    for (const id of heldNow) removal.held.push(id);
    removal.result.heldBy = [...new Set([...removal.result.heldBy, ...verdict.holders])];
  } else {
    // Every record held before is among the candidates: the held ones are
    // settled afresh, and a record refused before and held now is held.
    removal.held = heldNow;
    // The objects are named, never their records: a person reads which kind
    // of record stays, the org can show which ones.
    removal.result.heldBy = [...verdict.holders];
  }
  for (const id of heldNow) removal.refused.delete(id);
  // Which of them nothing but what the automation likely made holds, and
  // which are held unread, settled afresh for every candidate.
  for (const id of candidates) {
    const key = recordKey(id);
    if (verdict.unread.has(key)) removal.heldUnread.add(key);
    else removal.heldUnread.delete(key);
    const holders = verdict.byAutomation.get(key);
    if (holders) removal.automationHeld.set(key, holders);
    else removal.automationHeld.delete(key);
    if (holders && verdict.automationAfter.has(key)) removal.automationHeldAfter.add(key);
    else removal.automationHeldAfter.delete(key);
    if (holders && verdict.automationAlong.has(key)) removal.automationHeldAlong.add(key);
    else removal.automationHeldAlong.delete(key);
    const byRun = verdict.byRun.get(key);
    if (byRun) removal.heldByRun.set(key, byRun);
    else removal.heldByRun.delete(key);
    if (verdict.contactChanged.has(key)) removal.contactChanged.add(key);
    else removal.contactChanged.delete(key);
  }
  hooks.onHeld?.(heldNow.length);

  const toDelete = candidates.filter((id) => !verdict.held.has(recordKey(id)));
  /** Of `toDelete`, those the org refused for records that hold them, with its words. */
  const refusedNow = (): Map<string, string> =>
    new Map(
      toDelete.flatMap((id) => {
        const refusal = removal.refused.get(id);
        return refusal?.dependency === true && refusal.sent ? [[id, refusal.reason]] : [];
      }),
    );
  // An account refused for a relation of one of its contacts to another
  // account goes once that relation has, in the second try alone: at its
  // turn, the org says what it refuses it for.
  const frees = !hooks.placeOf && dependents.relatesContactsOf(objectApiName);
  const free = async (left?: (account: string) => boolean) => {
    const refused = refusedNow();
    if (!frees || refused.size === 0) return { freed: [], stopped: false };
    return freeAccounts(org, refused, {
      stopped: hooks.stopped,
      splitting: hooks.splitting,
      ...(left ? { left } : {}),
      onDeleted: (relations) => removal.deletedRelations(relations),
      say: (reason) => removal.note(reason),
    });
  };
  // One to another account of the removal goes with that account, which an
  // undelete brings it back with: left to it while that one may go.
  if ((await free((account) => dependents.removes(account))).stopped) return true;
  /** The files attached to the records of the delete under way that the run did not create. */
  let files = new Map<string, AttachedFile[]>();
  const settle = (sent: readonly string[], outcomes: readonly DeleteOutcome[]): void => {
    sent.forEach((id, index) => {
      const result = outcomes[index];
      const key = recordKey(id);
      if (result.lockResends !== undefined || removal.lockResent.has(key)) {
        removal.lockResent.set(key, result.kind);
      }
      if (result.kind === 'refused' && result.changed) {
        removal.keepChanged(id);
        hooks.onChanged(id, result.changed);
        return;
      }
      if (result.kind === 'refused') {
        removal.refused.set(id, {
          reason: result.reason,
          dependency: result.dependency,
          sent: true,
          ...(result.limit || result.undeletable ? { limit: true as const } : {}),
        });
        return;
      }
      removal.refused.delete(id);
      const place = hooks.placeOf?.get(key);
      if (place !== undefined) removal.goneAt.add(place);
      else removal.goneLater.add(key);
      if (dependents.emailTasks.deletedByIt(objectApiName, id, result.kind === 'deleted')) {
        removal.result.deleted++;
        if (place === undefined) removal.deletedLater.add(key);
        for (const file of files.get(key) ?? []) {
          removal.filesLeft.set(file.key, file.name);
        }
        for (const [taken, object] of verdict.along.get(key) ?? []) {
          removal.tookAlong.set(taken, object);
        }
        for (const [taken, object] of verdict.cameAlong.get(key) ?? []) {
          removal.cameAlong.set(taken, object);
        }
        for (const [taken, object] of verdict.ofOtherParts.get(key) ?? []) {
          removal.tookOfOtherParts.set(taken, object);
        }
      } else removal.result.alreadyGone++;
    });
    hooks.onSent?.(sent);
    hooks.onDeleted?.(sent.length);
  };
  const send = (ids: string[]) =>
    sendDeletes(org, objectApiName, ids, {
      stopped: hooks.stopped,
      splitting: hooks.splitting,
      // At its object's turn, before the second try.
      triedLater: hooks.placeOf !== undefined,
      // Named before the delete: a file seen through its record may be out of
      // the session's reach once the record is gone.
      prepare: async (batch) => {
        files = await dependents.filesOn(batch);
      },
      settle,
    });
  const goneBefore = removal.goneLater.size;
  const { stopped } = await send(toDelete);
  // None went, and no other round follows: accounts that wait for each other,
  // or for one that stays, and one first sent here, are freed of every
  // relation, and go again.
  if (stopped || !frees || removal.goneLater.size > goneBefore) return stopped;
  const { freed, stopped: stoppedFreeing } = await free();
  if (stoppedFreeing || freed.length === 0) return stoppedFreeing;
  return (await send(freed)).stopped;
}

/**
 * Read one page of an object's records into its snapshot: which are still in
 * the org, when each was last modified — by its system stamp when the object
 * keeps no modified date — by its place among the object's records, and when
 * the first of them was created. An email message's relation keeps no
 * modified date: read by it alone, the object was refused whole, and the
 * removal said so of records its message took along. The object's first page
 * settles which date it is read by; a page that cannot be read by it leaves
 * the whole object unread, as one read whole would be.
 *
 * @param place - The place of the page's first record among the object's.
 * @param askWho - Read with them who created and last modified each.
 * @returns The ids of the page's records the read did not find.
 */
async function readSnapshotPage(
  org: RemovalOrg,
  objectApiName: string,
  page: readonly string[],
  place: number,
  snapshot: ObjectSnapshot,
  askWho = false,
): Promise<string[]> {
  let error: string | undefined;
  const columnsTried = snapshot.modifiedColumn
    ? SNAPSHOT_DATE_COLUMNS.filter(
        ({ modified, who }) =>
          modified === snapshot.modifiedColumn &&
          (who === true) === (snapshot.changes !== undefined),
      )
    : SNAPSHOT_DATE_COLUMNS.filter(({ who }) => askWho || !who);
  for (const { created, modified, who } of columnsTried) {
    try {
      const columns = who ? LAST_CHANGE_COLUMNS : created ? [created, modified] : [modified];
      // A few lists at a time: a run of 12 000 records was read in 60 of them.
      const rows = await readRecordsById(
        org,
        objectApiName,
        columns,
        page,
        DEPENDENT_READS_AT_ONCE,
      );
      const dates = new Map<string, number>();
      const changes = new Map<string, LastChange>();
      for (const row of rows) {
        if (typeof row.Id === 'string') {
          dates.set(recordKey(row.Id), epochOf(row[modified]));
          if (who) changes.set(recordKey(row.Id), lastChangeOf(row));
        }
        if (created) {
          snapshot.firstCreated = earliest(snapshot.firstCreated, epochOf(row[created]));
          snapshot.lastCreated = latest(snapshot.lastCreated, epochOf(row[created]));
        }
      }
      snapshot.modifiedColumn = modified;
      if (who) snapshot.changes ??= new PlaceChanges();
      else if (askWho && rows.some((row) => changedOnceCreated(row))) {
        snapshot.changesUnread ??= error;
      }
      const missing: string[] = [];
      page.forEach((id, at) => {
        const key = recordKey(id);
        const date = dates.get(key);
        if (date === undefined) {
          snapshot.missing.add(key);
          missing.push(id);
        }
        snapshot.modified.set(place + at, date ?? Number.NaN);
        const change = changes.get(key);
        if (change) snapshot.changes?.set(place + at, change);
      });
      return missing;
    } catch (err: unknown) {
      error ??= extractErrorMessage(err);
    }
  }
  snapshot.error = error;
  snapshot.modifiedColumn = undefined;
  return [];
}

/** Whether a record was modified after the save that created it: by whom matters then. */
function changedOnceCreated(row: Readonly<Record<string, unknown>>): boolean {
  const { created, modified } = lastChangeOf(row);
  return modified > created + SAME_SAVE_MS;
}

/** Every record handed over, a page at a time per object: what a removal stopped before it wrote leaves. */
async function* everyRecordOf(records: RunRecords): AsyncGenerator<ForgeRunObjectRecords> {
  for (const { objectApiName } of records.objects) {
    for await (const ids of records.pages(objectApiName)) {
      if (ids.length > 0) yield { objectApiName, ids: [...ids] };
    }
  }
}

/** A set the target's duplicate rules made, as a removal takes it: with its part, and what it reports. */
type SetOfThePart = PlatformCopy & { part: number } & Pick<DuplicateSetRead, 'names' | 'others'>;

/** `records` without the duplicate record sets `left` names by key, the only records of their object. */
function withoutSets(records: RunRecords, left: ReadonlySet<string>): RunRecords {
  return {
    objects: records.objects.flatMap((object) => {
      if (object.objectApiName !== DUPLICATE_SET_OBJECT) return [object];
      const count = object.count - left.size;
      return count > 0 ? [{ ...object, count }] : [];
    }),
    pages: async function* (objectApiName) {
      for await (const page of records.pages(objectApiName)) {
        yield objectApiName === DUPLICATE_SET_OBJECT
          ? page.filter((id) => !left.has(recordKey(id)))
          : page;
      }
    },
    has: (key) => !left.has(key) && records.has(key),
  };
}

/**
 * The sets the target's duplicate rules made as the parts of the run wrote
 * (`duplicateSetsRead`), each with the part it is read against: the last one
 * it was modified with, a set made with an early part and into which a later
 * one's records were reported being that one's writing; else the one it was
 * made with.
 */
async function setsOfParts(
  org: RemovalOrg,
  records: RunRecords,
  spans: readonly PartSpan[],
  user: string,
): Promise<SetOfThePart[]> {
  const sets = new Map<string, SetOfThePart>();
  const written = writtenIn(spans);
  for (const made of written) {
    const run = {
      has: (key: string) => records.has(key),
      start: made.start,
      end: made.end,
      user,
      unread: stopUnlessSetsRead,
    };
    for (const set of await duplicateSetsRead(org, run)) {
      if (sets.has(set.id)) continue;
      let during = made;
      for (const span of written) {
        const within =
          set.modified >= span.start - TIE_LEAD_MS && set.modified <= span.end + MADE_WITHIN_MS;
        if (within && span.end > during.end) during = span;
      }
      const modified = modifiedOf(set, { end: during.end, user });
      const { end } = spans[during.part];
      sets.set(set.id, {
        id: set.id,
        // Left alone since the call that landed after the part's end, it is
        // as one left alone since that end, which it is read against.
        modified: modified <= during.end ? Math.min(modified, end) : modified,
        part: during.part,
        names: set.names,
        others: set.others,
      });
    }
  }
  return [...sets.values()];
}

/** What {@link platformCopiesOf} tells the platform's copies against. */
interface CopiesReading {
  /** The run's span, by the org's clock. */
  start: number;
  end: number;
  /** The key of the user the run wrote as, where it kept it. */
  user?: string;
  /** The records of the run's other parts, and their objects: see {@link QuoteSyncRun.otherParts}. */
  otherParts?: QuoteSyncRun['otherParts'];
  /** The objects of the plan whose records the user may not delete. */
  undeletable: ReadonlySet<string>;
  /** What the removal read of the run's records, per object. */
  snapshots: ReadonlyMap<string, ObjectSnapshot>;
}

/**
 * The lines the platform copied as the run wrote under a quote it synced
 * (`quoteSyncCopiesOf`), but for those of an object the removal would not
 * send: one the user may not delete, or one whose records it could not read.
 * Those stay, and hold the quote as they did.
 */
async function platformCopiesOf(
  org: RemovalOrg,
  records: RunRecords,
  reading: CopiesReading,
): Promise<PlatformCopies> {
  const objects = new Set(
    records.objects.filter((object) => object.count > 0).map((object) => object.objectApiName),
  );
  if (!objects.has(QUOTE_OBJECT)) return [];
  const quotes: string[] = [];
  for await (const page of records.pages(QUOTE_OBJECT)) quotes.push(...page);
  const copies = await quoteSyncCopiesOf(
    org,
    {
      has: (key) => records.has(key),
      start: reading.start,
      end: reading.end,
      ...(reading.user !== undefined ? { user: reading.user } : {}),
      ...(reading.otherParts ? { otherParts: reading.otherParts } : {}),
    },
    quotes,
    objects,
  );
  const taken: PlatformCopies = [];
  for (const object of copies) {
    const { objectApiName } = object;
    if (reading.undeletable.has(objectApiName)) continue;
    const snapshot = reading.snapshots.get(objectApiName);
    if (snapshot) {
      if (snapshot.error !== undefined || snapshot.modifiedColumn !== 'LastModifiedDate') continue;
    } else if (!(await deletable(org, objectApiName))) continue;
    taken.push(object);
  }
  return taken;
}

/** Whether the describe of an object says the user may delete its records; not described, no, `unread` told why. */
async function deletable(
  org: RemovalOrg,
  objectApiName: string,
  unread?: (err: unknown) => void,
): Promise<boolean> {
  try {
    const described = describedObjectSchema.safeParse(await org.describe(objectApiName));
    return described.success && described.data.deletable !== false;
  } catch (err: unknown) {
    unread?.(err);
    return false;
  }
}

/**
 * `records` with the platform's `copies` after each object's own records, a
 * page of their own, and read into the object's snapshot as the run's records
 * were: in the org, last modified when the read of them said.
 */
async function withCopies(
  records: RunRecords,
  copies: PlatformCopies,
  {
    snapshots,
    objectOfPrefix,
    foundBefore,
  }: {
    snapshots: Map<string, ObjectSnapshot>;
    objectOfPrefix: Map<string, string>;
    foundBefore: ChangesFound;
  },
): Promise<RunRecords> {
  const extra = new Map(copies.map(({ objectApiName, copies: of }) => [objectApiName, of]));
  const keys = new Set(copies.flatMap(({ copies: of }) => of.map((copy) => recordKey(copy.id))));
  const objects = records.objects.map((object) => {
    const of = extra.get(object.objectApiName);
    return of ? { objectApiName: object.objectApiName, count: object.count + of.length } : object;
  });
  for (const [objectApiName, of] of extra) {
    if (!records.objects.some((object) => object.objectApiName === objectApiName)) {
      objects.push({ objectApiName, count: of.length });
    }
    let snapshot = snapshots.get(objectApiName);
    if (!snapshot) {
      snapshot = { ...emptySnapshot(), modifiedColumn: 'LastModifiedDate' };
      snapshots.set(objectApiName, snapshot);
    }
    // Their places come after the object's own records, however many its pages hold.
    let at = 0;
    for await (const page of records.pages(objectApiName)) at += page.length;
    for (const { id, modified, change } of of) {
      const before = change && foundBefore.get(objectApiName)?.get(recordKey(id));
      if (before) (snapshot.before ??= new Map()).set(at, before);
      if (change) (snapshot.changes ??= new PlaceChanges()).set(at, change);
      snapshot.modified.set(at++, modified);
    }
    const prefix = of[0]?.id.slice(0, 3);
    if (prefix !== undefined && !objectOfPrefix.has(prefix)) {
      objectOfPrefix.set(prefix, objectApiName);
    }
  }
  return {
    objects,
    pages: async function* (objectApiName) {
      yield* records.pages(objectApiName);
      const of = extra.get(objectApiName);
      if (of && of.length > 0) yield of.map((copy) => copy.id);
    },
    has: (key) => records.has(key) || keys.has(key),
  };
}

/** The org's clock as a removal starts. */
interface RemovalClock {
  /**
   * When the removal starts, by the org's clock, to the second: the org dates
   * what it writes to the second, so what the removal makes it write within
   * the second it started is dated to that second's start. Infinite when the
   * org did not tell its clock: nothing is then read as the removal's doing.
   */
  start: number;
  /** How far the org's clock runs ahead of this machine's; NaN when untold. */
  aheadMs: number;
}

/** The org's clock, read once, before the removal's first write. */
async function removalClockOf(orgClock: OrgClock): Promise<RemovalClock> {
  const now = await orgClock.now();
  if (now === undefined) return { start: Number.POSITIVE_INFINITY, aheadMs: Number.NaN };
  return { start: secondOf(now), aheadMs: await orgClock.aheadMs() };
}

/**
 * The key of the user the removal runs as. An org that does not say leaves
 * nothing read as the removal's own doing.
 */
async function removalUserOf(org: RemovalOrg): Promise<string | undefined> {
  try {
    const user = await org.userId();
    return typeof user === 'string' && user !== '' ? recordKey(user) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What tells whose the last change of each record was as the run wrote
 * (`changedWhileWriting`): the counts the parts of the run kept as they
 * ended, and what the org says now of the records of those taken.
 *
 * Counts that leave out some of the records tell of no one that they changed
 * nearly all of them: six records a colleague went through, written by the
 * one part that counted, had what he changed of the killed part's 82 read as
 * an automation's. And what an earlier removal left tells nothing: it is what
 * that one kept, and the four cases of thirty a colleague had changed were
 * all of the cases left, which the second removal took. So a part is counted
 * once, by the first removal that reads it, out of all it created: the next
 * ones are told by what that one kept of it, and count the parts no removal
 * had counted. A part one of them could delete nothing of, or taken after the
 * others, was kept whole for the changes of an integration.
 *
 * @param from - The run's user, or what reads it; its earlier removals, with
 *   what each counted, and whether there was none; what its parts counted,
 *   where all are known; its parts not taken, whose own counts tell of the
 *   same org; and whether the removal takes what changed all the same.
 * @returns With what tells them, what was counted now, for the next removal.
 */
async function changesWhileWriting(
  org: RemovalOrg,
  parts: readonly PartRead[],
  spans: readonly PartSpan[],
  copies: PlatformCopies,
  from: {
    runUser: string | undefined;
    runUsers?: ReadonlySet<string>;
    read: () => Promise<string | undefined>;
    removals: readonly ForgeRemovalSpan[];
    untouched: boolean;
    byParts: CountedByParts | undefined;
    alongside: readonly RunPartAlongside[];
    takesChanged: boolean;
    foundBefore: ChangesFound;
  },
): Promise<{ changes: ChangesWhileWriting; counted?: ForgeRemovalCount }> {
  /**
   * Each record of the parts taken with who last modified it, and what the run
   * found changed of it before it wrote to it again; of those `among` holds,
   * once each: what the run found, where its own write is the last.
   */
  const read = function* (among?: readonly PartRead[]): Generator<[LastChange, string, PartSpan]> {
    for (const [n, part] of parts.entries()) {
      if (among && !among.includes(part)) continue;
      const { records, snapshots } = part;
      for (const { objectApiName, count } of records.objects) {
        const { changes, modified, before } = snapshots.get(objectApiName) ?? {};
        if (!changes || !modified) continue;
        for (let place = 0; place < count; place++) {
          const last = changes.at(place, modified.at(place));
          const found = (before?.get(place) ?? []).map((change) => asItWas(last, change));
          const once = byItsCreator(last) ? (found.at(-1) ?? last) : last;
          for (const change of among ? [once] : [last, ...found]) {
            yield [change, objectApiName, spans[n]];
          }
        }
      }
    }
  };
  const nameOf = ({ ofPart }: PartRead): string => ofPart?.part ?? '';
  // One that wrote over records too is not told whole by those it created.
  const countOf = (part: PartRead): string =>
    part.ofPart?.wroteOver ? createdAlone(nameOf(part)) : nameOf(part);
  const earlier = from.removals.flatMap(({ counted }) => (counted ? [counted] : []));
  const told = new Set(earlier.flatMap((count) => count.parts));
  const untold = parts.filter(
    (part) =>
      !told.has(nameOf(part)) &&
      !told.has(countOf(part)) &&
      (from.untouched || part.ofPart?.created !== undefined),
  );
  const now = new LastModifiedCount(from.runUsers);
  for (const { records, ofPart } of untold) {
    const created = new Map(
      records.objects.map(({ objectApiName, count }) => [objectApiName, count]),
    );
    for (const { objectApiName, count } of ofPart?.created ?? []) {
      created.set(objectApiName, Math.max(count, created.get(objectApiName) ?? 0));
    }
    for (const [objectApiName, count] of created) now.records(objectApiName, count);
  }
  for (const [change, objectApiName, span] of read(untold)) {
    now.since(objectApiName, change, span);
  }
  const names = untold.map(countOf);
  const ofParts = [...parts, ...from.alongside].flatMap(({ span }) => span.lastModified ?? []);
  const kept = from.byParts?.lastModified ?? ofParts;
  const created =
    from.byParts?.created ??
    parts.flatMap(({ records }) => records.objects).reduce((sum, { count }) => sum + count, 0);
  const allCounted =
    from.byParts !== undefined || parts.every(({ span }) => span.lastModified !== undefined);
  const changes = new ChangesWhileWriting(
    org,
    [
      { records: kept, whole: allCounted && countedRecords(kept) >= created },
      ...countsTelling(
        [...earlier, { parts: names, lastModified: now.counted }],
        parts.map(nameOf),
      ),
    ],
    from,
  );
  changes.before = from.foundBefore;
  await changes.learn(
    (function* (): Generator<[LastChange, string, Wrote]> {
      yield* read();
      for (const { objectApiName, copies: of } of copies) {
        const before = from.foundBefore.get(objectApiName);
        for (const { id, change } of of) {
          if (!change) continue;
          const found = (before?.get(recordKey(id)) ?? []).map((was) => asItWas(change, was));
          for (const each of [change, ...found]) {
            for (const span of spans) yield [each, objectApiName, span];
          }
        }
      }
      // Who had changed a record a later part wrote under, as it found it.
      for (const [n, { laterParts }] of parts.entries()) {
        for (const { stamped = [], found = [] } of laterParts ?? []) {
          for (const { from: at, by } of stamped) yield [foundChange(at, by), '', spans[n]];
          for (const { objectApiName, changed } of found) {
            for (const { at, by } of changed) yield [foundChange(at, by), objectApiName, spans[n]];
          }
        }
      }
    })(),
  );
  const ofPart = parts.length === 1 ? parts[0].ofPart : undefined;
  if (ofPart?.wroteOver && !told.has(ofPart.part)) {
    const { part, wroteOver } = ofPart;
    const alone = earlier.find((count) => count.parts.includes(createdAlone(part)));
    wroteOver.createdBy(alone?.lastModified ?? now.counted);
    // Everything it wrote is read once someone else shows, for what is kept.
    const shows = (): boolean => {
      for (const [change, objectApiName, span] of read()) {
        if (changes.whose(change, objectApiName, span) === 'someone') return true;
      }
      return false;
    };
    if (!from.takesChanged && shows()) {
      const lastModified = [...(await wroteOver.counted())];
      changes.count(lastModified, true);
      return { changes, counted: { parts: [part], lastModified } };
    }
  }
  const { lastModified } = now.kept;
  return {
    changes,
    ...(lastModified && names.length > 0 && !names.includes('')
      ? { counted: { parts: names, lastModified } }
      : {}),
  };
}

/** A change a later part of the run found on a record, which says neither when nor by whom it was created. */
const foundChange = (at: string, by: string): LastChange => ({
  modifier: by,
  created: Number.NaN,
  modified: epochOf(at),
});

/**
 * The key of the user a run that kept none wrote as, by who created its own
 * records: the first of `objects` some of which the org dates within the span
 * of their part tells it, a page of them read. One dated otherwise was given
 * its source's dates, and may be written as created by anyone. Undefined when
 * they name several users, or none says.
 */
async function creatorOfRecords(
  org: RemovalOrg,
  records: RunRecords,
  objects: readonly string[],
  spanOf: (key: string) => PartSpan,
): Promise<string | undefined> {
  for (const objectApiName of objects) {
    const creators = new Set<string>();
    try {
      for await (const page of records.pages(objectApiName)) {
        const ids = page.slice(0, RECORDS_PER_CALL);
        for (const row of await readRecordsById(
          org,
          objectApiName,
          ['CreatedById', 'CreatedDate'],
          ids,
        )) {
          if (typeof row.Id !== 'string' || typeof row.CreatedById !== 'string') continue;
          const { start, end } = spanOf(recordKey(row.Id));
          const created = epochOf(row.CreatedDate);
          if (created >= start && created <= end) creators.add(recordKey(row.CreatedById));
        }
        break;
      }
    } catch {
      // Not told by these: the next object's are asked.
    }
    if (creators.size > 0) return creators.size === 1 ? [...creators][0] : undefined;
  }
  return undefined;
}

/**
 * When a removal that wrote ran, for a later one to read what the org
 * created meanwhile as its doing: from its start to the org's time as it
 * ends — this machine's time with the gap measured as it started, give or
 * take {@link CLOCK_LEEWAY_MS} — and as which user. Undefined when the org
 * did not tell its clock or its user: nothing is then read as its doing.
 */
function removalSpanOf(
  clock: RemovalClock,
  user: string | undefined,
): ForgeRemovalSpan | undefined {
  if (user === undefined || !Number.isFinite(clock.start)) return undefined;
  return {
    first: new Date(clock.start).toISOString(),
    last: new Date(Date.now() + clock.aheadMs + CLOCK_LEEWAY_MS).toISOString(),
    userId: user,
  };
}

/** The earlier of two dates, either of which may be NaN for a date not read. */
function earliest(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  return b < a ? b : a;
}

/** The later of two dates, either of which may be NaN for a date not read. */
function latest(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  return b > a ? b : a;
}

/**
 * What is left of the second a date the org gave falls in: the org dates its
 * writes to the second, truncated, so what it made later in that second
 * reads as made at the same time, and cannot be told from it.
 */
const REST_OF_THE_SECOND_MS = 999;

/**
 * The latest date the org gave the run's records from `from` to `to`, both
 * included: when one was created, or last modified. NaN when none falls
 * there. A `CreatedDate` the run copied from the source falls years before;
 * a change made after the run, past `to`.
 */
function lastWriteOf(snapshots: readonly ObjectSnapshot[], from: number, to: number): number {
  let last = Number.NaN;
  for (const snapshot of snapshots) {
    if (snapshot.lastCreated >= from && snapshot.lastCreated <= to) {
      last = latest(last, snapshot.lastCreated);
    }
    last = latest(last, snapshot.modified.latestWithin(from, to));
  }
  return last;
}

/** A span the target dated, as a removal takes it (`RunRemovalOptions`). */
export function spanDatedOf(
  span: ForgeWrittenBetween,
): Required<Pick<RunRemovalOptions, 'runStartedAt' | 'runEndedAt'>> &
  Pick<
    RunRemovalOptions,
    | 'runStoppedAt'
    | 'runRecordedAheadMs'
    | 'landedLate'
    | 'statusesSent'
    | 'updatesSent'
    | 'lastModified'
    | 'changedAsItWrote'
  > {
  return {
    runStartedAt: new Date(span.first),
    runEndedAt: new Date(span.last),
    ...(span.stoppedAt ? { runStoppedAt: new Date(span.stoppedAt) } : {}),
    ...(span.stoppedAheadMs === undefined ? {} : { runRecordedAheadMs: span.stoppedAheadMs }),
    ...(span.landedLate ? { landedLate: span.landedLate } : {}),
    ...(span.statusesSent ? { statusesSent: span.statusesSent } : {}),
    ...(span.updatesSent ? { updatesSent: span.updatesSent } : {}),
    ...(span.lastModified ? { lastModified: span.lastModified } : {}),
    ...(span.changedAsItWrote ? { changedAsItWrote: span.changedAsItWrote } : {}),
  };
}

/** What dates a run the target did not. */
export type UndatedRun = Pick<ForgeRemovalPlan, 'duration' | 'timestamp' | 'changedAsItWrote'>;

/**
 * A run's span as a removal takes it: as the target dated its writes, or,
 * for a run it did not date, how long it took and when it was recorded.
 */
export function runSpanOf(
  span: ForgeWrittenBetween | undefined,
  run: UndatedRun,
): RunPartAlongside['span'] {
  return span
    ? spanDatedOf(span)
    : {
        runDurationMs: run.duration,
        runRecordedAt: new Date(run.timestamp),
        ...(run.changedAsItWrote ? { changedAsItWrote: run.changedAsItWrote } : {}),
      };
}

/**
 * The run's span, in the target's dates: the one given, or, for a run whose
 * dates the org did not give back, read from its records and from when it
 * was recorded.
 *
 * Recorded right after its last write, on this machine's clock, the run is
 * read on the org's with the gap between the two it kept
 * (`runRecordedAheadMs`), or else measured as the removal starts, give or
 * take {@link CLOCK_LEEWAY_MS}: it ended when it was recorded,
 * and began as long before as it took, or with its first record's
 * `CreatedDate` if that came later. Timed from that first record for as long
 * as the run took, the end fell after the run's last write by the whole of
 * its reading of the source, and what someone changed or added in that time
 * went with the run. And a `CreatedDate` alone cannot start it: where the
 * run's user may set audit fields, the clone writes the source's, years
 * before the run.
 *
 * Asked to (`endedByItsWrites`), it ends instead with the latest date the
 * org gave the run's records within that span — when one was created, or
 * last modified — and the rest of that second: see
 * {@link RunRemovalOptions.endedByItsWrites}. The leeway stands where the org
 * gave none.
 *
 * Without that time, or from an org that does not tell its clock, the span
 * runs from the first record's `CreatedDate` for as long as the run took:
 * late rather than early, as the run's first write came after it started.
 *
 * However it is dated, a run that closed a Bulk API job ends no earlier than
 * the job, as the org dated its end (`writtenUntil`), and the rest of that
 * second: see {@link RunRemovalOptions.writtenUntil}.
 *
 * @param orgAheadMs - How far the org's clock runs ahead of this machine's.
 */
function runSpan(
  options: Pick<
    RunRemovalOptions,
    | 'runStartedAt'
    | 'runEndedAt'
    | 'runStoppedAt'
    | 'landedLate'
    | 'runDurationMs'
    | 'runRecordedAt'
    | 'runRecordedAheadMs'
    | 'endedByItsWrites'
    | 'writtenUntil'
    | 'writingPauses'
    | 'createdUntil'
  >,
  snapshots: Iterable<ObjectSnapshot>,
  orgAheadMs: number,
): Pick<PartSpan, 'start' | 'end' | 'stoppedAt' | 'late' | 'pauses' | 'createdUntil'> {
  const span = spanOfItsDates(options, snapshots, orgAheadMs);
  const until = (options.writtenUntil?.getTime() ?? Number.NaN) + REST_OF_THE_SECOND_MS;
  if (Number.isFinite(span.end) && until > span.end) span.end = until;
  const stoppedAt =
    (options.runStoppedAt?.getTime() ?? Number.NaN) + (options.runRecordedAheadMs ?? orgAheadMs);
  const after = stoppedAt + LATE_BY_MS;
  const pauses = options.writingPauses?.(orgAheadMs) ?? [];
  return {
    ...span,
    ...(pauses.length > 0 ? { pauses } : {}),
    ...(options.createdUntil ? { createdUntil: options.createdUntil(orgAheadMs) } : {}),
    ...(stoppedAt < span.end ? { stoppedAt } : {}),
    ...(options.landedLate && after < span.end
      ? { late: { after, start: span.start, objects: options.landedLate } }
      : {}),
  };
}

/**
 * What the parts of the run a removal takes filled of relations it did not
 * make, and what those after them did (`left`), each with when it may last
 * have written to one, by the org's clock: when it was recorded or stopped,
 * as it goes on to relations once its last record is created.
 *
 * @param runEnd - When the run's records end: of a part that says no date.
 */
function relationsFilledRead(
  options: Pick<RunRemovalOptions, 'relationsFilled' | 'laterParts' | 'runRecordedAheadMs'>,
  runEnd: number,
  orgAheadMs: number,
): FilledByAPart[] {
  const read = (filled: RelationsFilled, partAheadMs = orgAheadMs): FilledByAPart => ({
    relations: filled.relations,
    end: filled.recordedAt
      ? filled.recordedAt.getTime() + (filled.recordedAheadMs ?? partAheadMs) + CLOCK_LEEWAY_MS
      : runEnd,
  });
  return [
    ...(options.relationsFilled ?? []).map((filled) => read(filled, options.runRecordedAheadMs)),
    ...(options.laterParts ?? []).flatMap(({ relationsFilled, span }) =>
      relationsFilled
        ? [{ ...read(relationsFilled, span.runRecordedAheadMs), left: true as const }]
        : [],
    ),
  ];
}

/** {@link runSpan}, as the dates the run was given, or its records and its record, tell it. */
function spanOfItsDates(
  options: Pick<
    RunRemovalOptions,
    | 'runStartedAt'
    | 'runEndedAt'
    | 'runDurationMs'
    | 'runRecordedAt'
    | 'runRecordedAheadMs'
    | 'endedByItsWrites'
  >,
  snapshots: Iterable<ObjectSnapshot>,
  orgAheadMs: number,
): { start: number; end: number } {
  const read = [...snapshots];
  let firstCreated = Number.NaN;
  for (const snapshot of read) firstCreated = earliest(firstCreated, snapshot.firstCreated);
  const duration = options.runDurationMs ?? 0;
  const recordedOnOrg =
    (options.runRecordedAt?.getTime() ?? Number.NaN) + (options.runRecordedAheadMs ?? orgAheadMs);
  if (options.runEndedAt === undefined && Number.isFinite(recordedOnOrg)) {
    const began = recordedOnOrg - duration - CLOCK_LEEWAY_MS;
    const recordedEnd = recordedOnOrg + CLOCK_LEEWAY_MS;
    const lastWrite =
      options.endedByItsWrites === true ? lastWriteOf(read, began, recordedEnd) : Number.NaN;
    return {
      start: options.runStartedAt?.getTime() ?? (firstCreated > began ? firstCreated : began),
      end: Number.isFinite(lastWrite)
        ? Math.min(lastWrite + REST_OF_THE_SECOND_MS, recordedEnd)
        : recordedEnd,
    };
  }
  const start = options.runStartedAt?.getTime() ?? firstCreated;
  const end = options.runEndedAt?.getTime() ?? start + duration;
  return { start, end };
}

/** What the dependents check knows of the removal under way. */
interface DependentsContext {
  /** Keys of every record the run created. */
  runRecords: RecordKeys;
  /** Keys of the run's records whose object has been through the removal. */
  reached: RecordKeys;
  /** Whether a run record not reached yet is one the removal will keep. */
  stays: (key: string) => boolean;
  /**
   * When the run wrote, on the org's clock: once, or once per part taken of a
   * run cut and taken up, then each call that landed after the part that sent
   * it had ended.
   */
  spans: readonly PartSpan[];
  /** Of {@link spans}, the one of the part that wrote a record of the run, by its key. */
  partOf: (key: string) => number;
  /**
   * When this removal started, by the org's clock: what its user created
   * after it is its own doing. Infinite when the org did not tell.
   */
  removalStart: number;
  /** The key of the user the removal runs as; undefined when the org did not tell. */
  removalUser: string | undefined;
  /**
   * When earlier removals of the run ran, by the org's clock, and the key of
   * the user each ran as: what that user created meanwhile was their doing.
   */
  earlierRemovals: ReadonlyArray<{ start: number; end: number; user: string }>;
  /** Whether what changed since the run, and what was added since, goes too. */
  includeChanged: boolean;
  /** As {@link RunRemovalOptions.goesWithParent}. */
  goesWithParent?: RunRemovalOptions['goesWithParent'];
  /** As {@link RunRemovalOptions.goesWithParentReadBelow}. */
  goesWithParentReadBelow?: true;
  /** As {@link RunRemovalOptions.alongAccepted}. */
  alongAccepted?: true;
  /** As {@link RunRemovalOptions.alongToDraft}. */
  alongToDraft?: RunRecords;
  /**
   * The key of the user the run wrote as, where the run kept it; absent, the
   * creator of the run's record a dependent hangs from stands for it.
   */
  runUser?: string;
  /**
   * Reads that user from the run's own records, where the run kept none
   * ({@link creatorOfRecords}): asked once something was made under one of
   * them as it wrote. Undefined where they do not tell it either.
   */
  runUserRead?: () => Promise<string | undefined>;
  /** Tells whose the last change of a record was as the run wrote: see {@link RunRemovalOptions.readWhoChanged}. */
  changes?: ChangesWhileWriting;
  /** Keys of what a granted sweep found made for the run: see {@link RunRemovalOptions.automationMade}. */
  automationMade?: Pick<ReadonlySet<string>, 'has'>;
  /** Of those, the ones a record of the run hangs from: see {@link SweptRecords.overRunRecords}. */
  sweptOverRunRecords?: Pick<ReadonlySet<string>, 'has'>;
  /** The date the sweep read of each: see {@link SweptRecords.dated}. */
  sweptDated?: SweptRecords['dated'];
  /**
   * Keys of the records the run's other parts created, left in the org: see
   * {@link RunRemovalOptions.otherParts}. One under a record of this part is
   * the run's own, which its part's removal takes, never what the
   * target's automation made for the run, which a sweep takes: a sweep
   * leaves what the run's id map holds.
   */
  otherPartRecords?: RecordKeys;
  /** The objects of {@link otherPartRecords}. */
  otherPartObjects?: ReadonlySet<string>;
  /** Each of those parts, its records with when it wrote. */
  otherPartSpans?: ReadonlyArray<{ records: RecordKeys; span: PartSpan }>;
  /** Given in a preview, which reads before anything is deleted or set to Draft. */
  preview?: PreviewedRemoval;
  /** Whether the removal, or its preview, was stopped: what hangs from its records is read no further. */
  stopped?: () => boolean;
  /**
   * The keys of the records that stay in place and hold nothing back: see
   * {@link RunRemovalOptions.keptInPlace}. A preview adds to them each record
   * of the run that stays with one, before it reads what that one hangs from.
   */
  inPlace?: ReadonlySet<string>;
  /** By the key of each record, the date a removal before this one, or a reload, left on it: `removalStamps`. */
  stampedBefore?: ReadonlyMap<string, number>;
  /** Given in a preview alone: see {@link RunRemovalOptions.givenBackFirst}. */
  givenBackFirst?: RunRemovalOptions['givenBackFirst'];
}

/** What a removal has done by the time it reads what a preview reads before its first write. */
interface PreviewedRemoval {
  /**
   * The keys of the records past Draft that lock no row under them once the
   * removal deletes, as it set them to Draft or takes them as they stand
   * ({@link unlockedByTheRemoval}).
   */
  unlocking: Set<string>;
  /**
   * The keys of the rows another part of the run wrote under those, which go
   * with them: what else they hang from, a price under an order's item, is
   * held by them at its turn, and goes once they went.
   */
  withLocking: Set<string>;
  /** The keys of what goes along with the records of an object before, which its delete takes. */
  along: Set<string>;
}

/**
 * The keys of `ids` as they stand each time one is asked about: a granted
 * sweep fills its set (`SweepParts.automationMade`) once the removal has read
 * the run's records, after the dependents check was made. Copied when the
 * check was made, the set was still empty, and a child the sweep took held
 * its parent back all the same.
 */
function keysAsAsked(ids: ReadonlySet<string>): Pick<ReadonlySet<string>, 'has'> {
  let keys = new Set<string>();
  let read = -1;
  return {
    has: (key) => {
      if (ids.size !== read) {
        keys = new Set([...ids].map(recordKey));
        read = ids.size;
      }
      return keys.has(key);
    },
  };
}

/** What a removal is told of the records a granted sweep takes: see {@link RunRemovalOptions.automationMade}. */
function sweptKeys(
  swept: SweptRecords | undefined,
): Pick<DependentsContext, 'automationMade' | 'sweptOverRunRecords' | 'sweptDated'> {
  if (!swept) return {};
  return {
    automationMade: keysAsAsked(swept),
    ...(swept.overRunRecords ? { sweptOverRunRecords: keysAsAsked(swept.overRunRecords) } : {}),
    ...(swept.dated ? { sweptDated: swept.dated } : {}),
  };
}

/** What a sweep reads below the records it takes against: see {@link sweptHeldCheck}. */
export interface SweptReading {
  /** The run's first write, less a sweep's lead, on the org's clock, epoch milliseconds. */
  runStart: number;
  /** The run's last write, on the org's clock, epoch milliseconds: what came later stays. */
  runEnd: number;
  /**
   * The records the run created, by key: the run's own, which its removal
   * takes. Not what it linked to or matched, which were the target's before
   * it, and stay.
   */
  runRecords: RecordKeys;
  /**
   * The ids of what the sweep takes, as they stand: one among them hanging
   * from another goes with it. One held is let go of before its parent is
   * read, children first.
   */
  taken: ReadonlySet<string>;
  /** The records it leaves whatever is asked, by key: they stay, whenever they were made. */
  leaves?: RecordKeys;
  /** As {@link RunRemovalOptions.removalSpans}. */
  removalSpans?: readonly ForgeRemovalSpan[];
  /** As {@link RunRemovalOptions.includeChanged}. */
  includeChanged: boolean;
  /** The user the run wrote as, by Salesforce id. */
  runUserId?: string;
  /** As {@link DependentsContext.changes}. */
  changes?: ChangesWhileWriting;
}

/**
 * The check a sweep reads below the records it is about to take with, as a
 * removal reads what goes along with the run's (`DependentsCheck.heldBelow`):
 * of `ids`, records of one object, those a record that stays hangs from —
 * made by hand since, older and moved under one, changed since unless the
 * request includes it, or one the sweep does not take — with the objects of
 * what holds them, and apart those the org would not say all of, with why; read
 * down as far as a removal reads. Each describe and
 * the dates each object keeps are read once per check.
 *
 * What a sweep takes went in cascade with what it hung from: a contact the
 * target's automation made under an account of the run went with the
 * account, the sweep having let it go along, and a campaign member someone
 * added to that contact since went with it, unread. A record of another
 * part of the run under one, written after this part, stays: deleting what it
 * hangs from would take it along with the part removed.
 */
export function sweptHeldCheck(
  org: ReadsOrg,
  reading: SweptReading,
): (
  objectApiName: string,
  ids: readonly string[],
) => Promise<{ held: Set<string>; unread: Set<string>; holders: string[]; reason?: string }> {
  const { runRecords, leaves } = reading;
  const left = (key: string): boolean => leaves?.has(key) === true;
  const check = new DependentsCheck(org, {
    runRecords: leaves ? { has: (key) => runRecords.has(key) || left(key) } : runRecords,
    reached: { has: () => false },
    stays: left,
    spans: [{ start: reading.runStart, end: reading.runEnd }],
    partOf: () => 0,
    // Before the removal: nothing yet is a removal's doing but an earlier one's.
    removalStart: Number.POSITIVE_INFINITY,
    removalUser: undefined,
    earlierRemovals: (reading.removalSpans ?? []).map((span) => ({
      start: epochOf(span.first),
      end: epochOf(span.last),
      user: recordKey(span.userId),
    })),
    includeChanged: reading.includeChanged,
    automationMade: keysAsAsked(reading.taken),
    ...(reading.runUserId ? { runUser: recordKey(reading.runUserId) } : {}),
    ...(reading.changes ? { changes: reading.changes } : {}),
  });
  return async (objectApiName, ids) => {
    // Read as what goes along with a record of the run is read: for what
    // stays under it alone.
    const verdict = await check.heldAmong(objectApiName, ids, 1);
    return {
      held: verdict.held,
      unread: verdict.unread,
      holders: [...verdict.holders, ...(verdict.contactChanged.size > 0 ? [CONTACT] : [])],
      ...(verdict.reason !== undefined ? { reason: verdict.reason } : {}),
    };
  };
}

/** What {@link DependentsCheck.heldAmong} found for some records of one object. */
interface HeldVerdict {
  /** Keys of the records that records staying in the org depend on. */
  held: Set<string>;
  /** The objects whose staying records hold them, by API name. */
  holders: Set<string>;
  /** Of `held`, the keys of those held by something other than what the automation likely made. */
  otherwise: Set<string>;
  /**
   * Of `held`, by key, the keys of the removal's own records that hold them:
   * kept or refused, which only the end of the removal tells.
   */
  byRun: Map<string, Set<string>>;
  /**
   * Of `held`, the keys of the person accounts whose own contact was changed
   * since, and not with its account: that contact is the account itself, no
   * record under it, and the account is counted changed since.
   */
  contactChanged: Set<string>;
  /**
   * The records that stay under those read and may be what the target's
   * automation made for the run, as their own rows tell: read below what the
   * automation made, for who made each (`automationHeldBelow`).
   */
  mayBeAutomation: AutomationHolder[];
  /**
   * Of `held`, by key, those held by nothing but records the target's
   * automation likely made for the run — created as its user, under the
   * record, within a sweep's `made` of it — with those records' objects.
   */
  byAutomation: Map<string, Set<string>>;
  /**
   * Of `byAutomation`, the keys of those one of whose holders was created
   * after the run's last write, as the org dated it.
   */
  automationAfter: Set<string>;
  /**
   * Of `byAutomation`, the keys of those every holder of which hangs from
   * them through a relationship the org deletes along: a sweep lets those go
   * with them, rather than delete them first.
   */
  automationAlong: Set<string>;
  /**
   * By the key of a record about to go, the records not the run's that the
   * org would take along with it only because the request includes what was
   * added or changed since the run: each by its key, with its object.
   */
  along: Map<string, Map<string, string>>;
  /**
   * By the key of a record about to go, the records the run did not write
   * that came with its records — made by the platform or the target's
   * automation as it wrote, and unchanged since — that the org would take
   * along with it, as far down as what goes along was read: each by its key,
   * with its object. Not the run's, another part's, what a sweep takes, nor
   * what the removal is told goes with its parent: those are named where
   * they are counted. Nor what the platform adds to a record of the run, or
   * a person account's own contact: that record's own, it goes unnamed.
   */
  cameAlong: Map<string, Map<string, string>>;
  /**
   * By the key of a record about to go, the records another part of the run
   * wrote that it locks, and that go with it: each by its key, with its
   * object. See {@link DependentsCheck.lockedInItsPart}.
   */
  ofOtherParts: Map<string, Map<string, string>>;
  /** Relationships the org deletes along that could not be read by the record, by child object. */
  unchecked: Set<string>;
  /** The keys of the records that stay with one kept in place (`DependentsContext.inPlace`). */
  inPlace: Set<string>;
  /** Of `held`, the keys of those kept as what hangs from them was not read to its end. */
  unread: Set<string>;
  /**
   * Why the object's relationships could not be read at all, every record
   * then held; or why what hangs from some was not read to its end, those
   * then held. Of what goes along with a record of the removal, a sentence
   * that names it.
   */
  reason?: string;
}

/**
 * A relationship read for the records that hang from a record: whether the
 * org refuses the record's delete over one of them, rather than take it along.
 */
interface DependentRelationship {
  childSObject: string;
  field: string;
  restricted: boolean;
  /**
   * The contacts of accounts, in an org with person accounts: a person
   * account's own contact is read as such, and goes with its account.
   */
  personContacts?: true;
}

/** The person account's flag, on an account and on its contact, in an org that has them. */
const PERSON_ACCOUNT_FLAG = 'IsPersonAccount';

/** When a contact's account was last changed, as the contact's own read says it. */
const ACCOUNT_DATED = 'Account.LastModifiedDate';

/**
 * A record that stays under one of the run's that may be what the target's
 * automation made for the run, until the record it hangs from is read: see
 * {@link DependentsCheck.byAutomationOnly}.
 */
interface AutomationHolder {
  /** The record of the run it holds, by its id. */
  parent: string;
  /** Its own id: what stays under it is read too (`automationHeldBelow`). */
  id: string;
  /** Its object. */
  object: string;
  /** When it was created, by the org's clock. */
  created: number;
  /** The key of who created it. */
  creator: string;
  /**
   * Whether it hangs from that record through a relationship the org deletes
   * along: a sweep that takes it lets it go with that record. Otherwise it
   * restricts that record's delete, and a sweep deletes it first.
   */
  along: boolean;
}

/** What {@link DependentsCheck.stays} says of why a record goes, when asked. */
interface StaysAsked {
  /** It goes only as the request includes what was added or changed since the run. */
  onlyIncluded: boolean;
  /** It goes as what a removal of the run made while it went. */
  byRemoval?: true;
}

/**
 * A record that goes along with one about to go and is not the run's, read
 * for what stays under it in turn ({@link DependentsCheck.heldBelow}).
 */
interface GoingAlong {
  /** The key of the record it goes with. */
  parent: string;
  /** Its id. */
  id: string;
  /**
   * Whether it came with the run's records — made as the run wrote, by the
   * platform or the target's automation, and unchanged since — rather than
   * with the removal itself, as the request includes what was added or
   * changed since the run, or as the removal is told it goes with its parent:
   * named apart once it went ({@link HeldVerdict.cameAlong}).
   */
  came: boolean;
  /** Another part of the run wrote it: named so once it went ({@link HeldVerdict.ofOtherParts}). */
  ofOtherPart?: true;
  /** The person account's own contact: what stays under it holds the account, never it. */
  own?: true;
}

/** What one read of a relationship found under some records: see `DependentsCheck.holdingIn`. */
interface DependentsHolding {
  holding: Set<string>;
  /** Of what holds them, the removal's own records: see {@link HeldVerdict.byRun}. */
  byRun: Array<{ parent: string; holder: string }>;
  automation: AutomationHolder[];
  along: Array<{ parent: string; key: string }>;
  goes: GoingAlong[];
  /** The keys of the records that stay with one kept in place. */
  inPlace: string[];
  /** See {@link HeldVerdict.contactChanged}. */
  contactChanged: string[];
  unchecked: boolean;
  /** Records whose dependents the org did not give to the end, by key, and why: kept, held by none known. */
  unread?: { keys: string[]; reason: string };
}

/** A file attached to a record: its document's key, and its title or its id. */
interface AttachedFile {
  key: string;
  name: string;
}

/**
 * Products per read of their prices: a product may have a price in every
 * book, currency and selling model, and a read that fills
 * {@link DEPENDENTS_READ_LIMIT} may hold more than it read.
 */
const PRODUCTS_PER_PRICE_READ = 50;

/** A row's values for `fields`, as one key: the rows that agree on each share it. */
function valuesKey(row: Record<string, unknown>, fields: readonly string[]): string {
  return JSON.stringify(fields.map((field) => row[field] ?? null));
}

/**
 * Finds, among records about to be deleted, the ones records that stay in the
 * org hang from: the children the org would delete along with them, and the
 * records that would have it refuse their delete.
 */
class DependentsCheck {
  private worked?: Promise<ReadonlyMap<string, string>>;
  /** Each lifecycle's statuses, read once per removal. */
  private readonly statuses = new Map<string, Promise<StatusCategories | undefined>>();
  /**
   * The key of each row the platform locks under a record past Draft, and the
   * key of that record: the row stays because the record does, and does not
   * hold it.
   */
  private readonly lockedUnder = new Map<string, string>();
  /**
   * The keys of the removal's own records found past Draft, whose status
   * locks the rows under them: kept, as those it takes are drafts by the time
   * what hangs from them is read again.
   */
  private readonly foundPastDraft = new Set<string>();
  /**
   * Per record read, by its key, the documents of the files attached to it
   * that the run did not create.
   */
  private readonly files = new Map<string, Set<string>>();
  /**
   * Per dependent object, the first of {@link DEPENDENT_DATE_COLUMNS} it may
   * keep: the ones before it named a column it does not have.
   */
  private readonly datesKept = new Map<string, number>();
  /** The dependent objects the org refused the counts of ({@link PlatformAdded.counts}). */
  private readonly uncounted = new Set<string>();
  /**
   * Per dependent object, its lookups to the objects of the run's other
   * parts that the org deletes along: read once, from those objects'
   * describes ({@link ofOtherParts}).
   */
  private readonly cascadeEnds = new Map<string, Promise<string[]>>();
  /** Whether the org keeps relations between contacts and accounts, as an account's describe lists them. */
  private relatesContacts = false;
  /** By the key of an account read, the ids of the contacts read under it that go along with it. */
  private readonly contactsUnder = new Map<string, Set<string>>();
  /** Keys of the users {@link readWhoAdded} asked the org about. */
  private readonly creatorsRead = new Set<string>();
  /** Of those, someone else than the run's user, and not one the platform works as. */
  private readonly someoneElse = new Set<string>();
  /**
   * Of a run in parts, the record of the run each record read below one goes
   * with, by key: what hangs from it is read against that one's part.
   */
  private readonly goesWith = new Map<string, string>();
  /** The removal's tasks its emails name, which the org deletes with them. */
  readonly emailTasks = new TasksGoneWithEmails();

  constructor(
    private readonly org: ReadsOrg,
    private readonly context: DependentsContext,
  ) {}

  /**
   * The records among `candidates` that a record staying in the org depends
   * on: through a relationship the org deletes along, or one it restricts
   * their delete by; as the rows a record past Draft locks under it; or by a
   * rule of the platform's that no relationship lists.
   *
   * Only the objects a person works with are read — queryable, createable and
   * given a page layout: an object's history, sharing rows and feed are the
   * org's own bookkeeping and go with it. An object that cannot be described
   * keeps every candidate, with the org's reason; a relationship the org
   * deletes along that it does not let be read by the record it depends on is
   * named as not checked.
   *
   * What goes along with a candidate is read in turn, down its own
   * relationships (`heldBelow`): a record staying under it holds it, and so
   * the candidate.
   *
   * @param below - How many levels below the removal's own records the
   *   candidates are: records that go along with them, read for what stays
   *   under them, and for nothing else.
   */
  async heldAmong(
    objectApiName: string,
    candidates: readonly string[],
    below = 0,
  ): Promise<HeldVerdict> {
    const verdict: HeldVerdict = {
      held: new Set(),
      holders: new Set(),
      otherwise: new Set(),
      byRun: new Map(),
      contactChanged: new Set(),
      mayBeAutomation: [],
      byAutomation: new Map(),
      automationAfter: new Set(),
      automationAlong: new Set(),
      along: new Map(),
      cameAlong: new Map(),
      ofOtherParts: new Map(),
      inPlace: new Set(),
      unread: new Set(),
      unchecked: new Set(),
    };
    if (candidates.length === 0) return verdict;
    let relationships: DependentRelationship[];
    try {
      const described = describedObjectSchema.parse(await this.org.describe(objectApiName));
      const worked = await this.workedObjects();
      if (objectApiName === 'Account') {
        this.relatesContacts = (described.childRelationships ?? []).some(
          (r) => r.childSObject === ACCOUNT_CONTACT_RELATION,
        );
      }
      // An account's describe lists the person flag only in an org with person accounts.
      const persons =
        objectApiName === 'Account' &&
        described.fields.some((field) => field.name === PERSON_ACCOUNT_FLAG);
      relationships = (described.childRelationships ?? [])
        .filter(
          (r) =>
            (r.cascadeDelete === true || r.restrictedDelete === true) && worked.has(r.childSObject),
        )
        .map((r) => ({
          childSObject: r.childSObject,
          field: r.field,
          // Flagged both ways, an entitlement keeps its account all the same.
          restricted:
            r.cascadeDelete !== true || alwaysRefused(r.childSObject, r.field, objectApiName),
          ...(persons && r.childSObject === 'Contact' && r.field === 'AccountId'
            ? { personContacts: true as const }
            : {}),
        }));
    } catch (err: unknown) {
      const why = extractErrorMessage(err);
      // Of what would go along with them, said by the object: it is not theirs.
      verdict.reason = below === 0 ? why : dependentsUnsaidWords(objectApiName, why);
      candidates.forEach((id) => this.holdUnread(verdict, recordKey(id)));
      return verdict;
    }

    if (below === 0) await this.readPastDraft(objectApiName, candidates);

    // Past one read's worth of records, a relationship no record of which
    // points anywhere holds none of them: asked once, it is not read for
    // each 200. A contact lists 23 relationships the check reads; a scratch
    // org held records of one of them, and the other 22 were read 60 times
    // each for 12 000 contacts, empty every time.
    const chunks: string[][] = [];
    for (let at = 0; at < candidates.length; at += RECORDS_PER_CALL) {
      chunks.push(candidates.slice(at, at + RECORDS_PER_CALL));
    }
    const pointing =
      chunks.length > 1
        ? await inPool(
            relationships.map((relationship) => () => this.anyPointing(relationship)),
            DEPENDENT_READS_AT_ONCE,
          )
        : relationships.map(() => true);
    const reads = relationships
      .filter((_, at) => pointing[at])
      .flatMap((relationship) =>
        chunks.map((chunk) => async () => ({
          relationship,
          ...(await this.holdingIn(relationship, chunk, objectApiName)),
        })),
      );
    // Read a few at a time, and settled in the order they were asked: the
    // objects holding records are named in the same order however the reads
    // came back.
    const mayBeAutomation = verdict.mayBeAutomation;
    /** By object, what goes along with a candidate that is not the run's: see `heldBelow`. */
    const goingAlong = new Map<string, GoingAlong[]>();
    for (const read of await inPool(reads, DEPENDENT_READS_AT_ONCE)) {
      const { relationship, holding, unchecked, automation, along, goes: going } = read;
      read.inPlace.forEach((key) => verdict.inPlace.add(key));
      for (const key of read.contactChanged) {
        this.hold(verdict, key);
        verdict.contactChanged.add(key);
      }
      if (unchecked) verdict.unchecked.add(relationship.childSObject);
      if (holding.size > 0 || automation.length > 0) {
        verdict.holders.add(relationship.childSObject);
      }
      holding.forEach((key) => this.hold(verdict, key));
      for (const { parent, holder } of read.byRun) this.holdByRun(verdict, parent, holder);
      if (read.unread) {
        for (const key of read.unread.keys) this.holdUnread(verdict, key);
        verdict.reason ??= read.unread.reason;
      }
      for (const holder of automation) verdict.held.add(recordKey(holder.parent));
      mayBeAutomation.push(...automation);
      for (const { parent, key } of along) {
        const goes = verdict.along.get(parent) ?? new Map<string, string>();
        goes.set(key, relationship.childSObject);
        verdict.along.set(parent, goes);
      }
      if (going.length > 0) {
        goingAlong.set(relationship.childSObject, [
          ...(goingAlong.get(relationship.childSObject) ?? []),
          ...going,
        ]);
      }
    }
    await this.heldBelow(goingAlong, verdict, below);
    if (objectApiName === EMAIL_MESSAGE) await this.emailsOfTasksHeld(candidates, verdict);
    // What goes along is read for what stays under it alone: the rules below
    // are the removal's own records'.
    if (below > 0) return verdict;
    await this.lockedPastDraft(objectApiName, candidates, verdict);
    if (isPricebookEntry(objectApiName)) await this.standardPricesHeld(candidates, verdict);
    if (objectApiName === SELLING_MODEL_OPTION_OBJECT) {
      await this.sellingModelOptionsHeld(candidates, verdict);
    }
    // A rewind's plan read below what it deletes already, and its estimate
    // prices the reads its removal sends: see `alongAccepted`.
    if (this.context.alongAccepted !== true) {
      await this.automationHeldBelow(mayBeAutomation, verdict);
    }
    const byAutomation = await this.byAutomationOnly(
      objectApiName,
      mayBeAutomation,
      verdict.otherwise,
    );
    verdict.byAutomation = byAutomation.objects;
    verdict.automationAfter = byAutomation.after;
    verdict.automationAlong = byAutomation.along;
    return verdict;
  }

  /**
   * Whether the org may refuse records of `objectApiName` for the relations of
   * their contacts, and the removal deletes them: accounts, in an org that
   * keeps such relations, once {@link heldAmong} read some. Not once what goes
   * along was accepted before (`alongAccepted`): a rewind's plan deletes those
   * relations itself, and says which Undo could not bring back.
   */
  relatesContactsOf(objectApiName: string): boolean {
    return objectApiName === ACCOUNT && this.relatesContacts && this.context.alongAccepted !== true;
  }

  /**
   * The ids of the contacts the removal does not send that go along with the
   * accounts `ids`, as {@link heldAmong} read them: the relations of those to
   * other accounts may have the org refuse the accounts.
   */
  contactsAlong(ids: readonly string[]): string[] {
    return ids
      .flatMap((id) => [...(this.contactsUnder.get(recordKey(id)) ?? [])])
      .filter((contact) => !this.removes(contact));
  }

  /** Whether the record `id` is one of those the removal was handed. */
  removes(id: string): boolean {
    return this.context.runRecords.has(recordKey(id));
  }

  /** When the part of the run wrote that `parent`, or the record of the run it goes with, is of. */
  private spanUnder(parent: string): PartSpan {
    const { spans, partOf } = this.context;
    const key = recordKey(parent);
    return spans[spans.length === 1 ? 0 : partOf(this.goesWith.get(key) ?? key)];
  }

  /** When the run wrote what hangs from its records: as the part of `span` did, or a later one that linked to it. */
  private writingWith(row: Readonly<Record<string, unknown>>, span: PartSpan): Wrote {
    const { end, linkedLater } = span;
    const linked = typeof row.Id === 'string' ? linkedLater?.get(recordKey(row.Id)) : undefined;
    return wroteUntil(span, Math.max(end, linked?.end ?? end));
  }

  /** Whether someone else than the run's user changed a record that hangs from one of the run as it wrote. */
  private theirs(row: Readonly<Record<string, unknown>>, object: string, span: PartSpan): boolean {
    const wrote = this.writingWith(row, span);
    return this.context.changes?.whose(this.changeOf(row, object), object, wrote) === 'someone';
  }

  /**
   * The last change of a record that hangs from one of the run: as the run
   * found it before it gave the record the platform made with its own what
   * the source's held, where the run alone wrote to it since.
   */
  private changeOf(row: Readonly<Record<string, unknown>>, object: string): LastChange {
    const last = lastChangeOf(row);
    if (typeof row.Id !== 'string' || !byItsCreator(last)) return last;
    const found = this.context.changes?.before.get(object)?.get(recordKey(row.Id))?.at(-1);
    return found ? asItWas(last, found) : last;
  }

  /** Whether the removal is told the record goes with its parent: see {@link RunRemovalOptions.goesWithParent}. */
  private toldToGo(
    row: Readonly<Record<string, unknown>>,
    object: string,
    span: PartSpan,
  ): boolean {
    const { goesWithParent } = this.context;
    return goesWithParent?.(row, span.end, this.theirs(row, object, span)) === true;
  }

  /** Note that the record `id` goes with `parent`, before what hangs from it is read. */
  private noteGoesWith(id: string, parent: string): void {
    const [key, with_] = [recordKey(id), recordKey(parent)];
    if (this.context.spans.length === 1 || this.goesWith.has(key)) return;
    this.goesWith.set(key, this.goesWith.get(with_) ?? with_);
  }

  /**
   * Hold a record for something other than what the target's automation likely
   * made: a record that stays, whatever else could not be read of it.
   */
  private hold(verdict: HeldVerdict, key: string): void {
    verdict.held.add(key);
    verdict.otherwise.add(key);
    verdict.unread.delete(key);
  }

  /** Hold a record for `holder`, which stays: noted by its key when it is one of the removal's own. */
  private holdByRun(verdict: HeldVerdict, key: string, holder: string): void {
    this.hold(verdict, key);
    if (!this.context.runRecords.has(holder)) return;
    const holders = verdict.byRun.get(key);
    if (holders) holders.add(holder);
    else verdict.byRun.set(key, new Set([holder]));
  }

  /** Hold a record as what hangs from it was not read to its end, unless a record that stays holds it. */
  private holdUnread(verdict: HeldVerdict, key: string): void {
    if (verdict.otherwise.has(key)) return;
    this.hold(verdict, key);
    verdict.unread.add(key);
  }

  /**
   * Hold the candidates under which a record that goes along with them — not
   * the run's, come with it — holds in turn a record that stays: the org
   * would delete that one too, a level further down. Read as the candidates
   * were, by the same dates, each object's records once, down to
   * {@link CASCADE_LEVELS_READ} levels; past them, or where they could not be
   * read, what goes along is kept. Held so, a candidate is named for the
   * objects of both: the one going along, and the one that stays under it.
   * What the request takes along a level down only as it includes what was
   * added or changed since the run is named with the candidate's own, and so
   * is what came with the run's records, at any level read (`cameAlong`).
   *
   * Read one level down only, a contact the target's automation made under
   * an account a load wrote went with the account, as it came with the load,
   * and a campaign member someone added to that contact since went with the
   * contact, unsaid: a Frozen reload's purge, refused for a contact made by
   * hand under the account, went through for this one and said success.
   */
  private async heldBelow(
    goingAlong: ReadonlyMap<string, readonly GoingAlong[]>,
    verdict: HeldVerdict,
    below: number,
  ): Promise<void> {
    /** Add `taken`, of `object`, to what goes along with `parent` in `named`. */
    const named = (
      by: Map<string, Map<string, string>>,
      parent: string,
      taken: string,
      object: string,
    ): void => {
      const goes = by.get(parent) ?? new Map<string, string>();
      goes.set(taken, object);
      by.set(parent, goes);
    };
    for (const [objectApiName, going] of goingAlong) {
      const ids = [...new Set(going.map((record) => record.id))];
      for (const { id, parent } of going) this.noteGoesWith(id, parent);
      const under =
        below + 1 < CASCADE_LEVELS_READ
          ? await this.heldAmong(objectApiName, ids, below + 1)
          : undefined;
      for (const { parent, id, came, ofOtherPart, own } of going) {
        const key = recordKey(id);
        if (under?.unread.has(key)) {
          this.holdUnread(verdict, parent);
          verdict.reason ??= under.reason;
          continue;
        }
        if (!under || under.held.has(key)) {
          this.hold(verdict, parent);
          for (const holder of under?.byRun.get(key) ?? []) this.holdByRun(verdict, parent, holder);
          if (!own || !under || under.holders.size === 0) verdict.holders.add(objectApiName);
          under?.holders.forEach((holder) => verdict.holders.add(holder));
          continue;
        }
        // Gone along, unsaid: a contact the target's automation made with an
        // account of a load went with the account, and the removal said
        // "Contact: 4 deleted of 4", the load's own four.
        if (came) named(verdict.cameAlong, parent, key, objectApiName);
        if (ofOtherPart) named(verdict.ofOtherParts, parent, key, objectApiName);
        for (const [taken, object] of under.along.get(key) ?? []) {
          named(verdict.along, parent, taken, object);
        }
        for (const [taken, object] of under.cameAlong.get(key) ?? []) {
          named(verdict.cameAlong, parent, taken, object);
        }
      }
      under?.unchecked.forEach((name) => verdict.unchecked.add(name));
    }
  }

  /**
   * Hold, as any record that stays holds them, the candidates under which a
   * record the target's automation likely made holds in turn a record that
   * stays — added by hand since, older and moved under it, changed since —
   * read as what goes along is read (`heldBelow`): a sweep keeps such a
   * record (`sweptHeldCheck`), and the candidate stays with it. Said held by
   * the automation, the removal would answer that `--sweep` takes it, which
   * the sweep then keeps. What else the automation made under it holds
   * nothing here: a sweep takes that too. What someone other than the one
   * who made the record made under it holds it, though: with no user the run
   * kept, what stays under a record of the run within the minute passes for
   * the automation's whoever made it (`mayBeAutomation`), and a colleague's
   * note made by hand under the automation's task passed for more of its
   * work. In doubt, it stays, and is named.
   */
  private async automationHeldBelow(
    holders: readonly AutomationHolder[],
    verdict: HeldVerdict,
  ): Promise<void> {
    const byObject = new Map<string, AutomationHolder[]>();
    for (const holder of holders) {
      if (verdict.otherwise.has(recordKey(holder.parent))) continue;
      byObject.set(holder.object, [...(byObject.get(holder.object) ?? []), holder]);
    }
    for (const [objectApiName, held] of byObject) {
      for (const { id, parent } of held) this.noteGoesWith(id, parent);
      const under = await this.heldAmong(objectApiName, [...new Set(held.map((h) => h.id))], 1);
      for (const holder of held) {
        const key = recordKey(holder.id);
        const byAnother = under.mayBeAutomation.some(
          (below) => recordKey(below.parent) === key && below.creator !== holder.creator,
        );
        if (!under.otherwise.has(key) && !byAnother) continue;
        this.hold(verdict, recordKey(holder.parent));
        for (const own of under.byRun.get(key) ?? []) {
          this.holdByRun(verdict, recordKey(holder.parent), own);
        }
        under.holders.forEach((name) => verdict.holders.add(name));
      }
      under.unchecked.forEach((name) => verdict.unchecked.add(name));
    }
  }

  /**
   * Of the records `holders` hold, those nothing else holds — not in
   * `otherwise` — and every one of whose holders the target's automation
   * likely made for the run: created as the run's user — the one it kept, or
   * else the one who created the record it holds — from
   * {@link TIE_LEAD_MS} before that record to {@link MADE_WITHIN_MS} after
   * it, a sweep's `made`: the sweep's own bounds, so that what is counted held
   * by the automation is what a sweep takes. A sweep takes those first, and
   * the record they hold goes then; one past that minute a sweep takes only
   * when asked, and is not counted. The records held are read for when they were created and by
   * whom, only when some holder may be the automation's; a read that fails
   * counts none.
   *
   * Of those, the ones a holder of which came after the run's last write are
   * said apart: a sweep takes them too, within its minute, but what came then
   * is the automation run late, or a person working as the run's user. Live,
   * the removal of a cut part's summary said a contact role made by hand five
   * seconds after the part's last write was created "during the run".
   *
   * Of those, the ones every holder of which hangs from them through a
   * relationship the org deletes along are said apart too: a sweep does not
   * delete those first, it lets them go with the record they hold. Live, a
   * removal said "--sweep takes them first" of a contact role made by hand
   * under the run's contact; the sweep left it to go with the contact, and
   * found it gone.
   *
   * @returns The objects of their holders, by the key of each record held,
   *   the keys of those held by a record created after the run's end, and
   *   the keys of those held only by records that go along with them.
   */
  private async byAutomationOnly(
    objectApiName: string,
    holders: readonly AutomationHolder[],
    otherwise: ReadonlySet<string>,
  ): Promise<{ objects: Map<string, Set<string>>; after: Set<string>; along: Set<string> }> {
    const byAutomation = new Map<string, Set<string>>();
    const after = new Set<string>();
    const pending = holders.filter((holder) => !otherwise.has(recordKey(holder.parent)));
    if (pending.length === 0) return { objects: byAutomation, after, along: new Set() };
    let anchors: Map<string, Record<string, unknown>>;
    try {
      const rows = await readRecordsById(
        this.org,
        objectApiName,
        ['CreatedDate', 'CreatedById'],
        [...new Set(pending.map((holder) => holder.parent))],
      );
      anchors = new Map(
        rows.flatMap((row) => (typeof row.Id === 'string' ? [[recordKey(row.Id), row]] : [])),
      );
    } catch {
      return { objects: byAutomation, after, along: new Set() };
    }
    /** Keys of the records one of whose holders is not the automation's after all. */
    const notOnly = new Set<string>();
    /** Keys of the records one of whose holders restricts their delete. */
    const notAlong = new Set<string>();
    for (const holder of pending) {
      const key = recordKey(holder.parent);
      const anchor = anchors.get(key);
      const anchorCreated = epochOf(anchor?.CreatedDate);
      const anchorCreator = anchor?.CreatedById;
      const user =
        this.context.runUser ??
        (typeof anchorCreator === 'string' ? recordKey(anchorCreator) : undefined);
      const gap = holder.created - anchorCreated;
      const made =
        user !== undefined &&
        holder.creator === user &&
        gap >= -TIE_LEAD_MS &&
        gap <= MADE_WITHIN_MS;
      if (!made) {
        notOnly.add(key);
        continue;
      }
      const objects = byAutomation.get(key) ?? new Set<string>();
      objects.add(holder.object);
      byAutomation.set(key, objects);
      if (holder.created > this.spanUnder(key).end) after.add(key);
      if (!holder.along) notAlong.add(key);
    }
    for (const key of notOnly) {
      byAutomation.delete(key);
      after.delete(key);
    }
    const along = new Set([...byAutomation.keys()].filter((key) => !notAlong.has(key)));
    return { objects: byAutomation, after, along };
  }

  /**
   * The keys of the records of `chunk` that a record of this relationship,
   * staying, depends on.
   *
   * Read with the dates that tell whether a record came with the run, where
   * the object has them. A real org answers three ways: most objects keep
   * `CreatedDate` and `LastModifiedDate`; a file's link to a record
   * (ContentDocumentLink) keeps only `SystemModstamp`; and a member of a sales
   * engagement list (ActionableListMember) cannot be read by the record it
   * points at at all. A record read without any date is taken to stay; a
   * relationship that cannot be read holds nothing and is named as not
   * checked, or no record with such a relationship could ever be removed. One
   * the org restricts the delete by is not named: the org's refusal says what
   * it holds.
   *
   * The links of a file to the records read also say which files stay in the
   * org once those records are gone: see {@link filesOn}.
   *
   * The dates an object does not keep are not asked of it again: a file's
   * link refused `CreatedDate` for every 200 records, and was read twice each
   * time.
   *
   * A record that stays and may be what the target's automation made for the
   * run is said apart (`automation`), until the record it holds is read
   * ({@link byAutomationOnly}): it holds that record all the same.
   *
   * A record that goes with its parent only because the request includes
   * what was added or changed since the run is said apart (`along`): not the
   * run's, it is taken all the same, and the removal names it.
   *
   * A record that goes along with its parent, the org deleting it with it,
   * and is neither the run's nor another part's, nor what a sweep takes or
   * the removal is told goes with its parent, is said apart too (`goes`):
   * what stays under it is read in turn (`heldBelow`).
   *
   * A row another part of the run wrote, which a record of this one locks,
   * goes along too, and is said so: see {@link lockedInItsPart}.
   *
   * @param under - The object of the records of `chunk`.
   * @returns The keys held, the records that may be the automation's, those
   *   taken along only as the request includes changes, those going along to
   *   read further down, and whether the relationship could not be read.
   */
  private async holdingIn(
    relationship: DependentRelationship,
    chunk: readonly string[],
    under: string,
  ): Promise<DependentsHolding> {
    const child = assertSoqlIdentifier(relationship.childSObject);
    const field = assertSoqlIdentifier(relationship.field);
    const [list] = idLists(chunk, chunk.length);
    // A record the platform adds is read with the ends that tie it to the
    // run, whichever one the relationship follows: see `PLATFORM_ADDED`.
    const columns = new Set([
      'Id',
      field,
      ...(PLATFORM_ADDED[child]?.ends ?? []),
      ...(this.uncounted.has(child) ? [] : (PLATFORM_ADDED[child]?.counts ?? [])),
      ...(relationship.personContacts ? [PERSON_ACCOUNT_FLAG, ACCOUNT_DATED] : []),
    ]);
    let tried = this.datesKept.get(child) ?? DATES_KEPT_FROM.get(child) ?? 0;
    /** What the last read failed with, when the next one may be answered. */
    let cut: unknown;
    while (tried < DEPENDENT_DATE_COLUMNS.length) {
      // Each once, a post being told the run's by a date it is read with
      // anyway: the org refuses a read that names a column twice.
      const selected = [...new Set([...columns, ...DEPENDENT_DATE_COLUMNS[tried]])];
      let answer: { records: unknown[] };
      try {
        answer = await this.org.query(
          `SELECT ${selected.join(', ')} FROM ${child} ` +
            `WHERE ${field} IN (${list}) LIMIT ${DEPENDENTS_READ_LIMIT}`,
        );
      } catch (err: unknown) {
        cut = mayPassByTheNextRun(err) ? err : undefined;
        // The network lost, no fewer columns are read either.
        if (networkFailureOf(err) !== undefined) break;
        // Told without its account's date: judged by the contact's own.
        if (columns.delete(ACCOUNT_DATED)) continue;
        // What people answered a post with, refused: told without it.
        const uncounted = PLATFORM_ADDED[child]?.counts?.filter(
          (column) => columns.has(column) && extractErrorMessage(err).includes(column),
        );
        if (uncounted !== undefined && uncounted.length > 0) {
          this.uncounted.add(child);
          for (const column of PLATFORM_ADDED[child]?.counts ?? []) columns.delete(column);
          continue;
        }
        // A column the object does not have, never one that failed by chance.
        if (isMissingColumn(err)) {
          tried = datesWithout(err, tried);
          this.datesKept.set(child, tried);
        } else {
          tried++;
        }
        continue;
      }
      const found: DependentsHolding = {
        holding: new Set(),
        byRun: [],
        automation: [],
        along: [],
        goes: [],
        inPlace: [],
        contactChanged: [],
        unchecked: false,
      };
      if (!mayHoldMore(answer)) {
        await this.sortDependents(answer.records, relationship, under, found);
        return found;
      }
      // Of a record known to stay, no more is read.
      const open = (): string[] => chunk.filter((id) => !found.holding.has(recordKey(id)));
      const { unread } = await everyDependent(
        this.org,
        { columns: selected, child, field },
        {
          open,
          stopped: () => this.context.stopped?.() === true,
          page: async (rows) =>
            this.sortDependents(await this.leftByThen(rows, child), relationship, under, found),
        },
      );
      if (unread !== undefined) {
        const reason = dependentsUnreadWords(child, unread);
        return { ...found, unread: { keys: open().map(recordKey), reason } };
      }
      return found;
    }
    return {
      holding: new Set(),
      byRun: [],
      automation: [],
      along: [],
      goes: [],
      inPlace: [],
      contactChanged: [],
      // The org never lets some relationships be read by the record, a file's
      // sharing among them, and the records go all the same. A read the
      // network cut says nothing of the relationship: what a person hung
      // from the records since would go along unseen, and they are kept.
      ...(cut === undefined
        ? { unchecked: !relationship.restricted }
        : {
            unchecked: false,
            unread: {
              keys: chunk.map(recordKey),
              reason: dependentsUnreadWords(child, extractErrorMessage(cut)),
            },
          }),
    };
  }

  /**
   * Sort `rows`, read under records of `under` by `relationship`, into what
   * each does of the record it hangs from: see {@link holdingIn}.
   */
  private async sortDependents(
    rows: readonly unknown[],
    relationship: DependentRelationship,
    under: string,
    { holding, byRun, automation, along, goes, inPlace, contactChanged }: DependentsHolding,
  ): Promise<void> {
    const { childSObject: child, field } = relationship;
    await this.readWhoAdded(rows, child, relationship.field);
    const givenBack = await this.givenBackAmong(child, rows);
    /** Of `automation`, by its own id, what holds through a restricted lookup. */
    const restrictedBy = new Map<string, AutomationHolder>();
    for (const record of rows) {
      if (typeof record !== 'object' || record === null) continue;
      const row = record as Record<string, unknown>;
      const parent = row[relationship.field];
      if (typeof parent !== 'string' || typeof row.Id !== 'string') continue;
      // Under a record that is not the run's, it holds as any other: what
      // that one hangs from would take both along.
      if (
        this.context.inPlace?.has(recordKey(row.Id)) &&
        this.context.runRecords.has(recordKey(parent))
      ) {
        inPlace.push(recordKey(parent));
        continue;
      }
      if (givenBack?.has(recordKey(row.Id))) continue;
      if (child === FILE_LINK && field === 'LinkedEntityId') this.noteFile(row);
      // Locked under this very record, the row stays because the record does.
      if (this.lockedUnder.get(recordKey(row.Id)) === recordKey(parent)) continue;
      if (LOCKED_PAST_DRAFT[under]?.some((of) => of.object === child && of.lookup === field)) {
        if (this.lockedInItsPart(row, child, parent)) {
          goes.push({ parent: recordKey(parent), id: row.Id, came: false, ofOtherPart: true });
          continue;
        }
      }
      if (this.context.preview?.withLocking.has(recordKey(row.Id))) continue;
      const asked: StaysAsked = { onlyIncluded: false };
      const span = this.spanUnder(parent);
      const { restricted, personContacts } = relationship;
      const own = personContacts === true && row[PERSON_ACCOUNT_FLAG] === true;
      if (!this.stays(row, child, span, restricted, personContacts, asked)) {
        if (this.relatesContacts && child === CONTACT && field === 'AccountId') {
          const under = this.contactsUnder.get(recordKey(parent)) ?? new Set<string>();
          this.contactsUnder.set(recordKey(parent), under.add(row.Id));
        }
        if (asked.onlyIncluded) along.push({ parent: recordKey(parent), key: recordKey(row.Id) });
        if (child !== FILE_LINK && this.goesAlongUnread(row, child, span)) {
          // What the platform adds to a record of the run on its own — a
          // duplicate rule's report on it (`PLATFORM_ADDED`) —, and a person
          // account's own contact, are that record's own: read below as the
          // rest, never named as what came along with it. Named, a removal
          // said a contact came along with every person account it took. What a
          // sweep takes, it counts itself.
          const half =
            this.addedByPlatform(row, child) ||
            own ||
            this.context.automationMade?.has(recordKey(row.Id)) === true;
          const came =
            !half &&
            !asked.onlyIncluded &&
            asked.byRemoval !== true &&
            !this.toldToGo(row, child, span);
          goes.push({ parent: recordKey(parent), id: row.Id, came, ...(own ? { own } : {}) });
        }
        continue;
      }
      if (own) {
        contactChanged.push(recordKey(parent));
        continue;
      }
      const made = this.mayBeAutomation(row, child, span);
      if (made) {
        const holder = {
          parent,
          id: row.Id,
          object: child,
          along: !relationship.restricted,
          ...made,
        };
        automation.push(holder);
        if (relationship.restricted) restrictedBy.set(row.Id, holder);
      } else {
        holding.add(recordKey(parent));
        byRun.push({ parent: recordKey(parent), holder: recordKey(row.Id) });
      }
    }
    // One that holds through a restricted lookup alone, and hangs in
    // cascade from a record of another part of the run, is that part's.
    const theirs = await this.ofOtherParts(child, [...restrictedBy.keys()]);
    for (const [id, holder] of restrictedBy) {
      if (!theirs.has(recordKey(id))) continue;
      automation.splice(automation.indexOf(holder), 1);
      holding.add(recordKey(holder.parent));
    }
  }

  /**
   * In a preview, of `rows`, records of `child` past the first read of what
   * hangs from some, those a removal would still find there at their parent's
   * turn: the run's own that it takes, and what goes along with them, are gone
   * by then. In a removal, which reads what is there, every one.
   */
  private async leftByThen(rows: readonly unknown[], child: string): Promise<readonly unknown[]> {
    const { preview, inPlace, runRecords } = this.context;
    if (!preview) return rows;
    const givenBack = await this.givenBackAmong(child, rows);
    return rows.filter((row) => {
      const id = (row as { Id?: unknown } | null)?.Id;
      if (typeof id !== 'string') return false;
      const key = recordKey(id);
      if (givenBack?.has(key)) return false;
      return (
        inPlace?.has(key) === true ||
        !(
          preview.along.has(key) ||
          preview.withLocking.has(key) ||
          (runRecords.has(key) && !this.context.stays(key))
        )
      );
    });
  }

  /** Of `rows` found under the run's records, those a removal gives back first: {@link RunRemovalOptions.givenBackFirst}. */
  private async givenBackAmong(
    object: string,
    rows: readonly unknown[],
  ): Promise<ReadonlySet<string> | undefined> {
    const ids = rows.flatMap((row) => {
      const id = (row as { Id?: unknown } | null)?.Id;
      return typeof id === 'string' ? [id] : [];
    });
    return this.context.givenBackFirst?.(object, ids);
  }

  /**
   * The records what the platform adds on its own goes with
   * (`PLATFORM_ADDED`): the run's, and what a granted sweep takes
   * (`automationMade`), which the org deletes alike. Read against the run's
   * records alone, the post of the creation of a case the automation made
   * after the run's last write, which the sweep counts in no class, was read
   * by its own date, after the run, and kept the very case the sweep took.
   */
  private platformAddsTo(): RecordKeys {
    const { runRecords, automationMade } = this.context;
    if (!automationMade) return runRecords;
    return { has: (key) => runRecords.has(key) || automationMade.has(key) };
  }

  /** Whether `row`, of `object`, is one the platform added on its own to a record that goes: see `PLATFORM_ADDED`. */
  private addedByPlatform(row: Record<string, unknown>, object: string): boolean {
    const { runUser: user, spans } = this.context;
    return (
      PLATFORM_ADDED[object]?.cameWithRun(row, this.platformAddsTo(), { user, spans }) === true
    );
  }

  /**
   * Whether a record that goes along with one about to be deleted has what
   * hangs from it still to read: not the run's, nor another part's, whose
   * own removal reads them; nor what a granted sweep takes, which the sweep
   * read below before it took it, unless a record of the run hangs from it,
   * which only the removal knows to stay; nor what the removal is told goes with
   * its parent, which goes as it is, unless it is asked to read below it
   * (`goesWithParentReadBelow`); nor any of it once what goes along was read
   * and accepted before (`alongAccepted`).
   */
  private goesAlongUnread(row: Record<string, unknown>, object: string, span: PartSpan): boolean {
    const key = recordKey(row.Id as string);
    const { runRecords, otherPartRecords, automationMade, sweptOverRunRecords } = this.context;
    return (
      this.context.alongAccepted !== true &&
      !runRecords.has(key) &&
      otherPartRecords?.has(key) !== true &&
      (automationMade?.has(key) !== true || sweptOverRunRecords?.has(key) === true) &&
      (this.context.goesWithParentReadBelow === true || !this.toldToGo(row, object, span))
    );
  }

  /**
   * Of the records `ids` of `child`, by key, those that hang through a
   * relationship the org deletes along from a record of another part of the
   * run, and from none of the part removed: that part's, held for its
   * removal, as a sweep of the part removed reads them — never what the
   * target's automation made for the run, which a sweep takes first. The line
   * the platform copied under the resume's synced quote holds the cut part's
   * product by its restricted lookup alone: the cut part's sweep, live, left
   * it as the resume's, and its removal read it as the automation's. Read
   * only for a removal of one part, and only those records; a read that
   * fails tells none.
   */
  private async ofOtherParts(child: string, ids: readonly string[]): Promise<Set<string>> {
    const theirs = new Set<string>();
    const { otherPartRecords, otherPartObjects, runRecords } = this.context;
    if (ids.length === 0 || !otherPartRecords || !otherPartObjects) return theirs;
    let ends = this.cascadeEnds.get(child);
    if (!ends) {
      ends = (async () => {
        const fields = new Set<string>();
        for (const parent of otherPartObjects) {
          try {
            const described = describedObjectSchema.parse(await this.org.describe(parent));
            for (const r of described.childRelationships ?? []) {
              if (r.childSObject === child && r.cascadeDelete === true) fields.add(r.field);
            }
          } catch {
            // Not described: no lookup to it is told.
          }
        }
        return [...fields];
      })();
      this.cascadeEnds.set(child, ends);
    }
    const fields = await ends;
    if (fields.length === 0) return theirs;
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await readRecordsById(this.org, child, fields, ids);
    } catch {
      return theirs;
    }
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      const named = fields.flatMap((name) => {
        const value = row[name];
        return typeof value === 'string' ? [recordKey(value)] : [];
      });
      if (named.some((key) => runRecords.has(key))) continue;
      if (named.some((key) => otherPartRecords.has(key))) theirs.add(recordKey(row.Id));
    }
    return theirs;
  }

  /**
   * Whether a record that stays under one of the run's may be what the
   * target's automation made for the run, as far as its own row tells: not
   * the run's, created as the run's user — any user, when the run did not
   * keep it, until the record it holds says who wrote it — within a sweep's
   * reach of the run, and changed since by no one else. A record someone else
   * changed since is theirs now, and a sweep would keep it too.
   *
   * @returns When it was created and by whom, or nothing.
   */
  private mayBeAutomation(
    row: Record<string, unknown>,
    object: string,
    span: PartSpan,
  ): Pick<AutomationHolder, 'created' | 'creator'> | undefined {
    const { runRecords, runUser, otherPartRecords } = this.context;
    const { start: runStart, end: runEnd } = span;
    if (typeof row.Id !== 'string' || runRecords.has(recordKey(row.Id))) return undefined;
    // A record of another part of the run is the run's, held for that part's
    // removal. Live, a resume that wrote 52 s after the cut part's
    // opportunity had its quote and line read as the automation's, which a
    // sweep takes first, while the same removal named them the resume's and
    // the cut part's sweep listed neither.
    if (otherPartRecords?.has(recordKey(row.Id)) === true) return undefined;
    if (typeof row.CreatedById !== 'string') return undefined;
    const creator = recordKey(row.CreatedById);
    if (runUser !== undefined && creator !== runUser) return undefined;
    const created = epochOf(row.CreatedDate);
    if (!(created >= runStart - TIE_LEAD_MS && created <= runEnd + MADE_WITHIN_MS)) {
      return undefined;
    }
    const modified = epochOf(row.LastModifiedDate);
    const modifier =
      typeof row.LastModifiedById === 'string' ? recordKey(row.LastModifiedById) : undefined;
    if (modified > runEnd && modifier !== undefined && modifier !== creator) return undefined;
    if (this.theirs(row, object, span)) return undefined;
    return { created, creator };
  }

  /**
   * Whether any record of a relationship points at a record at all: one the
   * org answers none for holds none of the records about to go. Asked of it
   * whole, once, and read for each 200 records only when it answers one —
   * or cannot answer: a file's link, which the org reads only by the records
   * it links, is read as it always was.
   */
  private async anyPointing(relationship: DependentRelationship): Promise<boolean> {
    try {
      const child = assertSoqlIdentifier(relationship.childSObject);
      const field = assertSoqlIdentifier(relationship.field);
      const answer = await this.org.query(`SELECT Id FROM ${child} WHERE ${field} != null LIMIT 1`);
      return answer.records.length > 0;
    } catch {
      return true;
    }
  }

  /**
   * Note the file a link attaches to a record, unless the run created it: a
   * file of the run's goes with the run, any other stays in the org once the
   * record is gone.
   */
  private noteFile(row: Record<string, unknown>): void {
    const record = row.LinkedEntityId;
    const document = row.ContentDocumentId;
    if (typeof record !== 'string' || typeof document !== 'string') return;
    if (isRunRecord(document, this.context.runRecords)) return;
    const files = this.files.get(recordKey(record)) ?? new Set<string>();
    files.add(document);
    this.files.set(recordKey(record), files);
  }

  /**
   * The files attached to the records `ids` that the run did not create, by
   * record key, as the links last read said: each by its title, or by its id
   * where the title could not be read.
   *
   * Run for real, removing a Frozen load with the records changed since took
   * two activated orders, and with them the links to the PDFs the org had
   * generated as it activated them: the org kept the files, linked to their
   * owner alone, and nothing named them.
   */
  async filesOn(ids: readonly string[]): Promise<Map<string, AttachedFile[]>> {
    const byRecord = new Map<string, string[]>();
    for (const id of ids) {
      const documents = this.files.get(recordKey(id));
      if (documents && documents.size > 0) byRecord.set(recordKey(id), [...documents]);
    }
    const documents = [...new Set([...byRecord.values()].flat())];
    if (documents.length === 0) return new Map();
    const titles = new Map<string, string>();
    try {
      for (const row of await readRecordsById(this.org, FILE, ['Title'], documents)) {
        if (typeof row.Id === 'string' && typeof row.Title === 'string' && row.Title !== '') {
          titles.set(recordKey(row.Id), row.Title);
        }
      }
    } catch {
      // Unread, each file is named by its id.
    }
    return new Map(
      [...byRecord].map(([record, attached]) => [
        record,
        attached.map((document) => ({
          key: recordKey(document),
          name: titles.get(recordKey(document)) ?? document,
        })),
      ]),
    );
  }

  /**
   * Hold, among `candidates`, the rows the platform will not delete under a
   * record past Draft (`LOCKED_PAST_DRAFT`) — an activated order's items and
   * actions, an activated contract's item prices — held by that record's
   * object, and no longer holding it in turn.
   *
   * Read as the object's turn comes: the removal has set to Draft by then
   * every order of the run it deletes, so one still past Draft stays — held
   * for records that stay, changed since the run, one the org would not set
   * to Draft, or one the run did not create. A preview, which sets none, is
   * told which it would ({@link PreviewedRemoval.unlocking}). An activated
   * contract of the run's that the removal takes goes as it stands, its item
   * prices with it (`DELETED_PAST_DRAFT`). Unread, the rows are sent, and the
   * org's refusal says why they stay.
   */
  private async lockedPastDraft(
    objectApiName: string,
    candidates: readonly string[],
    verdict: HeldVerdict,
  ): Promise<void> {
    for (const [parentObject, locked] of Object.entries(LOCKED_PAST_DRAFT)) {
      const lookup = locked.find((rows) => rows.object === objectApiName)?.lookup;
      const lifecycle = STATUS_LIFECYCLES[parentObject];
      if (!lookup || !lifecycle) continue;
      const categories = await this.statusCategoriesOf(lifecycle);
      if (!categories) continue;
      let rows: Array<Record<string, unknown>>;
      let parents: Array<Record<string, unknown>>;
      try {
        rows = await readRecordsById(this.org, objectApiName, [lookup], candidates);
        const parentIds = [
          ...new Set(
            rows.map((row) => row[lookup]).filter((id): id is string => typeof id === 'string'),
          ),
        ];
        parents =
          parentIds.length > 0
            ? await readRecordsById(this.org, parentObject, ['Status'], parentIds)
            : [];
      } catch {
        continue;
      }
      const pastDraft = new Set(
        parents
          .filter((row) => {
            const category = categories.categoryOf.get(String(row.Status));
            return category !== undefined && category !== 'Draft' && !this.unlocks(row);
          })
          .map((row) => recordKey(String(row.Id))),
      );
      for (const row of rows) {
        const parent = row[lookup];
        if (typeof row.Id !== 'string' || typeof parent !== 'string') continue;
        if (!pastDraft.has(recordKey(parent))) continue;
        this.holdByRun(verdict, recordKey(row.Id), recordKey(parent));
        verdict.holders.add(parentObject);
        this.lockedUnder.set(recordKey(row.Id), recordKey(parent));
      }
    }
  }

  /**
   * Find which of the removal's own records `candidates` are past Draft, when
   * another part of the run wrote rows of an object their status locks: what
   * {@link lockedInItsPart} goes by. Unread, those rows hold them.
   */
  private async readPastDraft(objectApiName: string, candidates: readonly string[]): Promise<void> {
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    const { otherPartObjects } = this.context;
    const locked = LOCKED_PAST_DRAFT[objectApiName] ?? [];
    if (!lifecycle || !locked.some(({ object }) => otherPartObjects?.has(object))) return;
    const categories = await this.statusCategoriesOf(lifecycle);
    if (!categories) return;
    try {
      for (const row of await readRecordsById(this.org, objectApiName, ['Status'], candidates)) {
        const category = categories.categoryOf.get(String(row.Status));
        if (category === undefined || category === 'Draft') continue;
        this.foundPastDraft.add(recordKey(String(row.Id)));
      }
    } catch {
      // The rows of the other part hold what they hang from, as any of its records.
    }
  }

  /**
   * Whether `row`, which hangs from the record `parent` of the part removed,
   * is one another part of the run wrote that goes with it: `parent` is past
   * Draft, and locks it. The org deletes such a row only with its record or
   * once that one is a draft again, so that part's own removal kept it for
   * the order, while this one kept the order for it: neither ever went.
   * One changed since its part wrote it holds the order, as it would in that
   * part's removal, unless what changed goes too.
   */
  private lockedInItsPart(
    row: Readonly<Record<string, unknown>>,
    object: string,
    parent: string,
  ): boolean {
    if (!this.foundPastDraft.has(recordKey(parent))) return false;
    const key = recordKey(String(row.Id));
    const span = this.context.otherPartSpans?.find(({ records }) => records.has(key))?.span;
    if (!span) return false;
    if (this.context.includeChanged) return true;
    const modified = epochOf(row.LastModifiedDate);
    const onceStopped =
      span.stoppedAt !== undefined &&
      modified > span.stoppedAt &&
      modified > epochOf(row.CreatedDate);
    return modified <= span.end && !onceStopped && !this.theirs(row, object, span);
  }

  /**
   * In a preview, whether a record past Draft locks nothing by the time the
   * rows under it are deleted: the removal takes it, one it is told goes with
   * its parent goes too, and one kept in place holds nothing back.
   */
  private unlocks(row: Record<string, unknown>): boolean {
    const { preview, inPlace, goesWithParent, spans } = this.context;
    if (!preview) return false;
    const key = recordKey(String(row.Id));
    return (
      preview.unlocking.has(key) ||
      inPlace?.has(key) === true ||
      goesWithParent?.(row, spans[0].end, false) === true
    );
  }

  /** A lifecycle's statuses, each with its category, read once per removal. */
  private statusCategoriesOf(lifecycle: string): Promise<StatusCategories | undefined> {
    let categories = this.statuses.get(lifecycle);
    if (!categories) {
      categories = statusCategories(queryOf(this.org), lifecycle);
      this.statuses.set(lifecycle, categories);
    }
    return categories;
  }

  /**
   * Hold, among the price book entries `candidates`, the standard prices a
   * custom price that stays needs: of the same product — under the same
   * selling model, and in the same currency, where the org keeps them. The
   * org refuses such a standard price, and says only `UNKNOWN_EXCEPTION`.
   *
   * A custom price among the candidates stays when it is held itself; the
   * others are deleted first (`deleteRounds`). Unread, the standard prices are
   * sent, and the org's refusal says why they stay.
   */
  private async standardPricesHeld(
    candidates: readonly string[],
    verdict: HeldVerdict,
  ): Promise<void> {
    try {
      const query = queryOf(this.org);
      const standard = [...(await standardPriceIds(query, candidates))];
      if (standard.length === 0) return;
      const fields = await this.priceKeyFields();
      const own = await readRecordsById(this.org, PRICEBOOK_ENTRY_OBJECT, fields, standard);
      const prices = await this.pricesOfProducts(own, fields);
      const priceIds = prices.flatMap((price) => (typeof price.Id === 'string' ? [price.Id] : []));
      const standardPrices = new Set([...(await standardPriceIds(query, priceIds))].map(recordKey));
      const deleting = new Set(candidates.map(recordKey));
      /** By what a standard price answers to them by, the custom prices that stay. */
      const needed = new Map<string, string[]>();
      for (const price of prices) {
        if (typeof price.Id !== 'string') continue;
        const key = recordKey(price.Id);
        if (standardPrices.has(key)) continue;
        const stays = deleting.has(key)
          ? verdict.held.has(key)
          : this.stays(price, PRICEBOOK_ENTRY_OBJECT, this.context.spans[0], true);
        if (!stays) continue;
        const by = valuesKey(price, fields);
        needed.set(by, [...(needed.get(by) ?? []), key]);
      }
      for (const row of own) {
        const custom = needed.get(valuesKey(row, fields));
        if (typeof row.Id !== 'string' || !custom) continue;
        for (const price of custom) this.holdByRun(verdict, recordKey(row.Id), price);
        verdict.holders.add(PRICEBOOK_ENTRY_OBJECT);
      }
    } catch {
      // Unread: see above.
    }
  }

  /**
   * Hold, among the selling model options `candidates`, the ones an active
   * price that stays is sold under: of the same product, under the same
   * selling model. The org refuses such an option — "this combination of
   * product and product selling model is associated with an active price
   * book entry". Unread, the options are sent, and the org's refusal says why
   * they stay.
   */
  private async sellingModelOptionsHeld(
    candidates: readonly string[],
    verdict: HeldVerdict,
  ): Promise<void> {
    const fields = [PRICEBOOK_ENTRY_PRODUCT_FIELD, PRICEBOOK_ENTRY_SELLING_MODEL_FIELD];
    try {
      const options = await readRecordsById(
        this.org,
        SELLING_MODEL_OPTION_OBJECT,
        fields,
        candidates,
      );
      const prices = await this.pricesOfProducts(options, [...fields, 'IsActive']);
      /** By what they are sold by, the active prices that stay. */
      const sold = new Map<string, string[]>();
      for (const price of prices) {
        if (typeof price.Id !== 'string' || price.IsActive !== true) continue;
        if (!this.stays(price, PRICEBOOK_ENTRY_OBJECT, this.context.spans[0], true)) continue;
        const by = valuesKey(price, fields);
        sold.set(by, [...(sold.get(by) ?? []), recordKey(price.Id)]);
      }
      for (const option of options) {
        const active = sold.get(valuesKey(option, fields));
        if (typeof option.Id !== 'string' || !active) continue;
        for (const price of active) this.holdByRun(verdict, recordKey(option.Id), price);
        verdict.holders.add(PRICEBOOK_ENTRY_OBJECT);
      }
    } catch {
      // Unread: see above.
    }
  }

  /**
   * Hold, among the emails `candidates`, the ones whose task stays:
   * "Deleting an EmailMessage record automatically deletes the associated
   * Task" (Salesforce Help, knowledge article 000384885), the one the email
   * names, and no relationship lists it. A task someone changed since the run
   * was kept, and went with its email all the same; that of an email that goes
   * along with a case went with both, what was typed on it lost without a
   * word. Refused the read, the emails are sent; cut by the network, they are
   * kept, their tasks unknown.
   */
  private async emailsOfTasksHeld(
    candidates: readonly string[],
    verdict: HeldVerdict,
  ): Promise<void> {
    try {
      const emails = await readRecordsById(this.org, EMAIL_MESSAGE, [EMAIL_TASK_FIELD], candidates);
      const emailOf = new Map<string, string>();
      for (const { Id: email, [EMAIL_TASK_FIELD]: task } of emails) {
        if (typeof email !== 'string' || typeof task !== 'string') continue;
        emailOf.set(task, email);
        if (this.context.runRecords.has(recordKey(task))) this.emailTasks.names(email, task);
      }
      if (emailOf.size === 0) return;
      const rows = await readRecordsById(this.org, TASK, LAST_CHANGE_COLUMNS, [...emailOf.keys()]);
      const tasks = rows.map((row): Record<string, unknown> => ({
        ...row,
        [EMAIL_TASK_FIELD]: emailOf.get(String(row.Id)),
      }));
      await this.readWhoAdded(tasks, TASK, EMAIL_TASK_FIELD);
      for (const task of tasks) {
        const email = String(task[EMAIL_TASK_FIELD]);
        if (!this.stays(task, TASK, this.spanUnder(email))) continue;
        this.holdByRun(verdict, recordKey(email), recordKey(String(task.Id)));
        verdict.holders.add(TASK);
      }
    } catch (err: unknown) {
      if (!mayPassByTheNextRun(err)) return;
      for (const id of candidates) this.holdUnread(verdict, recordKey(id));
      verdict.reason ??= dependentsUnreadWords(TASK, extractErrorMessage(err));
    }
  }

  /**
   * What a standard price answers to a custom price by: their product, and
   * their selling model and currency where the org keeps them — a custom price
   * needs the standard price of its own (`dedupePricebookEntries`).
   */
  private async priceKeyFields(): Promise<string[]> {
    const described = describedObjectSchema.parse(await this.org.describe(PRICEBOOK_ENTRY_OBJECT));
    const kept = new Set(described.fields.map((field) => field.name));
    return [
      PRICEBOOK_ENTRY_PRODUCT_FIELD,
      ...[PRICEBOOK_ENTRY_SELLING_MODEL_FIELD, PRICEBOOK_ENTRY_CURRENCY_FIELD].filter((field) =>
        kept.has(field),
      ),
    ];
  }

  /**
   * Every price, in any book, of the products `rows` name, with `fields`: what
   * a read left unread could hold anything.
   */
  private async pricesOfProducts(
    rows: ReadonlyArray<Record<string, unknown>>,
    fields: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    const products = [
      ...new Set(
        rows
          .map((row) => row[PRICEBOOK_ENTRY_PRODUCT_FIELD])
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    const columns = [...new Set(['Id', ...fields])].map(assertSoqlIdentifier).join(', ');
    const prices: Array<Record<string, unknown>> = [];
    for (const list of idLists(products, PRODUCTS_PER_PRICE_READ)) {
      const found = await everyRowOf(
        (soql) => this.org.query(soql),
        `SELECT ${columns} FROM ${PRICEBOOK_ENTRY_OBJECT} ` +
          `WHERE ${PRICEBOOK_ENTRY_PRODUCT_FIELD} IN (${list}) LIMIT ${DEPENDENTS_READ_LIMIT}`,
      );
      for (const price of found) prices.push(price);
    }
    return prices;
  }

  /**
   * Of the records just read, note who created one while the run went that is
   * someone else than its user: a person, or a user an integration logs in
   * as, never one the platform works as. One the org does not tell of is
   * taken for someone: what it made is kept rather than deleted unsaid.
   *
   * Where the run kept no user, its own records tell it (`runUserRead`); and
   * where they do not, anyone who made one may be someone else. Not asked,
   * the contact a colleague made as such a run wrote went with its account.
   * A rewind, whose plan reads what goes along, asks nobody.
   *
   * @param field - The lookup the records were read by.
   */
  private async readWhoAdded(
    records: readonly unknown[],
    object: string,
    field: string,
  ): Promise<void> {
    const { runRecords, runUser, runUserRead, changes } = this.context;
    if (runUser === undefined && !runUserRead) return;
    await changes?.learn(
      records.map((record) => {
        const row = (record ?? {}) as Record<string, unknown>;
        const span = this.spanUnder(String(row[field]));
        return [this.changeOf(row, object), object, this.writingWith(row, span)] as const;
      }),
    );
    const unknown = new Map<string, string>();
    for (const record of records) {
      const row = (record ?? {}) as Record<string, unknown>;
      const changer = this.changedSinceSwept(row);
      if (changer !== undefined && !this.creatorsRead.has(changer)) {
        unknown.set(changer, String(row.LastModifiedById));
      }
      if (typeof row.Id !== 'string' || typeof row.CreatedById !== 'string') continue;
      const creator = recordKey(row.CreatedById);
      if (creator === runUser || this.creatorsRead.has(creator)) continue;
      const created = epochOf(row.CreatedDate);
      const { start, end, linkedLater } = this.spanUnder(String(row[field]));
      // One a later part linked to is read as made by the run from its dates
      // alone, whichever part it was made in: who made it is asked too.
      const asked =
        (created >= start && created <= end) || linkedLater?.has(recordKey(row.Id)) === true;
      if (!asked || runRecords.has(recordKey(row.Id))) continue;
      unknown.set(creator, row.CreatedById);
    }
    if (unknown.size > 0 && runUser === undefined) {
      const user = await runUserRead?.();
      if (user !== undefined) {
        this.creatorsRead.add(user);
        unknown.delete(user);
      }
    }
    if (unknown.size === 0) return;
    const ofThePlatform = new Set<string>();
    try {
      const users = await readRecordsById(this.org, 'User', ['UserType'], [...unknown.values()]);
      for (const user of users) {
        if (typeof user.Id === 'string' && PLATFORM_USER_TYPES.has(String(user.UserType))) {
          ofThePlatform.add(recordKey(user.Id));
        }
      }
    } catch {
      // Not told: each is taken for someone.
    }
    for (const creator of unknown.keys()) {
      this.creatorsRead.add(creator);
      if (!ofThePlatform.has(creator)) this.someoneElse.add(creator);
    }
  }

  /**
   * Of a record a granted sweep takes, dated anew since the sweep read it,
   * the key of the user who dated it so, when it is neither the run's nor the
   * removal's, whose deletes date what is left.
   */
  private changedSinceSwept(row: Readonly<Record<string, unknown>>): string | undefined {
    const { automationMade, sweptDated, runUser, removalUser } = this.context;
    if (!sweptDated || typeof row.Id !== 'string') return undefined;
    const key = recordKey(row.Id);
    if (automationMade?.has(key) !== true) return undefined;
    const { modifier, modified } = lastChangeOf(row);
    if (modifier === undefined || !(modified > (sweptDated(key) ?? Number.NaN))) return undefined;
    const by = recordKey(modifier);
    return by === runUser || by === removalUser ? undefined : by;
  }

  /**
   * Whether a dependent record stays in the org once the removal is through.
   *
   * One of the run's own stays when its object has been through the removal
   * and it is still there — kept, or refused — or when the removal will keep
   * it. Any other record read with its dates:
   *
   * - one from before the run always stays: the run never made it, someone
   *   moved it under a record the run did;
   * - one created while the run went and not modified since came with the
   *   run — a person account's contact, a task a flow opened on insert — and
   *   goes with it, unless someone else than the run's user made it
   *   (`readWhoAdded`): a contact a colleague added under an account of the
   *   run as it wrote went with the account, said nowhere;
   * - one added or modified since the run stays, unless the request includes
   *   what changed since the run. Editing a cloned record adds records of its
   *   own — a tracked change in its feed — and a request that asks for the
   *   changed records back out means those too.
   *
   * What the platform adds on its own to a record of the run comes with the
   * run, whatever its date: see `PLATFORM_ADDED`; and what the user a removal
   * of the run ran as created while it went — this one, or an earlier one —
   * is that removal's doing, as is the last change of a record created while
   * the run went that such a user made while it went. What a granted sweep
   * found made for the run goes too (`automationMade`). An object that keeps
   * no created and modified dates is read by its system stamp; one that keeps
   * no date at all stays.
   *
   * A record that has the org refuse the delete of the one it points at,
   * rather than go with it, stays whatever its dates, unless it is the run's.
   * One the removal is told goes with its parent (`goesWithParent`) goes.
   *
   * A person account's own contact is the account's other half: the org
   * creates, deletes and brings it back with its account, never on its own.
   * It goes with its account whatever its creation date, unless changed
   * since the run by anyone but a removal of it, and later than its account.
   * Read by its dates as any contact, one older than the run kept its
   * account: a rewind brought back from the recycle bin a person account
   * deleted since, its contact with it, and could then neither delete it
   * again nor have its undo send it back. Dated in the save that dated its
   * account, it changed with it, and the account's own date was judged
   * already: read by its own, the contact of an account a later run wrote
   * over kept that account from the removal of the run that made it.
   *
   * @param object - The record's object.
   * @param span - When the part of the run that wrote the record it hangs
   *   from wrote.
   * @param restricted - Whether the org refuses the delete of the record it
   *   points at over it.
   * @param personContacts - Whether the record is a contact read under its
   *   account in an org with person accounts.
   * @param asked - Set `onlyIncluded` when the record goes only because the
   *   request includes what was added or changed since the run: someone's,
   *   not the run's, taken along all the same; and `byRemoval` when it goes
   *   as what a removal of the run made.
   */
  private stays(
    row: Record<string, unknown>,
    object: string,
    span: PartSpan,
    restricted = false,
    personContacts = false,
    asked?: StaysAsked,
  ): boolean {
    const key = recordKey(row.Id as string);
    const {
      runRecords,
      reached,
      runUser,
      removalStart,
      removalUser,
      earlierRemovals,
      includeChanged,
    } = this.context;
    const { start: runStart, end: runEnd, stoppedAt, late, linkedLater } = span;
    if (runRecords.has(key)) return reached.has(key) || this.context.stays(key);
    const swept = this.context.automationMade?.has(key) === true;
    // A sweep deletes first one the org refuses the parent's delete over: still
    // there once the removal reads, it holds; in a preview, it has not gone yet.
    if (restricted) return !(swept && this.context.preview !== undefined);
    // What a granted sweep found made for the run goes with the record it
    // hangs from, whatever its dates: the sweep deletes it anyway, unless
    // someone changed it after the sweep read it.
    if (swept) {
      const changer = this.changedSinceSwept(row);
      return !includeChanged && changer !== undefined && this.someoneElse.has(changer);
    }
    if (this.toldToGo(row, object, span)) return false;
    // Set to Draft by this removal, it holds that write's date, not a change.
    if (this.context.alongToDraft?.has(key) === true) return false;
    if (this.addedByPlatform(row, object)) return false;
    /** Whether `user` wrote at `at` as a removal of the run: this one, or one before it. */
    const asRemoval = (user: string | undefined, at: number): boolean =>
      user !== undefined &&
      ((user === removalUser && at >= removalStart) ||
        earlierRemovals.some(
          (earlier) => user === earlier.user && at >= earlier.start && at <= earlier.end,
        ));
    const modifier =
      typeof row.LastModifiedById === 'string' ? recordKey(row.LastModifiedById) : undefined;
    // Changed by someone else while the run was still writing: theirs, as a
    // record of the run is then.
    const theirs = this.theirs(row, object, span);
    /** Whether the run's user did it by hand at `at`, between two of the run's calls. */
    const byHand = (user: string | undefined, at: number): boolean =>
      (user === undefined || runUser === undefined || user === runUser) &&
      withinAPause(span.pauses, at);
    if (personContacts && row[PERSON_ACCOUNT_FLAG] === true) {
      // A date that cannot be read cannot show the contact was left alone.
      const modified = epochOf(row.LastModifiedDate ?? row.SystemModstamp);
      // Dated anew with its account as a removal deleted what hung from it:
      // the org's answer, as on the account.
      if (asRemoval(modifier, modified)) return false;
      const account = row.AccountId;
      // Nor dated later than what a removal, or a reload that deactivated it,
      // left on its account: the org dates the two together.
      const left =
        typeof account === 'string'
          ? this.context.stampedBefore?.get(recordKey(account))
          : undefined;
      if (left !== undefined && modified <= left) return false;
      const itsAccount = row.Account;
      if (typeof itsAccount === 'object' && itsAccount !== null) {
        const { LastModifiedDate } = itsAccount as Record<string, unknown>;
        if (modified <= epochOf(LastModifiedDate) + SAME_SAVE_MS) return false;
      }
      // The contact of a person account a granted sweep takes, which puts the
      // contact in no class of its own (`classify`), is read as the sweep read
      // the account (`changedSince`): left alone since the run's last write or
      // since the save that made it. Read against the run's end only, the
      // contact of an account the automation made after it kept that account.
      if (typeof account === 'string' && this.context.automationMade?.has(recordKey(account))) {
        const since = Math.max(runEnd, epochOf(row.CreatedDate)) + SAME_SAVE_MS;
        return !(modified <= since) && !includeChanged;
      }
      return (!(modified <= runEnd) || theirs || byHand(modifier, modified)) && !includeChanged;
    }
    const dated =
      'CreatedDate' in row ? 'CreatedDate' : 'SystemModstamp' in row ? 'SystemModstamp' : undefined;
    if (!dated) return true;
    const created = epochOf(row[dated]);
    const modified = epochOf(dated === 'CreatedDate' ? row.LastModifiedDate : row.SystemModstamp);
    // A date that cannot be read cannot show the record came with the run.
    if (!(created >= runStart)) return true;
    const creator = typeof row.CreatedById === 'string' ? recordKey(row.CreatedById) : undefined;
    const madeBySomeoneElse = creator !== undefined && this.someoneElse.has(creator);
    // Made as the run wrote — as this part went, or the later part that
    // linked to it — and last written then: the run's, as the record it hangs
    // from. One made between the parts is someone's, the run's user's too, and
    // so is one a colleague or an integration made as a part wrote: a contact
    // the resume was refused for as a duplicate, and linked to, went with the
    // account it hung from.
    const linked = linkedLater?.get(key);
    if (
      linked &&
      !madeBySomeoneElse &&
      !theirs &&
      (created <= runEnd || created >= linked.start) &&
      modified <= linked.end &&
      (linked.apart !== true || modified <= runEnd || modified >= linked.start)
    ) {
      return false;
    }
    // Created once this removal was under way, by the user it runs as: the
    // org answering what the removal did. Deleting an opportunity's line
    // items changes its amount, and feed tracking records the change on the
    // opportunity — which, read as added since the run, kept the opportunity,
    // and its account and price book behind it. So does what the org created
    // while an earlier removal of the run went, as the user it ran as: one
    // cancelled right after the line items left that tracked change, and on a
    // sandbox the next removal kept the opportunity for it. A record someone
    // else created meanwhile — a colleague's task, an integration's contact —
    // is theirs: taken for the removal's, it went with its parent, unreported.
    // Made by the run's user as another part of the run taken with this one
    // wrote, and unchanged since: the run's, as what is made while a run
    // never cut writes is — the task a flow opened on an account for the case
    // the resume wrote under it. One made between the parts is someone's, and
    // so is one someone else changed as that part wrote, or as a call that
    // landed late did. A feed item keeps no word of who changed it: only one
    // never changed is the run's.
    const madeWith =
      runUser !== undefined && creator === runUser
        ? this.context.spans.find(({ start, end }) => created >= start && created <= end)
        : undefined;
    const leftAsMade =
      !theirs && (modifier === undefined ? modified <= created : modifier === runUser);
    const madeByHand = byHand(creator, created);
    const doneByHand = madeByHand || byHand(modifier, modified);
    if (madeWith && leftAsMade && modified <= madeWith.end && !doneByHand) return false;
    if (asRemoval(creator, created)) {
      if (asked) asked.byRemoval = true;
      return false;
    }
    // Someone else changed it once the run had stopped, before the last call
    // it had under way landed: theirs, as a record of the run is then.
    const theirsOnceStopped =
      stoppedAt !== undefined &&
      modified > stoppedAt &&
      modified > created &&
      (modifier === undefined || (modifier !== runUser && modifier !== creator));
    // Or that call dated it anew, and nothing tells whether someone had.
    const redatedLate = late !== undefined && modified > late.after && created <= late.after;
    const theirsWhileWriting = theirs || madeBySomeoneElse || doneByHand;
    if (modified <= runEnd && !theirsWhileWriting && !theirsOnceStopped && !redatedLate) {
      return false;
    }
    // Created while the run went and last modified by a removal of it, as
    // its user, while that removal went: the org's answer to what the
    // removal deleted, not a change since the run. Deleting a quote line of
    // the run had the platform delete the line item it was paired with, and
    // clear and restamp the line it had copied from that item: read as
    // changed since the run, the copy kept its quote. Who last modified a
    // record is all the org says: one someone changed in between, then a
    // removal restamped, reads the same.
    if ((created <= runEnd || madeWith) && !madeByHand && asRemoval(modifier, modified)) {
      return false;
    }
    // Taken along unsaid, a contact made by hand under an account of a load
    // went with the account a removal including changes deleted, and the
    // removal said "Contact: 4 deleted of 4", the four the load wrote.
    if (includeChanged && asked) asked.onlyIncluded = true;
    return !includeChanged;
  }

  /** The org's objects a person works with, read once per removal. */
  private workedObjects(): Promise<ReadonlyMap<string, string>> {
    this.worked ??= workedObjects(this.org);
    return this.worked;
  }
}
