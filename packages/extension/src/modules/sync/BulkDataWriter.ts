import type { Connection } from 'jsforce';
import {
  limitCauseOf,
  recordWriteHeaders,
  SF_LIMITS,
  type SeedLimitCost,
  type GovernorLimitCause,
} from '@sandforge/shared';
import {
  allowedFor,
  BULK_CHUNK,
  GOVERNOR_LIMIT_ALONE,
  GOVERNOR_LIMIT_KEPT_WHOLE,
  jobGoesByRest,
  limitCostOf,
  limitSplitting,
  notSplitNote,
  sendSplittingOnLimits,
  smallerCallsNote,
  splitAllowanceAnswerOf,
  type CallKey,
  type CallOp,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';
import type { RetryConfig } from '../../core/engine/RetryStrategy.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import type { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import type { BulkApiExecutorDeps, BulkOperation } from '../../core/engine/BulkApiExecutor.js';
import { nameTheirTasks } from '../../core/connection/emailsTogether.js';
import type { UpdatesWithoutPost } from '../../core/connection/updateWithoutPost.js';
import type { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { ChunkedBulkExecutor } from '../../core/engine/ChunkedBulkExecutor.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import {
  bothLines,
  closedOnceNamed,
  heldLine,
  lineRefusedNote,
  RunFileLineError,
  type CallLine,
} from '../../core/engine/callLines.js';
import {
  lockedRowsLine,
  refusedForALock,
  sendLockedRowsAgain,
  waitUnlessStopped,
  withStillLockedNote,
} from '../../core/engine/lockedRows.js';
import {
  bulkSaveErrorDetail,
  existingRecordOf,
  formatSaveError,
  saveErrorDetail,
  toSaveOutcome,
  type SaveErrorDetail,
} from '../../core/common/existingRecordMatch.js';
import { recordsBehindRefusals } from '../../core/common/recordsBehindRefusals.js';
import { withZeroKeysTaken } from '../../core/common/zeroKeys.js';
import { refusedForWantOfAnAddress } from '../../core/common/emailRelations.js';
import { extractErrorMessage, messageThrown } from '../../core/common/extractErrorMessage.js';
import { createAlone, type CreatesOne } from '../../core/common/insertAlone.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import {
  notSentAloneNote,
  refusedWithoutARecord,
  RuledRowsSent,
  sentAloneInVainNote,
} from '../../core/common/rowsSentAlone.js';
import { refusedOnNoField } from '../../core/common/refusedFields.js';
import {
  emailNobodyDeletes,
  refusedForAnUnknown,
  sentApart,
  undeletableEmailsOf,
} from '../../core/removal/undeletableEmails.js';
import type { OperationOutcome } from './DataSync.js';
import type { LeavesToTarget } from './lateEdits.js';
import type { PauseGate } from './PauseGate.js';
import type { SyncCreationRecorder } from './SyncRunCreations.js';
import type { ReadBeforeACall, SyncOverwriteKeeper } from './syncOverwrites.js';
import { jobWords, sentAgainWords } from './syncRunWords.js';
import { unmatchedWritesOf, type UnmatchedWrites } from './unmatchedWrites.js';
import { writerCallsNoted } from './writerCallsOut.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { tellingSendsAgain } from '../../core/engine/sameSentTwice.js';
import {
  CHANGED_EACH_TIME,
  conditionHeaders,
  updateUnlessChanged,
  type RecordsRead,
  type WriteCondition,
} from '../../core/common/updateUnlessChanged.js';
import { mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import { sentSince } from '../../core/engine/sameSentTwice.js';
import { destroyLookedAt, type LookBefore } from '../../core/removal/unlessChanged.js';

/** Record count threshold above which the streaming pipeline is used. */
const STREAMING_THRESHOLD = 10_000;

/**
 * The most rows of an object an update or an upsert that leaves the feeds out
 * takes in place of a Bulk API job ({@link BulkDataWriterDeps.outOfFeed}): ten
 * calls, no more than such a job sends.
 */
const OUT_OF_FEED_MAX = 2_000;

/** The most records one REST call takes: the rows a duplicate rule refused in a job go again so. */
const REST_CALL_MAX = SF_LIMITS.REST_API_BATCH_SIZE;

/**
 * Whether a row was refused by a duplicate rule, as a Bulk API job words it
 * in `sf__Error`: `DUPLICATES_DETECTED:<the rule's message>:--`.
 */
function refusedByDuplicateRule(outcome: OperationOutcome): boolean {
  return (
    !outcome.success && outcome.errors.some((error) => error.startsWith('DUPLICATES_DETECTED'))
  );
}

/** Whether a row was refused because the target could not lock a record its write needed. */
function refusedForTheLock(outcome: OperationOutcome): boolean {
  return !outcome.success && refusedForALock(outcome.errors, outcome.errorDetails);
}

/** A row still refused for a lock after its last send, saying how many times it went. */
function stillLocked(outcome: OperationOutcome, times: number): OperationOutcome {
  const [first, ...rest] = outcome.errors;
  return first === undefined
    ? outcome
    : { ...outcome, errors: [withStillLockedNote(first, times), ...rest] };
}

/**
 * The outcomes settled in the order of the items, up to the first that was
 * not: a write stopped leaves unsent the items from its call on, and an
 * answer is never given an item it is not of.
 */
function settledPrefix(rows: ReadonlyArray<OperationOutcome | undefined>): OperationOutcome[] {
  const first = rows.findIndex((row) => row === undefined);
  return (first === -1 ? rows : rows.slice(0, first)) as OperationOutcome[];
}

/** The key the calls of a write are sized under: a hard delete's are a delete's. */
function callKeyOf(objectApiName: string, operation: BulkOperation): CallKey {
  return { objectApiName, op: operation === 'hardDelete' ? 'delete' : operation };
}

/** Minimal shape of a jsforce per-record DML result. */
export type JsforceResult = {
  success: boolean;
  id?: string;
  errors?: Array<{ statusCode?: string; message: string }>;
  /** On an upsert: whether the org created the record rather than updated it. */
  created?: boolean;
};

/** What came of one REST call: an outcome per row, as the org answered it, or what the call threw. */
interface CallAnswered {
  answers: OperationOutcome[];
  raw: readonly JsforceResult[];
  thrown?: unknown;
}

/** The outcome of a row the org gave no answer for. */
const noAnswer = (answered: number, sent: number): OperationOutcome => ({
  success: false,
  errors: [
    `No result returned for the record: the org answered ${answered} of ` +
      `the ${sent} records of its call`,
  ],
});

/**
 * The answers of a write of `count` rows, those of `emptied` set in their
 * places among `answers`, the org's for the others.
 */
function amongThe(
  emptied: ReadonlyMap<number, OperationOutcome>,
  count: number,
  answers: OperationOutcome[],
): OperationOutcome[] {
  if (emptied.size === 0) return answers;
  let next = 0;
  return Array.from(
    { length: count },
    (_, at) => emptied.get(at) ?? answers[next++] ?? noAnswer(answers.length, count - emptied.size),
  );
}

/** The outcome of an update's row the target keeps every field of: as one written, nothing sent. */
const nothingToSend = (row: Readonly<Record<string, unknown>>): OperationOutcome => ({
  id: String(row.Id),
  success: true,
  errors: [],
});

/** The `created` flag of a write's answer, kept when the answer carries one. */
function createdOf(answer: { created?: boolean }): Pick<OperationOutcome, 'created'> {
  return typeof answer.created === 'boolean' ? { created: answer.created } : {};
}

/**
 * The errors of a refusal with the fields they named, when one named a field,
 * or was a validation rule's on none, whose words say which rule it was: see
 * `OperationOutcome.errorDetails`. The message alone kept them as text, and
 * a writer could not tell which fields a validation rule or a restricted
 * picklist had refused the record on.
 */
function detailsOf(details: SaveErrorDetail[]): Pick<OperationOutcome, 'errorDetails'> {
  return details.some((detail) => detail.fields.length > 0) || refusedOnNoField(details)
    ? { errorDetails: details }
    : {};
}

/**
 * The error of a Bulk API row with the fields it named: see
 * `bulkSaveErrorDetail`. Nothing for a text that is not one error.
 */
function bulkDetailsOf(error: string | undefined): Pick<OperationOutcome, 'errorDetails'> {
  const detail = error === undefined ? undefined : bulkSaveErrorDetail(error);
  return detail ? detailsOf([detail]) : {};
}

/**
 * The records a write created, by their ids in the target: every record an
 * insert wrote, and those an upsert wrote that the org said it created. One
 * the org updated was the target's before; one an upsert wrote without the
 * org saying which it did is left out, never guessed into the run's.
 */
export function createdIds(
  operation: BulkOperation,
  outcomes: readonly OperationOutcome[],
): string[] {
  if (operation !== 'insert' && operation !== 'upsert') return [];
  return outcomes.flatMap((outcome) =>
    outcome.success &&
    typeof outcome.id === 'string' &&
    outcome.id !== '' &&
    (operation === 'insert' || outcome.created === true)
      ? [outcome.id]
      : [],
  );
}

/** Dependencies required by BulkDataWriter. */
export interface BulkDataWriterDeps {
  /**
   * Key prefix of an object in the target org, when the caller holds its
   * describe. A duplicate's id must carry it before an outcome names it as
   * the record the target already holds; without it the id is checked for
   * form alone.
   */
  keyPrefixOf?: (objectName: string) => string | null | undefined;
  /** jsforce connection to the target org. */
  connection: Connection;
  /** Selects REST vs Bulk API based on record count. */
  bulkExecutor: BulkApiExecutor;
  /** Bounds the number of concurrent Bulk API jobs. */
  bulkManager: BulkApiManager;
  /** Retry configuration for REST batch calls. */
  retryConfig: Partial<RetryConfig>;
  /**
   * The run's cancel. A write it came before sends nothing and opens no Bulk
   * API job; it aborts a Bulk API upload while its job is still open, and
   * stops a write sent in REST batches before each of them. The write then
   * throws {@link WriteCancelledError}, with what it wrote. A job already
   * closed is awaited and counted. Left out only by a write that has to finish
   * whatever happens: a real-time session finishes the batch it is writing
   * when it stops.
   */
  signal?: AbortSignal;
  /**
   * The run's pause. Waited on before each REST batch and before a Bulk API
   * job is opened, never inside one: a batch sent is not taken back, and a
   * job runs on the platform to its end once it is closed. A cancel ends the
   * wait, and the write then stops as it would have.
   */
  pauseGate?: Pick<PauseGate, 'whilePaused'>;
  /** Progress sink invoked by the streaming and bulk paths. */
  onProgress: (processed: number, total: number, label: string) => void;
  /** Log sink for non-fatal validation warnings. */
  log: (message: string) => void;
  /**
   * Told of each call to the target before it goes — a REST batch, a Bulk
   * API job — and of what it wrote once it answers. A run that keeps what it
   * creates writes both down as they happen: told only once an object's
   * whole write returned, a window closed during a Bulk API job of ten
   * thousand rows kept none of them, though the job ran on to its end.
   */
  calls?: WriterCalls;
  /**
   * Waits out the delay before the rows the target refused for a lock are
   * sent again (`lockedRows`). Absent, a timer the run's cancel cuts short.
   */
  wait?: (ms: number) => Promise<void>;
  /**
   * Whether a REST call the target's automation refuses for a Salesforce
   * limit goes again smaller, and the rows a Bulk API job's chunk was refused
   * so go again through REST (`sendSplittingOnLimits`), each call no larger
   * than the REST API's 200; the object's next rows then open no job as long
   * as the calls allowed pay for them all (`jobGoesByRest`). Set by the writers of a Sync run, the panel's
   * and the command line's, of a CSV import, of a copy of records from
   * another org and of a Frozen load (`loadWriters`), whose gate bounds the
   * calls it may cost (`limitSmallerCallsBy`, `splitAllowance`) and whose
   * result says them (`limitNotes`, `limitCost`, `limitReports`), and by those
   * of a Realtime session, which share the session's own sizes and allowance
   * (`sessionSplitting`). Absent, a write goes in calls of its batch size and
   * a refusal for a limit stays as the org gave it.
   */
  splitOnLimits?: boolean;
  /**
   * The smaller calls the writer may send when the target's automation
   * refuses a call for a Salesforce limit, from the daily requests a gate read
   * of the target (`splitAllowanceAnswerOf`): half of what they leave past
   * what the run was priced at, 2 000 at most. Absent — no gate read them, or
   * one that reads them once the writer is built tells it then
   * (`BulkDataWriter.limitSmallerCallsBy`) — the writer allows itself 2 000,
   * as a Forge clone does. Read only with {@link splitOnLimits}.
   */
  splitAllowance?: number;
  /**
   * The sizes and the smaller calls this writer shares with the other writers
   * of its run (`limitSplitting`): a Frozen load gives the statuses its purge
   * set aside back through a writer of its own, which no cancel stops, a
   * copy from another org fills the lookups it owes through Forge's second
   * pass, and one run allows itself one allowance and learns one size per
   * object and operation. Absent, the writer's own, of {@link splitAllowance}. Read only
   * with {@link splitOnLimits}.
   */
  splitting?: LimitSplitting;
  /**
   * Open no Bulk API job, however many rows a write is of: every call goes by
   * REST, of two hundred at most. Set for the writes of a Real-Time session
   * that leaves what someone edits meanwhile: a job takes no date to hold its
   * updates to, and asks nothing before it deletes. Absent, a write of as
   * many rows as the threshold is a job.
   */
  byRest?: true;
  /**
   * What reads, right before each call or job that deletes, who changed its
   * records since the run read them: those stay, each answered so in its
   * place (`unlessChanged.ts`). Absent, they go whoever changed them.
   */
  look?: LookBefore;
  /**
   * What the updates and the upserts of a run that writes made-up values over
   * real ones go through (`ValuesWrittenOver.outOfFeed`): of an object the
   * target follows in the feed of its records, Salesforce is asked for no
   * post, which would say the value before beside the one after. Only a call
   * can ask it: up to {@link OUT_OF_FEED_MAX} rows, such an object goes in
   * calls where it went as a Bulk API job. Absent, every write goes as it did.
   */
  outOfFeed?: Pick<UpdatesWithoutPost, 'takes' | 'update' | 'upsert'>;
}

/** See {@link BulkDataWriterDeps.calls}. */
/** How one update goes: see {@link BulkDataWriter.update}. */
export interface UpdateOptions {
  /**
   * Each row sent once, through REST, in calls of the rows given — at most
   * {@link REST_CALL_MAX} a call —, one after the other with no wait between,
   * and never again: not after a lock, not smaller after a limit, not after
   * a call that failed. A row refused, or the rows of a call that failed,
   * keep the answer they got. What writes a value only while the one read
   * just before is still the target's — the lookups a run owes
   * (`owedLookups`) — reads it again before it writes it again: sent again
   * after a wait, a pause or a lock, a lookup went over a value set by hand
   * meanwhile. So goes again, read again first, a row the target refused as
   * changed since that read ({@link leaves}).
   */
  sendOnce?: boolean;
  /** As {@link WriterCalls.leaves}: an update's rows are told of by the writer's own hooks alone. */
  leaves?: LeavesToTarget;
  /**
   * What each REST call is held to, where the caller read the records itself:
   * the target refuses alone one changed since. A Bulk API job takes none.
   */
  condition?: WriteCondition;
  /** Told of the calls of this one update, beside the writer's own hooks. */
  calls?: WriterCalls;
}

/** One call that deletes records: what the org answered of each, in their order. */
export type DestroyCall = (objectName: string, ids: readonly string[]) => Promise<JsforceResult[]>;

/** How one delete goes: see {@link BulkDataWriter.delete}. */
export interface DeleteOptions {
  /**
   * What goes around each call, each time it goes: it may send fewer of the
   * records, or none, and answers for every one. For a writer that opens no
   * job (`BulkDataWriterDeps.byRest`), whose calls it does not reach.
   */
  over?: (destroy: DestroyCall) => DestroyCall;
}

/** What is known of a call the connection sends again of itself, the network having broken it. */
export interface SentAgainOfItself {
  /** Whether the answer of a send before was lost: the org may have carried it out, or be at it. */
  readonly answerLost: boolean;
}

export interface WriterCalls {
  /**
   * Before a call of `rows` of `objectName` that writes records — an insert,
   * an update, an upsert — and before {@link sending}: what the call writes
   * over is read and kept first (`syncOverwrites`). Answers why the call must
   * not go, when it must not: its rows are then answered refused with those
   * words, and nothing of it is sent.
   *
   * @param leaves - The write's own {@link leaves}: the fields it answers are
   *   taken out of the rows, which go without them.
   */
  before?(
    objectName: string,
    operation: BulkOperation,
    rows: ReadonlyArray<Record<string, unknown>>,
    externalIdField?: string,
    leaves?: LeavesToTarget,
  ): Promise<string | undefined>;
  /**
   * Of a write whose conflicts were settled, the fields a row leaves as the
   * target has them, from what {@link before} reads right before the call:
   * someone changed them since the run compared the two (`lateEdits`).
   */
  leaves?: LeavesToTarget;
  /**
   * What {@link before} last read of the records of `objectName`: when, and
   * when the target dates each last. An update that {@link leaves} some of its
   * fields is held to it, so that what someone types between that read and the
   * call is left as well.
   */
  read?(objectName: string): ReadBeforeACall | undefined;
  /**
   * A call of `rows` rows of `objectName` is about to go.
   *
   * @returns The promise of the line that names it in the run's file, which
   *   the writer waits for before the call goes — each try of a REST call,
   *   before a Bulk API job is created —; nothing for a hook that keeps none.
   * @param ids - Of a delete, the records it is sent, in their order.
   * @param again - Given when the call the last line named goes again of
   *   itself, the network having broken it (`sameSentTwice.ts`): this line
   *   dates it by that send, from which the org may run it ten minutes more.
   * @param sent - Of a REST call that writes records, its rows as it sends
   *   them: what the run's file knows their records by if no answer comes
   *   (`SendingCall.sent`).
   */
  sending(
    objectName: string,
    operation: BulkOperation,
    rows: number,
    ids?: readonly string[],
    again?: SentAgainOfItself,
    sent?: ReadonlyArray<Record<string, unknown>>,
  ): CallLine;
  /**
   * The call {@link sending} announced is a Bulk API job, which the org has
   * just opened under `jobId`, before anything of it is closed: the job runs
   * on to its end on the org's side whatever becomes of the window, and is
   * read back by this id (`readJobCreated`).
   *
   * @returns The promise of the line naming the job by its id, which the
   *   writer waits for before it closes the job (`closedOnceNamed`).
   */
  opened?(objectName: string, operation: BulkOperation, rows: number, jobId: string): CallLine;
  /**
   * The REST call {@link sending} announced broke once it was out
   * (`whatTheWriteLeft`): its answer never came back, and the org may hold
   * its rows. Told before the call is answered, its rows refused.
   */
  broken?(objectName: string, operation: BulkOperation, rows: number): void;
  /**
   * The call {@link before} and {@link sending} were told of never went, the
   * run's file having refused its line (`RunFileLineError`), or its job was
   * aborted before it was closed: it wrote nothing, and the org answered
   * nothing of it — told as a call answered, a run that sent none read as one
   * that had.
   */
  unsent?(objectName: string, operation: BulkOperation): void;
  /**
   * The call answered: one outcome per row it sent, in their order.
   *
   * @param at - Given for a call whose rows are not the ones after the call
   *   before — the rows a duplicate rule refused in a Bulk API job, sent
   *   again through REST: the place of each outcome's row among the write's
   *   records. Absent, the call's rows follow the last call's.
   * @param unmatched - What the call wrote that no outcome names: the records
   *   of a Bulk API job no row was matched to. Absent, none.
   */
  answered(
    objectName: string,
    operation: BulkOperation,
    outcomes: readonly OperationOutcome[],
    at?: readonly number[],
    unmatched?: UnmatchedWrites,
  ): void;
  /**
   * Set by an insert that links its rows to the records the target holds: a
   * row a blocking duplicate rule of the target refused goes again in a call
   * of its own, the only one whose refusal names the record the rule matched
   * (`rowsSentAlone.ts`), and this hands back that answer as the write takes
   * it, linked to the record or not. Absent, no row goes again so.
   *
   * @param at - The place of the row among the write's records.
   */
  ruledAlone?(at: number, answer: OperationOutcome): OperationOutcome;
  /**
   * Awaited once such a call answered, before {@link ruledAlone} is handed
   * its answer: reads of the target what that needs of the record it names.
   * Never throws: thrown, the call would pass for one that failed, and go again.
   */
  readNamed?(
    at: number,
    answer: OperationOutcome,
    query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  ): Promise<void>;
  /**
   * Awaited once a call answered, before {@link answered} is told, when the
   * target named the record that holds a value of a row it refused: the
   * outcomes as the write takes them, each such row linked still, or not. It
   * may read the target, and never throws.
   *
   * @param at - The place of each outcome's row among the write's records.
   */
  linksTaken?(
    at: readonly number[],
    outcomes: readonly OperationOutcome[],
    query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  ): Promise<OperationOutcome[]>;
}

/** Of a delete, the records its rows name, by their ids or as rows of one: none of another call. */
function deletedIds(operation: BulkOperation, rows: readonly unknown[]): string[] | undefined {
  if (operation !== 'delete') return undefined;
  return rows.map((row) => String(typeof row === 'string' ? row : (row as { Id?: unknown }).Id));
}

/**
 * A write stopped because the run's file refused the line of a call: a stop
 * as a cancel's is (`WriteCancelledError`), what it wrote before held, which
 * says why rather than a cancel nobody asked for — a Realtime session reports
 * each change it could not write with these words.
 */
class StoppedOnARefusedLine extends WriteCancelledError {
  constructor(
    objectApiName: string,
    written: OperationOutcome[],
    why: string,
    cut?: WriteCancelledError,
  ) {
    super(
      objectApiName,
      written,
      [...(cut?.notes ?? []), why],
      cut?.lookupsLeftOut,
      cut?.writtenWithoutFields,
    );
    this.message = why;
  }
}

/** Both hooks told of each call, either missing: the writer's own, then one call's. */
function bothCalls(
  own: WriterCalls | undefined,
  more: WriterCalls | undefined,
): WriterCalls | undefined {
  if (!own || !more) return own ?? more;
  const leaves = own.leaves ?? more.leaves;
  return {
    before: async (objectName, operation, rows, externalIdField, leaving) =>
      (await own.before?.(objectName, operation, rows, externalIdField, leaving)) ??
      (await more.before?.(objectName, operation, rows, externalIdField, leaving)),
    ...(leaves ? { leaves } : {}),
    // The call goes once each hook's line is written.
    sending: (...call) => bothLines(own.sending(...call), more.sending(...call)),
    opened: (objectName, operation, rows, jobId) =>
      bothLines(
        own.opened?.(objectName, operation, rows, jobId),
        more.opened?.(objectName, operation, rows, jobId),
      ),
    broken: (objectName, operation, rows) => {
      own.broken?.(objectName, operation, rows);
      more.broken?.(objectName, operation, rows);
    },
    unsent: (objectName, operation) => {
      own.unsent?.(objectName, operation);
      more.unsent?.(objectName, operation);
    },
    answered: (objectName, operation, outcomes, at, unmatched) => {
      own.answered(objectName, operation, outcomes, at, unmatched);
      more.answered(objectName, operation, outcomes, at, unmatched);
    },
    // The one insert's own: a run's recorder links nothing.
    ...(more.ruledAlone ? { ruledAlone: more.ruledAlone.bind(more) } : {}),
    ...(more.readNamed ? { readNamed: more.readNamed.bind(more) } : {}),
    ...(more.linksTaken ? { linksTaken: more.linksTaken.bind(more) } : {}),
  };
}

/**
 * Whether the org's answer to a delete sent again says the try before it, whose
 * answer never came back, deleted the record or was deleting it: gone already,
 * or held by a lock.
 */
function deletedByTheTryBefore(outcome: OperationOutcome | undefined): boolean {
  const errors = outcome?.errors ?? [];
  return (
    errors.some((error) => /ENTITY_IS_DELETED|entity is deleted/i.test(error)) ||
    refusedAsLocked(outcome)
  );
}

/** Whether the org refused the row for a lock another call held on its record. */
function refusedAsLocked(outcome: OperationOutcome | undefined): boolean {
  return refusedForALock(outcome?.errors ?? [], outcome?.errorDetails);
}

/**
 * The calls a Sync run's writer sends, kept by the run's recorder as they go
 * (`SyncCreationRecorder`), by the panel's run and the command line's alike:
 * the command line kept none of them, and a run of it killed during a Bulk
 * API job left no trace of the job.
 *
 * What each call that can create writes is kept as it goes and as it
 * answers: kept once the object's whole write returned, a window closed
 * during it kept none of the object's records — a Bulk API job of ten
 * thousand runs on to its end — and its removal left them in the target
 * without a word. A Bulk API job is said again with its id once the org has
 * opened it: read back by that id once the run is listed again
 * (`answerJobsInFlight`), its records are listed and removed with the run.
 * An upsert says so: only the rows the org created are the run's. An update
 * or a delete creates nothing of the run's, but it is a write, dated as it
 * goes and as it answers: the sweep of the run's removal looks from its first
 * write to its last. A delete of records its removal brings back
 * (`SyncCreationRecorder.toDelete`) names them before it goes, the Bulk API
 * job it is once the org has opened it, and those the org did not delete once
 * it answered: named after the object's last call alone, a full disk stopped
 * none of the calls, and a killed run named none. A delete tried again after a
 * try whose answer never came back takes back no record the org then answers
 * is deleted already, or locked: that first try deleted it, or was doing it.
 *
 * A record a Bulk API job wrote that no row was matched to is kept as any
 * other of the call (`UnmatchedWrites`): in the log alone, the run's removal
 * left it in the target.
 *
 * Given the run's keeper of what it writes over (`syncOverwrites`), each call
 * that writes records asks it first, and tells it how it answered: an update
 * or an upsert that reaches records the target holds keeps their values
 * before it goes, and is not sent when they could not be kept. One that broke
 * once out may have written them: they stay among those the run wrote over.
 *
 * Each call is noted too while it is out, where the recorder notes them
 * (`writerCallsNoted`): what another act of the org waits for.
 */
export function syncWriterCalls(
  recorder: Pick<
    SyncCreationRecorder,
    | 'sending'
    | 'answered'
    | 'writing'
    | 'broken'
    | 'deleting'
    | 'deleteOpened'
    | 'deleteAnswered'
    | 'deleteBroke'
    | 'callsOut'
  >,
  overwrites?: Pick<SyncOverwriteKeeper, 'before' | 'answered'> &
    Partial<Pick<SyncOverwriteKeeper, 'opened' | 'broke' | 'read'>>,
): WriterCalls {
  const creates = (operation: BulkOperation): boolean =>
    operation === 'insert' || operation === 'upsert';
  /** Per object, the records of the delete under way that the recorder named, in their order. */
  const deleting = new Map<string, readonly string[]>();
  /** Of these, the ones sent again: a try before got no answer. */
  const deletingAgain = new Set<string>();
  /**
   * And those the connection sent again of itself, an answer lost: it told
   * apart what a send before deleted (`doneBefore.ts`), not what one holds
   * locked as it deletes it.
   */
  const heldByASend = new Set<string>();
  const calls: WriterCalls = {
    ...(overwrites
      ? {
          before: (objectName, operation, rows, externalIdField, leaves) =>
            overwrites.before(objectName, operation, rows, externalIdField, leaves),
          read: (objectName) => overwrites.read?.(objectName),
        }
      : {}),
    // Each line handed back to the writer, which sends the call once it is written.
    sending: (objectName, operation, rows, ids, again, sent) => {
      if (creates(operation)) {
        return recorder.sending?.(objectName, rows, {
          ...(operation === 'upsert' ? { upsert: true } : {}),
          ...(sent ? { sent } : {}),
        });
      }
      const named = ids && recorder.deleting?.(objectName, ids);
      if (named === undefined) return recorder.writing?.(objectName, rows);
      if (again) {
        if (again.answerLost) heldByASend.add(objectName);
        return named;
      }
      heldByASend.delete(objectName);
      const before = deleting.get(objectName);
      if (before?.length === ids?.length && before?.[0] === ids?.[0]) deletingAgain.add(objectName);
      else deletingAgain.delete(objectName);
      deleting.set(objectName, ids ?? []);
      return named;
    },
    opened: (objectName, operation, rows, jobId) => {
      if (operation === 'delete') {
        return deleting.has(objectName) ? recorder.deleteOpened?.(objectName, jobId) : undefined;
      }
      const over = operation === 'insert' ? undefined : overwrites?.opened?.(objectName, jobId);
      if (!creates(operation)) return over;
      const sent = recorder.sending?.(objectName, rows, {
        job: jobId,
        ...(operation === 'upsert' ? { upsert: true } : {}),
      });
      return bothLines(over, sent);
    },
    broken: (objectName, operation, rows) => {
      overwrites?.broke?.(objectName);
      if (creates(operation)) recorder.broken?.(objectName, rows);
      // Its answer never came back: each record it names may be deleted, and stays named.
      else if (deleting.delete(objectName)) recorder.deleteBroke?.(objectName, rows);
    },
    // The records it was to write over are not written over.
    unsent: (objectName, operation) => {
      deleting.delete(objectName);
      overwrites?.answered(objectName, operation, []);
    },
    answered: (objectName, operation, outcomes, _at, unmatched) => {
      const named = operation === 'delete' ? deleting.get(objectName) : undefined;
      if (creates(operation)) {
        const created = createdIds(operation, outcomes);
        if (unmatched && unmatched.created.length > 0) {
          recorder.answered?.(objectName, [...created, ...unmatched.created], unmatched.created);
        } else recorder.answered?.(objectName, created);
      } else if (named) {
        deleting.delete(objectName);
        const again = deletingAgain.delete(objectName);
        const held = heldByASend.delete(objectName);
        const gone = new Set(unmatched?.ids.map((id) => id.slice(0, 15)));
        recorder.deleteAnswered?.(
          objectName,
          named.filter(
            (id, at) =>
              outcomes[at]?.success !== true &&
              !gone.has(id.slice(0, 15)) &&
              !(again && deletedByTheTryBefore(outcomes[at])) &&
              !(held && refusedAsLocked(outcomes[at])),
          ),
        );
      } else if (outcomes.length > 0) {
        recorder.writing?.(objectName, outcomes.length, true);
      }
      if (unmatched) overwrites?.answered(objectName, operation, outcomes, unmatched);
      else overwrites?.answered(objectName, operation, outcomes);
    },
  };
  return writerCallsNoted(calls, recorder.callsOut);
}

/**
 * Writes records to a target Salesforce org via insert/upsert/update/delete.
 *
 * Mutualizes the three execution paths shared by all four DML operations:
 * - one Bulk API 2.0 job read in chunks for very large record sets (> STREAMING_THRESHOLD),
 * - Bulk API 2.0 above the configured bulk threshold,
 * - REST batches with retry for small record sets.
 *
 * Extracted from SyncOpsHandler so the handler only orchestrates
 * message handling while this class owns the write mechanics.
 */
/**
 * A sync between two orgs writes rows that look exactly like rows the target
 * already has — which is what a duplicate rule exists to stop. Forge learnt
 * this on a live pair of sandboxes in 2026-09 and started sending the header
 * Salesforce provides for it; Sync did not, and fourteen of sixteen accounts
 * were refused with "You are creating a duplicate record" on the first real
 * run of it. See `duplicate-rules.ts`: the header waives duplicate RULES only,
 * a unique index still refuses, and what protects a production org is the
 * production guard rather than a data-quality rule.
 *
 * Built to split on limits (`BulkDataWriterDeps.splitOnLimits`), as a Sync
 * run's writer is, a REST call the target's automation refused for a
 * Salesforce limit goes again smaller, as Forge's and Seed's do
 * (`sendSplittingOnLimits`): a trigger that runs a query per record passes
 * the 100 a transaction allows on a call of 200, and Salesforce rolls the
 * whole call back, so a sync into such an org wrote none of the object. A
 * record of the call goes on its own first, then the rest in calls half as
 * large, the size kept for the rest of the run on that object and operation.
 * The rows a Bulk API job's chunk of 200 was refused so go again by REST as
 * the rows of such a call, never at 200 (`SplitRun.refusedIn`). Every call
 * more is paid out of the writer's allowance
 * (`BulkDataWriterDeps.splitAllowance`). The first refusal is logged as it
 * comes, and what the limit cost the object and operation once each write
 * that met it ends, as the object's result says it to whoever asks
 * (`limitNotes`). A call that threw once its tries were spent may have
 * written: none of its rows is sent again, whatever its words.
 */
export class BulkDataWriter {
  private readonly retryOp: RetryableOperation;
  /** The same, tried once: see `UpdateOptions.sendOnce`. */
  private readonly onceOp: RetryableOperation;

  /** Waits out the delay before rows refused for a lock go again: see `BulkDataWriterDeps.wait`. */
  private readonly wait: (ms: number) => Promise<void>;

  /**
   * The sizes the writer's calls go at and the smaller calls it allows
   * itself, shared by every object and operation it writes: a size a limit
   * called for is kept for the rest of the run on that object and operation.
   */
  private readonly splitting: LimitSplitting;

  /**
   * The line of a call the run's file refused, once one was
   * (`RunFileLineError`): no call goes after it, as after a cancel, and each
   * write after it stops before its first.
   */
  private lineRefused?: RunFileLineError;

  /** The rows sent again on their own for a duplicate rule, and what pays for them. */
  private readonly ruledRows: RuledRowsSent;

  /** The target's clock, asked once, for the updates held to what they read ({@link WriterCalls.read}). */
  private readonly clock: OrgClock;

  /** @param deps - Injected writer dependencies. */
  constructor(private readonly deps: BulkDataWriterDeps) {
    this.splitting = deps.splitting ?? limitSplitting(deps.splitAllowance);
    this.ruledRows = new RuledRowsSent(this.splitting.allowance);
    this.wait = deps.wait ?? ((ms) => waitUnlessStopped(ms, deps.signal));
    this.clock = new OrgClock({
      serverTime: async () => (await deps.connection.soap.getServerTimestamp()).timestamp,
    });
    this.retryOp = new RetryableOperation({
      retryConfig: deps.retryConfig,
      signal: deps.signal,
      onRetry: (attempt, classified, delay) => {
        deps.log(
          `[RETRY] sync attempt=${attempt} code=${classified.originalError.statusCode} delay=${delay}ms`,
        );
      },
    });
    this.onceOp = new RetryableOperation({
      retryConfig: { ...deps.retryConfig, maxRetries: 0 },
      signal: deps.signal,
    });
  }

  /**
   * Grant no more smaller calls than a gate that read the target's daily
   * requests once the writer was built allows (`splitAllowanceAnswerOf`):
   * half of what they leave past what the run was priced at. A check that
   * could not read them changes nothing, and none raises the allowance. The
   * requests it counted for the rows a duplicate rule refuses are kept for
   * them, apart from those smaller calls.
   */
  limitSmallerCallsBy(check: {
    readonly estimate: number;
    readonly remaining?: number;
    readonly parts?: { readonly duplicates?: number };
  }): void {
    const { splitAllowance } = splitAllowanceAnswerOf(check);
    if (splitAllowance !== undefined) this.splitting.allowance.limitTo(splitAllowance);
    this.ruledRows.keep(check.parts?.duplicates ?? 0);
  }

  /**
   * What the result of an object says of the calls of `operations` a limit
   * of the target's automation refused, over the writer's life so far: which
   * trigger hit which limit on a call of how many, the size it went at and the
   * calls that cost; the rows kept from smaller calls once the allowance was
   * spent; and, for a row refused though sent on its own, what to fix. As a
   * removal says them (`deleteLimitNotes`); nothing when no limit refused a
   * call of them, or when no row of it was settled after.
   *
   * @param say - The language they are said in; English when absent.
   */
  limitNotes(objectName: string, operations: readonly CallOp[], say: Say = inEnglish): string[] {
    const notes: string[] = [];
    for (const op of operations) {
      const key: CallKey = { objectApiName: objectName, op };
      const report = this.splitting.sizes.report(key);
      if (!report || report.rows + report.alone + report.notSplit + report.keptWhole === 0) {
        continue;
      }
      notes.push(smallerCallsNote(report, say));
      if (report.notSplit > 0) {
        const { allowance, spender = 'run' } = this.splitting;
        notes.push(notSplitNote(report.notSplit, allowedFor(allowance, key), spender, say));
      }
      // Not of rows a session left whole before a later write of it was split.
      if (report.keptWhole > 0 && report.wholeAlone) notes.push(say(GOVERNOR_LIMIT_KEPT_WHOLE));
      else if (report.alone > 0) notes.push(say(GOVERNOR_LIMIT_ALONE));
    }
    return [...new Set(notes)];
  }

  /**
   * {@link limitNotes} of one operation of an object in figures, for a page
   * that words them itself; undefined where it says nothing.
   */
  limitCost(objectName: string, op: CallOp): SeedLimitCost | undefined {
    return limitCostOf(this.splitting, { objectApiName: objectName, op });
  }

  /**
   * {@link limitNotes} of each object and operation a limit of the target's
   * automation refused a call of, in the order the first was refused: what a
   * run that writes many objects through one writer says of them all. Those
   * with nothing to say are left out.
   */
  limitReports(
    say: Say = inEnglish,
  ): Array<{ objectApiName: string; op: CallOp; notes: string[] }> {
    return this.splitting.sizes.reports().flatMap(({ objectApiName, op }) => {
      const notes = this.limitNotes(objectApiName, [op], say);
      return notes.length > 0 ? [{ objectApiName, op, notes }] : [];
    });
  }

  /**
   * Runs one write of `operation` of `objectName` and, once it ends, however
   * it ends, logs what a limit of the target's automation has cost the
   * object and operation so far (`limitNotes`) when the write met one or
   * paid for the size one called for: the size kept, the calls more, the
   * rows left refused for want of calls. The first refusal alone was logged,
   * and a caller that reads no notes said the cost nowhere.
   */
  private async loggingLimitCost<R>(
    objectName: string,
    operation: BulkOperation,
    write: () => Promise<R>,
  ): Promise<R> {
    if (this.deps.splitOnLimits !== true) return write();
    const key = callKeyOf(objectName, operation);
    const before = JSON.stringify(this.splitting.sizes.report(key));
    try {
      return await write();
    } finally {
      if (JSON.stringify(this.splitting.sizes.report(key)) !== before) {
        for (const note of this.limitNotes(objectName, [key.op])) {
          this.deps.log(`[WARN] ${operation} ${objectName}: ${note}`);
        }
      }
    }
  }

  /**
   * `write`, stopped as a cancel stops it once the run's file refused the line
   * of a call (`RunFileLineError`): the call was not sent, nor is any after
   * it, and the write throws what it wrote before (`WriteCancelledError`),
   * saying why in its notes. A write after it sends nothing.
   */
  private async stoppingOnARefusedLine(
    objectName: string,
    write: () => Promise<OperationOutcome[]>,
  ): Promise<OperationOutcome[]> {
    const stopped = (written: OperationOutcome[], cut?: WriteCancelledError) =>
      new StoppedOnARefusedLine(
        objectName,
        written,
        lineRefusedNote(objectName, this.lineRefused as RunFileLineError),
        cut,
      );
    if (this.lineRefused) throw stopped([]);
    let outcomes: OperationOutcome[];
    try {
      outcomes = await write();
    } catch (err: unknown) {
      // A job whose line was refused before it was created, or before it
      // was closed: aborted open, nothing of it written.
      if (err instanceof RunFileLineError) {
        this.lineRefused ??= err;
        throw stopped([]);
      }
      if (this.lineRefused && err instanceof WriteCancelledError) throw stopped(err.written, err);
      throw err;
    }
    // Its records answered, those sent again after it keeping their first
    // answer: stopped all the same, nothing after it sent.
    if (this.lineRefused) throw stopped(outcomes);
    return outcomes;
  }

  /**
   * Insert records into the target org.
   *
   * @param objectName - Salesforce object API name.
   * @param records - Records to insert.
   * @param batchSize - REST batch size (small-record path only).
   * @param calls - Told of this insert's calls, beside the writer's own
   *   (`BulkDataWriterDeps.calls`): what a caller that writes many objects
   *   through one writer learns of one of them, its rows' outcomes call by
   *   call, in the order sent.
   * @returns Per-record outcomes aligned with the input order.
   */
  async insert(
    objectName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    calls?: WriterCalls,
  ): Promise<OperationOutcome[]> {
    return this.loggingLimitCost(objectName, 'insert', () =>
      this.stoppingOnARefusedLine(objectName, () =>
        this.insertRows(objectName, records, batchSize, calls),
      ),
    );
  }

  /** {@link insert}, what a limit cost not logged yet. */
  private async insertRows(
    objectName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    calls?: WriterCalls,
  ): Promise<OperationOutcome[]> {
    const told = bothCalls(this.deps.calls, calls);
    const create = (batch: Record<string, unknown>[]) =>
      this.deps.connection
        .sobject(objectName)
        .create(batch, { headers: recordWriteHeaders() }) as Promise<JsforceResult[]>;
    const failure = 'Insert failed after retries';
    const jobbed =
      (await this.tryStreaming('insert', objectName, records, undefined, told)) ??
      (await this.tryBulk('insert', objectName, records, undefined, told));
    const outcomes = jobbed
      ? await this.limitsAgain(
          'insert',
          objectName,
          records,
          jobbed,
          await this.jobRefusalsAgain('insert', objectName, records, jobbed, create, failure, told),
          create,
          failure,
          told,
        )
      : await this.executeRestBatches(
          'insert',
          objectName,
          records,
          batchSize,
          create,
          failure,
          told,
        );
    return this.ruledAgain(
      objectName,
      records,
      await this.locksAgain('insert', objectName, records, outcomes, create, failure, told),
      failure,
      told,
    );
  }

  /**
   * Upsert records into the target org using an external ID field.
   *
   * @param objectName - Salesforce object API name.
   * @param externalIdField - External ID field used as the upsert key.
   * @param records - Records to upsert.
   * @param batchSize - REST batch size (small-record path only).
   * @param calls - Told of this upsert's calls, beside the writer's own, as
   *   {@link insert}'s are.
   * @returns Per-record outcomes aligned with the input order.
   */
  async upsert(
    objectName: string,
    externalIdField: string,
    records: Record<string, unknown>[],
    batchSize: number,
    calls?: WriterCalls,
  ): Promise<OperationOutcome[]> {
    return this.loggingLimitCost(objectName, 'upsert', () =>
      this.stoppingOnARefusedLine(objectName, () =>
        this.upsertRows(objectName, externalIdField, records, batchSize, calls),
      ),
    );
  }

  /** {@link upsert}, what a limit cost not logged yet. */
  private async upsertRows(
    objectName: string,
    externalIdField: string,
    records: Record<string, unknown>[],
    batchSize: number,
    calls?: WriterCalls,
  ): Promise<OperationOutcome[]> {
    const told = bothCalls(this.deps.calls, calls);
    const upsert = (batch: Record<string, unknown>[]) =>
      (this.deps.outOfFeed?.upsert(objectName, externalIdField, batch) ??
        this.deps.connection
          .sobject(objectName)
          .upsert(withZeroKeysTaken(batch, externalIdField), externalIdField, {
            headers: recordWriteHeaders(),
          })) as unknown as Promise<JsforceResult[]>;
    const failure = 'Upsert failed after retries';
    const jobbed =
      (await this.tryStreaming('upsert', objectName, records, externalIdField, told)) ??
      (await this.tryBulk('upsert', objectName, records, externalIdField, told));
    const outcomes = jobbed
      ? await this.limitsAgain(
          'upsert',
          objectName,
          records,
          jobbed,
          await this.jobRefusalsAgain(
            'upsert',
            objectName,
            records,
            jobbed,
            upsert,
            failure,
            told,
            externalIdField,
          ),
          upsert,
          failure,
          told,
          externalIdField,
        )
      : await this.executeRestBatches(
          'upsert',
          objectName,
          records,
          batchSize,
          upsert,
          failure,
          told,
          externalIdField,
        );
    return this.locksAgain(
      'upsert',
      objectName,
      records,
      outcomes,
      upsert,
      failure,
      told,
      externalIdField,
    );
  }

  /**
   * Update records in the target org (records must carry their `Id`).
   *
   * With the duplicate-rule header, as an insert and an upsert: a rule can
   * block an edit as it blocks a create, and the rows an update carries look
   * like the ones the target holds as much as a new row does.
   *
   * @param objectName - Salesforce object API name.
   * @param records - Records to update.
   * @param batchSize - REST batch size (small-record path only).
   * @param options - How it goes: each row once (`sendOnce`), or as any write.
   * @returns Per-record outcomes aligned with the input order.
   */
  async update(
    objectName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    options: UpdateOptions = {},
  ): Promise<OperationOutcome[]> {
    return this.loggingLimitCost(objectName, 'update', () =>
      this.stoppingOnARefusedLine(objectName, () =>
        this.updateRows(objectName, records, batchSize, options),
      ),
    );
  }

  /** {@link update}, what a limit cost not logged yet. */
  private async updateRows(
    objectName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    { sendOnce: once = false, leaves, calls: told, condition: given }: UpdateOptions,
  ): Promise<OperationOutcome[]> {
    const own = leaves && this.deps.calls ? { ...this.deps.calls, leaves } : this.deps.calls;
    const calls = bothCalls(own, told);
    const update = (batch: Record<string, unknown>[], condition = given) =>
      (this.deps.outOfFeed?.update(objectName, batch, condition && { condition }) ??
        this.deps.connection
          .sobject(objectName)
          .update(batch as Array<Record<string, unknown> & { Id: string }>, {
            headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
          })) as unknown as Promise<JsforceResult[]>;
    const failure = 'Update failed after retries';
    if (once) {
      return this.executeRestBatches(
        'update',
        objectName,
        records,
        REST_CALL_MAX,
        update,
        'Update failed',
        calls,
        undefined,
        undefined,
        undefined,
        true,
      );
    }
    // A job takes no date to be held to: what is held to one goes by calls.
    const jobbed = given
      ? undefined
      : ((await this.tryStreaming('update', objectName, records, undefined, calls)) ??
        (await this.tryBulk('update', objectName, records, undefined, calls)));
    const outcomes = jobbed
      ? await this.limitsAgain(
          'update',
          objectName,
          records,
          jobbed,
          await this.jobRefusalsAgain(
            'update',
            objectName,
            records,
            jobbed,
            update,
            failure,
            calls,
          ),
          update,
          failure,
          calls,
        )
      : await this.executeRestBatches(
          'update',
          objectName,
          records,
          batchSize,
          update,
          failure,
          calls,
        );
    return this.locksAgain('update', objectName, records, outcomes, update, failure, calls);
  }

  /**
   * Delete records from the target org by ID.
   * Deletes have no streaming path: IDs are cheap to hold in memory, so only
   * the Bulk API and REST batch paths apply.
   *
   * @param objectName - Salesforce object API name.
   * @param recordIds - IDs of the records to delete.
   * @param batchSize - REST batch size (small-record path only).
   * @param options - What goes around each of its calls.
   * @returns Per-record outcomes aligned with the input order.
   */
  async delete(
    objectName: string,
    recordIds: string[],
    batchSize: number,
    options: DeleteOptions = {},
  ): Promise<OperationOutcome[]> {
    return this.loggingLimitCost(objectName, 'delete', () =>
      this.stoppingOnARefusedLine(objectName, () =>
        this.deleteRows(objectName, recordIds, batchSize, options),
      ),
    );
  }

  /** {@link delete}, what a limit cost not logged yet. */
  private async deleteRows(
    objectName: string,
    recordIds: string[],
    batchSize: number,
    { over = (call) => call }: DeleteOptions,
  ): Promise<OperationOutcome[]> {
    const { look } = this.deps;
    const send: DestroyCall = (name, ids) =>
      this.deps.connection.sobject(name).destroy([...ids]) as unknown as Promise<JsforceResult[]>;
    const guarded = over(
      look
        ? (name, ids) =>
            destroyLookedAt(look, name, [...ids], (going) => send(name, going)) as Promise<
              JsforceResult[]
            >
        : send,
    );
    const destroy = (batch: string[]) => guarded(objectName, batch);
    const failure = 'Delete failed after retries';
    const firstSentAt = Date.now();
    const bulkRecords = recordIds.map((id) => ({ Id: id }));
    const jobbed = await this.tryBulk('delete', objectName, bulkRecords);
    const outcomes = jobbed
      ? await this.limitsAgain('delete', objectName, recordIds, jobbed, jobbed, destroy, failure)
      : await this.executeRestBatches('delete', objectName, recordIds, batchSize, destroy, failure);
    // A record another write held is looked at first: that one may have changed it.
    const again = { firstSentAt, wentOnAt: firstSentAt };
    const destroyAgain = (batch: string[]) => sentSince(again, () => destroy(batch));
    return this.apartFromEmails(
      objectName,
      recordIds,
      await this.locksAgain('delete', objectName, recordIds, outcomes, destroyAgain, failure),
      (batch) =>
        this.executeRestBatches('delete', objectName, batch, REST_CALL_MAX, destroyAgain, failure),
    );
  }

  /**
   * The outcomes of a delete, the records an unknown exception refused sent
   * again apart from the one it may be for, a call's worth at a time and out
   * of the smaller calls the writer allows itself (`undeletableEmails.ts`):
   * one email that names a task of another org had 199 more refused.
   */
  private async apartFromEmails(
    objectName: string,
    recordIds: readonly string[],
    outcomes: readonly OperationOutcome[],
    send: (ids: string[]) => Promise<OperationOutcome[]>,
  ): Promise<OperationOutcome[]> {
    const unknown = ({ success, errors }: OperationOutcome): boolean =>
      !success && errors.some(refusedForAnUnknown);
    const told = [...outcomes];
    const refused = outcomes.flatMap((outcome, at) => (unknown(outcome) ? [at] : []));
    const key = callKeyOf(objectName, 'delete');
    for (let from = 0; from < refused.length; from += REST_CALL_MAX) {
      const places = refused.slice(from, from + REST_CALL_MAX);
      const { answers, emails } = await sentApart(
        places.map((at) => recordIds[at]),
        places.map((at) => outcomes[at]),
        {
          unknown,
          send,
          emailsOf: (ids) =>
            undeletableEmailsOf(
              async (soql, options) =>
                options?.scanAll
                  ? this.deps.connection.query(soql, { scanAll: true })
                  : this.deps.connection.query(soql),
              objectName,
              ids,
            ),
          mayCall: () =>
            this.deps.signal?.aborted !== true &&
            this.lineRefused === undefined &&
            this.splitting.allowance.take(key, 1) === 1,
        },
      );
      places.forEach((at, index) => {
        const email = emails.get(recordIds[at]);
        const answer = answers[index];
        told[at] =
          email === undefined ? answer : { ...answer, errors: [emailNobodyDeletes(email)] };
      });
    }
    return told;
  }

  /** Whether as many rows of the operation go as a Bulk API job of either kind. */
  private goAsAJob(operation: BulkOperation, count: number): boolean {
    return (
      this.deps.byRest !== true &&
      (this.deps.bulkExecutor.shouldUseBulkApi(count) ||
        (operation !== 'delete' && count > STREAMING_THRESHOLD))
    );
  }

  /**
   * Whether REST takes the job's place: always for a writer asked for no job
   * (`byRest`) and for emails that name their task (`nameTheirTasks`), and
   * once a limit cut the object's calls so, see `jobGoesByRest`.
   */
  private goesByRestInPlaceOfAJob(
    operation: BulkOperation,
    objectName: string,
    rows: ReadonlyArray<Record<string, unknown>>,
  ): boolean {
    return (
      this.deps.byRest === true ||
      nameTheirTasks(objectName, rows) ||
      (this.deps.splitOnLimits === true &&
        jobGoesByRest(this.splitting, callKeyOf(objectName, operation), rows.length))
    );
  }

  /** Whether the rows go in calls that leave the feeds out rather than as a job: see {@link BulkDataWriterDeps.outOfFeed}. */
  private async goesOutOfFeed(
    operation: BulkOperation,
    objectName: string,
    records: Record<string, unknown>[],
    externalIdField?: string,
  ): Promise<boolean> {
    if (!this.deps.outOfFeed || records.length > OUT_OF_FEED_MAX) return false;
    if (operation !== 'update' && operation !== 'upsert') return false;
    return this.deps.outOfFeed.takes(objectName, records, externalIdField);
  }

  /**
   * Run the streaming path, one job read in chunks, when the record set exceeds
   * STREAMING_THRESHOLD. Returns `undefined` when streaming does not apply,
   * or when a limit has the rows go by REST (`goesByRestInPlaceOfAJob`).
   */
  private async tryStreaming(
    operation: BulkOperation,
    objectName: string,
    records: Record<string, unknown>[],
    externalIdField?: string,
    calls: WriterCalls | undefined = this.deps.calls,
  ): Promise<OperationOutcome[] | undefined> {
    if (records.length <= STREAMING_THRESHOLD) return undefined;
    if (this.goesByRestInPlaceOfAJob(operation, objectName, records)) return undefined;
    await this.deps.pauseGate?.whilePaused(this.deps.signal);
    // A cancel that came before the write opens no job: see `tryBulk`.
    if (this.deps.signal?.aborted) throw new WriteCancelledError(objectName);

    // What the job writes over, kept before it is opened: a job that could
    // not keep it is not opened, and its rows are refused with why.
    const { refused, emptied } = await this.keptBefore(
      calls,
      objectName,
      operation,
      records,
      externalIdField,
    );
    if (refused) return refused;
    const going = records.filter((_, at) => !emptied.has(at));
    if (going.length === 0) return this.nothingSent(calls, objectName, operation, emptied);
    const chunkedExecutor = new ChunkedBulkExecutor({ signal: this.deps.signal });
    // The job is created once its line is written, and closed once the line
    // naming it by its id is: see `closedOnceNamed`.
    let named: CallLine;
    let openedAs: string | undefined;
    const bulkDeps: BulkApiExecutorDeps = {
      connection: closedOnceNamed(jsforceBulk(this.deps.connection), () => named),
      bulkManager: this.deps.bulkManager,
      onProgress: (processed, total) => {
        this.deps.onProgress(processed, total, jobWords('Streaming', operation, objectName));
      },
      onOpened: (jobId) => {
        openedAs = jobId;
        named = heldLine(calls?.opened?.(objectName, operation, going.length, jobId));
      },
      onUnclosed: () => calls?.answered(objectName, operation, []),
    };
    const streamResult = await this.toldWhenUnsent(calls, objectName, operation, async () => {
      await calls?.sending(objectName, operation, going.length);
      const job = chunkedExecutor.executeChunked(
        bulkDeps,
        objectName,
        operation,
        chunkedExecutor.createChunkGenerator(going),
        going.length,
        externalIdField,
      );
      return this.lookedAtMeanwhile(objectName, operation, going.length, job);
    });
    // The cancel aborted the job before it was closed: none of its records
    // was written. Answered as an empty list, it read as an object with
    // nothing to write, and a run cancelled on its last object succeeded.
    if (streamResult.aborted) {
      calls?.answered(objectName, operation, []);
      throw new WriteCancelledError(objectName);
    }
    this.logUnmatched(`Streaming ${operation} ${objectName}`, streamResult.unmatchedIds);
    const unmatched = unmatchedWritesOf(operation, streamResult, openedAs);
    const answers = (streamResult.outcomes ?? []).map((outcome) =>
      this.withExistingRecord(objectName, {
        id: outcome.id,
        success: outcome.success,
        errors: outcome.success ? [] : [outcome.error ?? 'Streaming error'],
        ...createdOf(outcome),
        ...(outcome.success ? {} : bulkDetailsOf(outcome.error)),
      }),
    );
    const outcomes = await this.linksTaken(
      calls,
      objectName,
      records,
      amongThe(emptied, records.length, answers),
    );
    if (unmatched) calls?.answered(objectName, operation, outcomes, undefined, unmatched);
    else calls?.answered(objectName, operation, outcomes);
    return outcomes;
  }

  /**
   * Run the Bulk API 2.0 path when the record count exceeds the configured
   * bulk threshold. Returns `undefined` when Bulk API does not apply, or when
   * a limit has the rows go by REST (`goesByRestInPlaceOfAJob`).
   */
  private async tryBulk(
    operation: BulkOperation,
    objectName: string,
    records: Record<string, unknown>[],
    externalIdField?: string,
    calls: WriterCalls | undefined = this.deps.calls,
  ): Promise<OperationOutcome[] | undefined> {
    if (!this.deps.bulkExecutor.shouldUseBulkApi(records.length)) return undefined;
    if (this.goesByRestInPlaceOfAJob(operation, objectName, records)) return undefined;
    if (await this.goesOutOfFeed(operation, objectName, records, externalIdField)) return undefined;
    // A pause holds the write before its job is opened, never once it is.
    await this.deps.pauseGate?.whilePaused(this.deps.signal);
    // A cancel that came before the write opens no job. The job was created
    // and opened all the same, then aborted before its upload: nothing of it
    // was written, but the target was asked to create a job, and to abort it,
    // for a write that never started.
    if (this.deps.signal?.aborted) throw new WriteCancelledError(objectName);

    const { refused, emptied } = await this.keptBefore(
      calls,
      objectName,
      operation,
      records,
      externalIdField,
    );
    if (refused) return refused;
    const going = records.filter((_, at) => !emptied.has(at));
    if (going.length === 0) return this.nothingSent(calls, objectName, operation, emptied);
    // The job is created once its line is written, and closed once the line
    // naming it by its id is: see `closedOnceNamed`.
    let named: CallLine;
    let openedAs: string | undefined;
    const bulkDeps: BulkApiExecutorDeps = {
      connection: closedOnceNamed(jsforceBulk(this.deps.connection), () => named),
      bulkManager: this.deps.bulkManager,
      onProgress: (processed, total) => {
        this.deps.onProgress(processed, total, jobWords('Bulk', operation, objectName));
      },
      signal: this.deps.signal,
      onOpened: (jobId) => {
        openedAs = jobId;
        named = heldLine(calls?.opened?.(objectName, operation, going.length, jobId));
      },
      onUnclosed: () => calls?.answered(objectName, operation, []),
    };
    const bulkResult = await this.toldWhenUnsent(calls, objectName, operation, async () => {
      await calls?.sending(objectName, operation, going.length, deletedIds(operation, going));
      const job = this.deps.bulkExecutor.executeBulk(
        bulkDeps,
        objectName,
        operation,
        going,
        externalIdField,
      );
      return this.lookedAtMeanwhile(objectName, operation, going.length, job);
    });
    // The cancel aborted the job before it was closed: none of its records
    // was written, as on the streaming path.
    if (bulkResult.aborted) {
      calls?.answered(objectName, operation, []);
      throw new WriteCancelledError(objectName);
    }
    this.logUnmatched(`Bulk ${operation} ${objectName}`, bulkResult.unmatchedIds);
    const unmatched = unmatchedWritesOf(operation, bulkResult, openedAs);
    // Real per-record outcomes: input-aligned, real Salesforce IDs (the old
    // code fabricated `bulk-${i}` IDs and assumed the first successCount
    // records had succeeded).
    const answers = bulkResult.outcomes.map((outcome) =>
      this.withExistingRecord(objectName, {
        id: outcome.id,
        success: outcome.success,
        errors: outcome.success ? [] : [outcome.error ?? 'Bulk error'],
        ...createdOf(outcome),
        ...(outcome.success ? {} : bulkDetailsOf(outcome.error)),
      }),
    );
    const outcomes = await this.linksTaken(
      calls,
      objectName,
      records,
      amongThe(emptied, records.length, answers),
    );
    if (unmatched) calls?.answered(objectName, operation, outcomes, undefined, unmatched);
    else calls?.answered(objectName, operation, outcomes);
    return outcomes;
  }

  /** The answers of a write every row of which the target keeps: the call its values were kept for never goes. */
  private nothingSent(
    calls: WriterCalls | undefined,
    objectName: string,
    operation: BulkOperation,
    emptied: ReadonlyMap<number, OperationOutcome>,
  ): OperationOutcome[] {
    calls?.unsent?.(objectName, operation);
    return [...emptied.values()];
  }

  /**
   * What `job` answers. One whose line the run's file refused was not sent, or
   * was aborted before it was closed: its hooks are told it wrote nothing,
   * before the refusal goes on.
   */
  private async toldWhenUnsent<T>(
    calls: WriterCalls | undefined,
    objectName: string,
    operation: BulkOperation,
    job: () => Promise<T>,
  ): Promise<T> {
    try {
      return await job();
    } catch (err: unknown) {
      if (err instanceof RunFileLineError) calls?.unsent?.(objectName, operation);
      throw err;
    }
  }

  /**
   * Ask the call's hook before a call that writes records goes
   * (`WriterCalls.before`): the rows answered refused, with its words, when
   * it says the call must not go; nothing otherwise, and for a delete.
   */
  private async refusedBefore(
    calls: WriterCalls | undefined,
    objectName: string,
    operation: BulkOperation,
    rows: ReadonlyArray<Record<string, unknown>>,
    externalIdField?: string,
  ): Promise<OperationOutcome[] | undefined> {
    if (operation === 'delete' || !calls?.before) return undefined;
    const refusal = await calls.before(objectName, operation, rows, externalIdField, calls.leaves);
    if (refusal === undefined) return undefined;
    this.deps.log(`[WARN] ${operation} ${objectName}: ${rows.length} row(s) not sent: ${refusal}`);
    return rows.map(() => ({ success: false, errors: [refusal] }));
  }

  /**
   * {@link refusedBefore}, of rows the target may keep some fields of
   * ({@link WriterCalls.leaves}), and the answer of each row nothing is left to
   * send of but what names its record, by its place: written, as far as the
   * run goes. Sent so all the same, it changed no value, and the record was
   * dated anew by the run's user. Of the records of a job that deletes, those
   * that stay ({@link BulkDataWriterDeps.look}).
   */
  private async keptBefore(
    calls: WriterCalls | undefined,
    objectName: string,
    operation: BulkOperation,
    rows: ReadonlyArray<Record<string, unknown>>,
    externalIdField?: string,
  ): Promise<{ refused?: OperationOutcome[]; emptied: ReadonlyMap<number, OperationOutcome> }> {
    const emptied = new Map<number, OperationOutcome>();
    if (operation === 'delete') {
      const ids = rows.map(({ Id }) => String(Id));
      const staying = await this.deps.look?.staying(objectName, ids);
      ids.forEach((id, at) => {
        const left = staying?.get(id);
        if (left) emptied.set(at, { success: false, errors: [`${left.code}: ${left.reason}`] });
      });
      if (emptied.size < ids.length) this.deps.look?.sending();
      return { emptied };
    }
    const leaves = calls?.leaves;
    const had = rows.map((row) => Object.keys(row).length);
    /** The record each row reaches. */
    const reached = new Map<Readonly<Record<string, unknown>>, unknown>();
    const asked = leaves && {
      ...calls,
      leaves: (row: Readonly<Record<string, unknown>>, held: Readonly<Record<string, unknown>>) => {
        reached.set(row, held.Id);
        return leaves(row, held);
      },
    };
    const refused = await this.refusedBefore(
      asked ?? calls,
      objectName,
      operation,
      rows,
      externalIdField,
    );
    if (refused) return { refused, emptied };
    rows.forEach((row, at) => {
      const id = reached.get(row);
      if (typeof id !== 'string' || had[at] < 2 || Object.keys(row).length > 1) return;
      const updated = operation === 'upsert' ? { created: false } : {};
      emptied.set(at, { id, success: true, errors: [], ...updated });
    });
    return { emptied };
  }

  /**
   * `job`, and, of one that deletes, what someone changes while it lasts of
   * the records it may date anew ({@link BulkDataWriterDeps.look}).
   */
  private lookedAtMeanwhile<A>(
    objectName: string,
    operation: BulkOperation,
    records: number,
    job: Promise<A>,
  ): Promise<A> {
    const { look } = this.deps;
    return operation === 'delete' && look ? look.whileItLasts(objectName, records, job) : job;
  }

  /**
   * The rows a Bulk API job refused for a duplicate rule, sent again through
   * REST with the duplicate-rule header, in calls of {@link REST_CALL_MAX},
   * and only those: each outcome of the job's in its place, but theirs, which
   * the second try answers. A rule that only alerts lets them be saved there;
   * one that blocks refuses them again, in the org's words.
   *
   * A Bulk API 2.0 job carries no header: run into a Developer Edition, an
   * account the target's Alert rule matched was refused in a job of one row
   * ("DUPLICATES_DETECTED: Another account already has this name"), and
   * saved over REST with the header. Every object of more than two hundred
   * records goes as a job, so a Sync run, a Frozen load, a clone from
   * another org and a CSV import had such rows refused that a smaller write
   * of the same rows saved.
   *
   * So go the relations of emails a job refused for one of its chunk that names
   * a record without an address, or an address its email does not hold: the org
   * answers the whole chunk that one's refusal, and through REST they are told
   * apart.
   *
   * A cancel that came meanwhile sends nothing more: the rows not sent again
   * keep the job's answer.
   */
  private async jobRefusalsAgain(
    operation: Exclude<BulkOperation, 'delete'>,
    objectName: string,
    records: Record<string, unknown>[],
    outcomes: OperationOutcome[],
    call: (batch: Record<string, unknown>[]) => Promise<JsforceResult[]>,
    failureMessage: string,
    calls: WriterCalls | undefined = this.deps.calls,
    externalIdField?: string,
  ): Promise<OperationOutcome[]> {
    const forAnAddress = (outcome: OperationOutcome): boolean =>
      refusedForWantOfAnAddress(objectName, outcome.errors);
    const at = outcomes.flatMap((outcome, i) =>
      i < records.length && (refusedByDuplicateRule(outcome) || forAnAddress(outcome)) ? [i] : [],
    );
    if (at.length === 0 || this.deps.signal?.aborted) return outcomes;
    let again: OperationOutcome[];
    try {
      again = await this.executeRestBatches(
        operation,
        objectName,
        at.map((i) => records[i]),
        REST_CALL_MAX,
        call,
        failureMessage,
        calls,
        externalIdField,
        at,
      );
    } catch (err: unknown) {
      if (!(err instanceof WriteCancelledError)) throw err;
      again = err.written;
    }
    const merged = [...outcomes];
    again.forEach((outcome, k) => {
      merged[at[k]] = outcome;
    });
    const saved = again.filter((outcome) => outcome.success).length;
    this.deps.log(
      `[INFO] ${operation} ${objectName}: ${at.length} row(s) ` +
        (forAnAddress(outcomes[at[0]])
          ? 'the Bulk API job refused for the address of one of them went again through REST'
          : 'a duplicate rule refused in the Bulk API job, which cannot carry the header that ' +
            "lets a rule's matches be saved, went again through REST with it") +
        `: ${saved} saved` +
        (again.length < at.length ? `, ${at.length - again.length} not sent (cancelled)` : ''),
    );
    return merged;
  }

  /**
   * The rows a Bulk API job refused for a limit of the target's automation,
   * by the words of their own `sf__Error` (`limitCauseOf`), sent again through
   * REST as the rows of a call of {@link BULK_CHUNK} refused
   * (`SplitRun.refusedIn`): a record on its own first, then in calls half as
   * large, every call paid out of the writer's allowance — or left refused as
   * the job answered them, the object left whole or the allowance spent. Each
   * outcome of the job's in its place, but theirs, which the REST calls answer.
   *
   * A job hands a trigger its rows 200 at a time, a size no one sets: a
   * trigger that passes a limit on a call of 200 has the whole of each such
   * chunk refused, and the rows go nowhere sent again so.
   *
   * Only the rows the job itself refused so (`jobbed`), its answer still
   * theirs: a row sent again for a duplicate rule went through REST, which
   * split its calls already, and one refused there for a limit is settled.
   *
   * A cancel that came meanwhile sends nothing more: the rows not sent again
   * keep the job's answer. A writer not built to split on limits sends none
   * of them again (`BulkDataWriterDeps.splitOnLimits`).
   */
  private async limitsAgain<T>(
    operation: BulkOperation,
    objectName: string,
    items: T[],
    jobbed: readonly OperationOutcome[],
    outcomes: OperationOutcome[],
    call: (batch: T[]) => Promise<JsforceResult[]>,
    failureMessage: string,
    calls: WriterCalls | undefined = this.deps.calls,
    externalIdField?: string,
  ): Promise<OperationOutcome[]> {
    if (this.deps.splitOnLimits !== true) return outcomes;
    let cause: GovernorLimitCause | undefined;
    const at = outcomes.flatMap((outcome, i) => {
      if (i >= items.length || outcome.success || outcome !== jobbed[i]) return [];
      const found = limitCauseOf(outcome.errors);
      if (!found) return [];
      cause ??= found;
      return [i];
    });
    if (at.length === 0 || this.deps.signal?.aborted) return outcomes;
    let again: OperationOutcome[];
    try {
      again = await this.executeRestBatches(
        operation,
        objectName,
        at.map((i) => items[i]),
        REST_CALL_MAX,
        call,
        failureMessage,
        calls,
        externalIdField,
        at,
        { answers: at.map((i) => outcomes[i]), ...(cause ? { cause } : {}) },
      );
    } catch (err: unknown) {
      if (!(err instanceof WriteCancelledError)) throw err;
      again = err.written;
    }
    const merged = [...outcomes];
    again.forEach((outcome, k) => {
      merged[at[k]] = outcome;
    });
    return merged;
  }

  /**
   * The rows the target refused because it could not lock a record their
   * write needed, sent again through REST, in calls of {@link REST_CALL_MAX},
   * after a wait that doubles each time, three times at most, and only those
   * (`sendLockedRowsAgain`): each outcome in its place, but theirs, which the
   * last send answers. Said in the log with what became of them, and on each
   * row sent again, by how many times it went (`lockResends`), which the
   * object's result counts; a row the lock still held after its last send
   * says it in its refusal.
   *
   * A row refused so was not written, its call or its job's chunk committing
   * each row on its own: run into a parent other writes held, a Bulk API
   * job's children of it were refused, and the lock's hint said to run
   * again, which wrote every other row of an insert a second time. Through
   * REST, one call after the other, the rows no longer race each other for
   * the parent as a job's chunks do.
   *
   * A cancel that came meanwhile sends nothing more: the rows not sent again
   * keep the answer they had.
   */
  private async locksAgain<T>(
    operation: BulkOperation,
    objectName: string,
    items: T[],
    outcomes: OperationOutcome[],
    call: (batch: T[]) => Promise<JsforceResult[]>,
    failureMessage: string,
    calls: WriterCalls | undefined = this.deps.calls,
    externalIdField?: string,
  ): Promise<OperationOutcome[]> {
    /** How many times each row went again, by its place: what its outcome carries. */
    const sends = new Map<number, number>();
    const again = await sendLockedRowsAgain({
      outcomes: outcomes.slice(0, items.length),
      locked: refusedForTheLock,
      written: (outcome) => outcome.success,
      send: async (at) => {
        let answers: OperationOutcome[];
        try {
          answers = await this.executeRestBatches(
            operation,
            objectName,
            at.map((i) => items[i]),
            REST_CALL_MAX,
            call,
            failureMessage,
            calls,
            externalIdField,
            at,
          );
        } catch (err: unknown) {
          if (!(err instanceof WriteCancelledError)) throw err;
          answers = err.written;
        }
        for (const i of at.slice(0, answers.length)) sends.set(i, (sends.get(i) ?? 0) + 1);
        return answers;
      },
      note: stillLocked,
      wait: (ms) => this.wait(ms),
      stopped: () => this.deps.signal?.aborted === true || this.lineRefused !== undefined,
    });
    // A delete's rows the target took are gone, not written: the log of a
    // Frozen reload's purge said "written" of the records it deleted.
    const line = lockedRowsLine('row(s)', again, operation === 'delete' ? 'deleted' : 'written');
    if (line === undefined) return outcomes;
    this.deps.log(`[INFO] ${operation} ${objectName}: ${line}`);
    const marked = again.outcomes.map((outcome, i) => {
      const times = sends.get(i);
      return times === undefined ? outcome : { ...outcome, lockResends: times };
    });
    return [...marked, ...outcomes.slice(items.length)];
  }

  /**
   * The rows of an insert a blocking duplicate rule of the target refused,
   * sent again each in a call of its own when the insert links them
   * (`WriterCalls.ruledAlone`): each outcome in its place, but theirs, which
   * that call answers — refused with the record the rule matched, or created,
   * the rule matching it no more. A call of several says the rule refused the
   * row and nothing else, header or not: every contact a rule stopped stayed
   * refused, and what hangs from it was held back, though the target held it.
   *
   * A request a row, `ROWS_SENT_ALONE` rows of an object at most, paid by the
   * requests the run's gate counted for them, then by its smaller calls. A
   * row past that says why it was not sent. A cancel that came meanwhile
   * sends nothing more: the rows not sent keep the answer they had.
   *
   * A call that fails for what is not about the record — the request limit,
   * the session, a target that is unavailable — is the last: the next ones
   * would fail so too. Its row and those after it keep their refusal, which
   * is what the target said of them, with why they went no further. A lock is
   * the row's own: it keeps its refusal so too, and the next rows go. A call
   * whose answer was lost may have created its row, which says that instead.
   *
   * How far it is is told row by row: one request after the other, two
   * hundred of them can take minutes.
   */
  private async ruledAgain(
    objectName: string,
    records: Record<string, unknown>[],
    outcomes: OperationOutcome[],
    failureMessage: string,
    calls: WriterCalls | undefined,
  ): Promise<OperationOutcome[]> {
    const ruledAlone = calls?.ruledAlone?.bind(calls);
    if (!calls || !ruledAlone) return outcomes;
    const conn = this.deps.connection as unknown as CreatesOne;
    /** What the last try of the call threw; undefined once the target answered of the row. */
    let threw: unknown;
    /** The place of the row being sent. */
    let sending = 0;
    const create = async ([row]: Record<string, unknown>[]): Promise<JsforceResult[]> => {
      threw = undefined;
      try {
        const answer = await createAlone(conn, objectName, row, { applyAssignmentRules: false });
        const read = this.restOutcome(objectName, answer as JsforceResult);
        await calls.readNamed?.(sending, read, this.queryNamed);
        return [answer as JsforceResult];
      } catch (err: unknown) {
        threw = err;
        // Tried again after a wait, it would be refused the same way: said in
        // words of its own, with no code a retry reads.
        throw whatTheWriteLeft(err) === 'request-limit' || isAuthError(err)
          ? new Error(extractErrorMessage(err), { cause: err })
          : err;
      }
    };
    /** `outcome`, its refusal kept, with `note` after it. */
    const noted = (outcome: OperationOutcome, note: string): OperationOutcome => {
      const [first = '', ...rest] = outcome.errors;
      return { ...outcome, errors: [`${first} ${note}`, ...rest] };
    };
    /** What the row at `at` comes to, by what its own call answered, or threw. */
    const settled = (at: number, answer: OperationOutcome): OperationOutcome => {
      if (threw !== undefined) {
        return whatTheWriteLeft(threw) === 'may-have-written'
          ? answer
          : noted(outcomes[at], sentAloneInVainNote(extractErrorMessage(threw)));
      }
      return refusedForTheLock(answer)
        ? noted(outcomes[at], sentAloneInVainNote(answer.errors.join(' | ')))
        : ruledAlone(at, answer);
    };
    const merged = [...outcomes];
    const count = { sent: 0, linked: 0, created: 0, notSent: 0 };
    const goesAgain = (at: number, outcome: OperationOutcome): boolean =>
      at < records.length && !outcome.existingId && refusedWithoutARecord(outcome);
    const total = outcomes.filter((outcome, at) => goesAgain(at, outcome)).length;
    const tellHowFar = (): void =>
      this.deps.onProgress(count.sent + count.notSent, total, sentAgainWords(objectName));
    if (total > 0) tellHowFar();
    /** What the call that ends them failed with. */
    let failed: string | undefined;
    for (const [at, outcome] of outcomes.entries()) {
      if (!goesAgain(at, outcome)) continue;
      if (this.deps.signal?.aborted || this.lineRefused) break;
      const taken =
        failed === undefined ? this.ruledRows.take(callKeyOf(objectName, 'insert')) : { failed };
      if (taken !== true) {
        merged[at] = noted(outcome, notSentAloneNote(taken));
        count.notSent++;
        continue;
      }
      // Told to the run as the insert takes it: linked, or not.
      const told: WriterCalls = {
        ...calls,
        answered: (name, operation, answers, ...rest) =>
          calls.answered(
            name,
            operation,
            answers.map((answer) => settled(at, answer)),
            ...rest,
          ),
      };
      threw = undefined;
      sending = at;
      let again: OperationOutcome[];
      try {
        again = await this.executeRestBatches(
          'insert',
          objectName,
          [records[at]],
          1,
          create,
          failureMessage,
          told,
          undefined,
          [at],
        );
      } catch (err: unknown) {
        if (!(err instanceof WriteCancelledError)) throw err;
        break;
      }
      const [answer] = again;
      if (!answer) continue;
      merged[at] = settled(at, answer);
      count.sent++;
      tellHowFar();
      if (answer.success) count.created++;
      else if (merged[at].existingId) count.linked++;
      if (threw !== undefined) {
        const said = extractErrorMessage(threw);
        if (!refusedForALock([said])) failed = said;
      }
    }
    if (count.sent + count.notSent > 0) {
      this.deps.log(
        `[INFO] insert ${objectName}: ${count.sent} row(s) a duplicate rule refused went again, ` +
          `each on its own, to learn the record it matched: ${count.linked} linked, ` +
          `${count.created} created` +
          (failed === undefined ? '' : `; stopped by ${failed}`) +
          (count.notSent > 0 ? `; ${count.notSent} not sent again` : ''),
      );
    }
    return merged;
  }

  /**
   * Log every id of a record the job wrote that no row could be matched to.
   * The rows left without a result name ten of them; the log keeps them all,
   * as does the journal of a run that keeps one (`UnmatchedWrites`).
   */
  private logUnmatched(job: string, ids: readonly string[] | undefined): void {
    if (ids && ids.length > 0) {
      this.deps.log(
        `[WARN] ${job}: the job wrote ${ids.length} record(s) no row was matched to: ${ids.join(', ')}`,
      );
    }
  }

  /** Asks the target what a refused row needs of the record its refusal names. */
  private readonly queryNamed = async (
    soql: string,
  ): Promise<ReadonlyArray<Record<string, unknown>>> =>
    (await this.deps.connection.query<Record<string, unknown>>(soql)).records;

  /**
   * The outcomes of a call as the write takes them (`WriterCalls.linksTaken`):
   * asked when a row of it was refused for a value the target holds unique,
   * the record that holds it named, or found by its key when the refusal names
   * none (`recordsBehindRefusals`).
   *
   * @param rows - The rows of the call, in the order of its outcomes.
   * @param at - The place of each row among the write's records; absent, in their order.
   */
  private async linksTaken(
    calls: WriterCalls | undefined,
    objectName: string,
    rows: readonly unknown[],
    outcomes: OperationOutcome[],
    at: readonly number[] = outcomes.map((_, index) => index),
  ): Promise<OperationOutcome[]> {
    if (!calls?.linksTaken) return outcomes;
    const held = await recordsBehindRefusals(outcomes, {
      objectApiName: objectName,
      rowOf: (index) => rows[index] as Record<string, unknown>,
      query: this.queryNamed,
      notAsked: (why) =>
        this.deps.log(
          `[WARN] ${objectName}: the records the target holds under the key of the rows it ` +
            `refused could not be read (${why}): those rows stay refused.`,
        ),
    });
    const taken =
      held.size === 0
        ? outcomes
        : outcomes.map((outcome, index) => {
            const existingId = held.get(index);
            return existingId === undefined ? outcome : { ...outcome, existingId };
          });
    const named = (outcome: OperationOutcome): boolean =>
      !outcome.success && outcome.existingId !== undefined && !outcome.duplicateMatch;
    if (!taken.some(named)) return taken;
    return calls.linksTaken(at, taken, this.queryNamed);
  }

  /**
   * `outcome`, with the record the target already holds when its refusal
   * names one. Bulk API writes the whole refusal into `sf__Error`, code and
   * id included, so its text is all there is to read.
   */
  private withExistingRecord(objectName: string, outcome: OperationOutcome): OperationOutcome {
    if (outcome.success) return outcome;
    const existing = existingRecordOf(outcome, this.deps.keyPrefixOf?.(objectName));
    return existing.kind === 'linked' ? { ...outcome, existingId: existing.id } : outcome;
  }

  /**
   * Run the REST batch path: send items in calls of `batchSize`, each tried
   * again on what a retry can cure, and answer for each item in order. A call
   * that exhausts its retries marks every item in it as failed with the last
   * error message, and none of them goes again: it may have written.
   *
   * Built to split on limits (`BulkDataWriterDeps.splitOnLimits`), a call
   * holds 200 items at most, or the size a limit of the target's automation
   * called for on the object and operation (`sendSplittingOnLimits`). Not so
   * built, the calls go at `batchSize` one after the other, each answer taken
   * as it came, a refusal for a limit included (`sendInBatches`).
   *
   * @param at - Of items sent again out of their order, the place of each
   *   among the write's records, told with each call's answer
   *   (`WriterCalls.answered`).
   * @param refusedIn - Of items a Bulk API job's chunk was refused for a
   *   limit, what the job answered each, and the limit: they go as the rows
   *   of a call of {@link BULK_CHUNK} refused, never at that size again.
   */
  private async executeRestBatches<T>(
    operation: BulkOperation,
    objectName: string,
    items: T[],
    batchSize: number,
    call: (batch: T[], condition?: WriteCondition) => Promise<JsforceResult[]>,
    failureMessage: string,
    calls: WriterCalls | undefined = this.deps.calls,
    externalIdField?: string,
    at?: readonly number[],
    refusedIn?: {
      readonly answers: readonly OperationOutcome[];
      readonly cause?: GovernorLimitCause;
    },
    once = false,
  ): Promise<OperationOutcome[]> {
    if (items.length === 0) return [];
    // A cancel stops the write before each call, with what the calls before
    // it wrote: a large object used to be written to its last batch after the
    // run was cancelled. The first call included — a caller looks at the
    // cancel before it writes, then waits on the target: a describe, a lookup,
    // the write whose refused rows it sends again. A cancel that came
    // meanwhile still sent a batch of up to two hundred records. A pause holds
    // the write here too, between two calls, and a cancel ends it: the calls
    // after the first are looked at by `beforeEachSend`, or between two
    // batches. A write each row of which goes once waits on nothing: its
    // caller read what it sends just before, and a wait would send it stale.
    if (!once) await this.deps.pauseGate?.whilePaused(this.deps.signal);
    if (this.deps.signal?.aborted) throw new WriteCancelledError(objectName, []);
    /** The limit each answer of a row the org refused for one names, read from its own errors. */
    const causes = new WeakMap<OperationOutcome, GovernorLimitCause>();
    /** The item the next call told without places follows on from (`WriterCalls.answered`). */
    let nextInOrder = 0;
    /**
     * The places a call's answer is told with: the write's own for items sent
     * again out of their order; none for a call whose items follow the last
     * call told so; otherwise theirs — a record sent on its own, or the rows
     * a limit refused sent again smaller — which taken as the next ones would
     * be journalled against rows they are not.
     */
    const placesOf = (part: readonly number[]): readonly number[] | undefined => {
      if (at) return part.map((index) => at[index]);
      if (!part.every((index, k) => index === nextInOrder + k)) return part;
      nextInOrder += part.length;
      return undefined;
    };
    const rowsAt = (part: readonly number[]): Array<Record<string, unknown>> =>
      part.map((index) => items[index] as unknown as Record<string, unknown>);
    /** The answers of the items a call leaves nothing of to send (`keptBefore`). */
    const emptied = new Map<number, OperationOutcome>();
    /** What the call of the items at `part` writes over, kept before it goes (`refusedBefore`). */
    const keep = (part: readonly number[]): Promise<OperationOutcome[] | undefined> =>
      this.refusedBefore(calls, objectName, operation, rowsAt(part), externalIdField);
    /**
     * One call of the items at `part`, what it writes over kept: an outcome
     * per row the org answered, or `'stop'` when the cancel came before it was
     * tried again.
     *
     * @param kept - The items that was kept for, when more than those the call
     *   sends: the others are answered written, holding nothing to send.
     */
    const go = async (
      part: readonly number[],
      condition?: WriteCondition,
      kept: readonly number[] = part,
    ): Promise<CallAnswered | 'stop'> => {
      const batch = part.map((index) => items[index]);
      // Said before each try, again before each after the first: a call
      // tried again after a wait — up to a minute for a request limit —
      // writes long after the date its first line gave it, and the sweep of
      // a run stopped during it looks from that date to a minute after. What
      // the call writes over was kept once, before the first: a try again
      // sends the same rows. Each try goes once its line is on the disk: a
      // run killed as the call went names it, and the next run of the
      // configuration is refused rather than copying its rows again.
      // Sent again by the connection within a try, it is said again too: a
      // line refused then keeps it from going again, and the call is broken,
      // which its first send may have written.
      const ids = deletedIds(operation, batch);
      const sent =
        operation === 'delete' ? undefined : (batch as unknown as Array<Record<string, unknown>>);
      const say = async (again?: SentAgainOfItself): Promise<void> => {
        await calls?.sending(objectName, operation, batch.length, ids, again, sent);
      };
      const retryResult = await (once ? this.onceOp : this.retryOp).execute(async () => {
        await say();
        return tellingSendsAgain(
          (answerLost) => say({ answerLost }),
          () => call(batch, condition),
        );
      });
      // Its line refused, the try was not sent: no call goes after it, and
      // the hooks told of it before are told it wrote nothing — left counted,
      // the records it was to write over were said written over.
      if (retryResult.error instanceof RunFileLineError) {
        this.lineRefused ??= retryResult.error;
        calls?.unsent?.(objectName, operation);
        return 'stop';
      }
      // The call failed and the cancel came before it was tried again:
      // none of it was written, and nothing after it is sent.
      if (retryResult.cancelled) {
        const places = placesOf(kept);
        calls?.answered(objectName, operation, [], places && []);
        return 'stop';
      }
      const answered: OperationOutcome[] = [];
      let raw: JsforceResult[] = [];
      let thrown: unknown;
      if (retryResult.success && retryResult.result) {
        raw = Array.isArray(retryResult.result) ? retryResult.result : [retryResult.result];
        for (const r of raw) {
          const outcome = this.restOutcome(objectName, r);
          // Read from the row's own answer, every error of it: a call that
          // threw answers no row of its own, and no limit is read from it.
          const cause = r.success ? undefined : limitCauseOf((r.errors ?? []).map(formatSaveError));
          if (cause) causes.set(outcome, cause);
          answered.push(outcome);
        }
      } else {
        // Sent, and its answer never came back: the org may hold its rows.
        // Answered failed all the same, the rows after it in their places,
        // but said first, so the run's file names the call until a sweep
        // settles it: answered alone, it read as a call that created nothing.
        // Each row says so, as a seed's does: its error alone read as a row
        // the org refused, which nothing wrote.
        thrown = retryResult.error ?? new Error(failureMessage);
        const words = retryResult.error ? messageThrown(retryResult.error) : failureMessage;
        const broke = whatTheWriteLeft(retryResult.error) === 'may-have-written';
        if (broke) calls?.broken?.(objectName, operation, batch.length);
        answered.push(
          ...batch.map(() => ({
            success: false as const,
            errors: [
              broke
                ? mayHaveBeenWrittenWords(words, operation === 'update' || operation === 'delete')
                : words,
            ],
          })),
        );
      }
      const taken = await this.linksTaken(
        calls,
        objectName,
        batch,
        answered,
        part.map((index) => at?.[index] ?? index),
      );
      let told = taken;
      if (kept.length > part.length) {
        const placed = new Map(part.map((index, k) => [index, taken[k]]));
        told = kept.map(
          (index) => placed.get(index) ?? emptied.get(index) ?? nothingToSend(rowsAt([index])[0]),
        );
      }
      calls?.answered(objectName, operation, told, placesOf(kept));
      return { answers: taken, raw, ...(thrown === undefined ? {} : { thrown }) };
    };
    /**
     * An update some fields of which the target keeps (`WriterCalls.leaves`),
     * held to the read made right before it: a record someone changed since is
     * refused by the org alone, read again, what is theirs taken out of its
     * row, and sent what is left of it (`updateUnlessChanged`).
     */
    const sendHeld = async (part: readonly number[]): Promise<CallAnswered | 'stop'> => {
      const had = new Map(rowsAt(part).map((row) => [row, Object.keys(row).length]));
      /** Whether all a row was to give is the target's by now. */
      const emptied = (row: Record<string, unknown>): boolean =>
        Object.keys(row).length === 1 && (had.get(row) ?? 1) > 1;
      const answers = new Map<number, OperationOutcome>();
      /** The items of the last read, until a call of them goes. */
      let kept: readonly number[] | undefined;
      const read = async (these: readonly number[]): Promise<RecordsRead<number, 'filled'>> => {
        if (kept) calls?.unsent?.(objectName, operation);
        kept = undefined;
        const refused = await keep(these);
        if (refused) {
          these.forEach((index, k) => answers.set(index, refused[k]));
          throw new Error(refused[0]?.errors[0]);
        }
        kept = these;
        const { began = monotonicNow(), modified } = calls?.read?.(objectName) ?? {};
        return {
          began,
          of: new Map(
            these.map((index) => {
              const [row] = rowsAt([index]);
              return [
                index,
                {
                  at: modified?.get(String(row.Id).slice(0, 15)) ?? Number.NaN,
                  ...(emptied(row) ? { theirs: 'filled' as const } : {}),
                },
              ];
            }),
          ),
        };
      };
      const outcomes = await updateUnlessChanged<number, { errors?: unknown }, 'filled'>({
        rows: part,
        clock: this.clock,
        ...(this.deps.signal ? { signal: this.deps.signal } : {}),
        readAgain: read,
        send: async (these, condition) => {
          const came = await go(these, condition, kept);
          kept = undefined;
          if (came === 'stop') return undefined;
          these.forEach((index, k) => {
            answers.set(index, came.answers[k] ?? noAnswer(came.answers.length, these.length));
          });
          if (came.thrown !== undefined) throw came.thrown;
          return came.raw;
        },
      });
      if (kept) calls?.unsent?.(objectName, operation);
      for (const [index, outcome] of outcomes) {
        if ('theirs' in outcome) answers.set(index, nothingToSend(rowsAt([index])[0]));
        else if ('changing' in outcome) {
          answers.set(index, { success: false, errors: [CHANGED_EACH_TIME] });
        }
      }
      const settled = part.flatMap((index) => answers.get(index) ?? []);
      return settled.length < part.length ? 'stop' : { answers: settled, raw: [] };
    };
    /**
     * One call of the items at `part`: an outcome per row the org answered,
     * or `'stop'` when the cancel came before it went, or before it was tried
     * again.
     */
    const send = async (
      part: readonly number[],
    ): Promise<{ answers: OperationOutcome[] } | 'stop'> => {
      if (operation === 'update' && calls?.leaves && calls.read) return sendHeld(part);
      // What the call writes over, kept before it goes: a call that could
      // not keep it is not sent, its rows refused with why, and the next
      // call is tried as it comes.
      if (operation === 'delete') return go(part);
      const rows = rowsAt(part);
      const before = await this.keptBefore(calls, objectName, operation, rows, externalIdField);
      if (before.refused) return { answers: before.refused };
      if (this.deps.signal?.aborted) return 'stop';
      if (before.emptied.size === 0) return go(part);
      for (const [k, answer] of before.emptied) emptied.set(part[k], answer);
      const going = part.filter((index) => !emptied.has(index));
      if (going.length === 0) {
        return { answers: this.nothingSent(calls, objectName, operation, before.emptied) };
      }
      const came = await go(going, undefined, part);
      if (came === 'stop') return came;
      return { answers: amongThe(before.emptied, part.length, came.answers) };
    };
    if (once) return this.sendOnce(objectName, items.length, send);
    if (this.deps.splitOnLimits !== true) {
      return this.sendInBatches(objectName, items.length, batchSize, send);
    }
    // As many rows as go in a job come here once a limit cut the object: each
    // call is one more than the job, and none goes by a batch size, a REST
    // call's own. Rows sent again (`at`) were priced when a job refused them.
    // Emails that name their task were to go in no job.
    const inPlaceOfAJob =
      at === undefined &&
      this.goAsAJob(operation, items.length) &&
      !nameTheirTasks(objectName, items as unknown as Array<Record<string, unknown>>);
    const rows = Array.from<OperationOutcome | undefined>({ length: items.length });
    /** What the org answered an item it refused for a limit, or for another of its call, while it waits to go again smaller. */
    const refusedForALimit = new Map<number, OperationOutcome>();
    const { stopped } = await sendSplittingOnLimits<number, OperationOutcome>(
      items.map((_, index) => index),
      {
        key: callKeyOf(objectName, operation),
        sizes: this.splitting.sizes,
        allowance: this.splitting.allowance,
        maxSize: inPlaceOfAJob
          ? REST_CALL_MAX
          : Math.min(Math.max(1, Math.floor(batchSize) || 1), REST_CALL_MAX),
        ...(inPlaceOfAJob ? { pricedAs: 'job' as const } : {}),
        ...(refusedIn
          ? {
              refusedIn: {
                from: BULK_CHUNK,
                answers: refusedIn.answers,
                ...(refusedIn.cause ? { cause: refusedIn.cause } : {}),
              },
            }
          : {}),
        beforeEachSend: async () => {
          await this.deps.pauseGate?.whilePaused(this.deps.signal);
          return this.deps.signal?.aborted || this.lineRefused ? 'stop' : undefined;
        },
        send,
        limited: (answer, index) => {
          const cause = answer === undefined ? undefined : causes.get(answer);
          if (cause && answer) refusedForALimit.set(index, answer);
          return cause;
        },
        refusedWithOthers: (answer, index) => {
          if (!answer || !refusedForWantOfAnAddress(objectName, answer.errors)) return false;
          refusedForALimit.set(index, answer);
          return true;
        },
        settle: (part, answers, again) => {
          part.forEach((index, k) => {
            if (again.has(k)) return;
            // One answer per item sent is what the API gives; an item it gave
            // none for failed.
            rows[index] = answers[k] ?? noAnswer(answers.length, part.length);
          });
        },
        // The refusal as it comes. What follows it — a record on its own,
        // smaller calls, or none when the allowance pays for none — is logged
        // once the write ends (`loggingLimitCost`), and the object's result
        // says it (`limitNotes`).
        onFirstRefusal: (report) =>
          this.deps.log(
            `[WARN] ${operation} ${objectName}: ` +
              `${report.automation ?? "the target's automation"} hit ` +
              `${report.limit ?? 'a Salesforce limit'} on a call of ${report.from}`,
          ),
      },
    );
    if (stopped) {
      // The items the org refused for a limit and that waited to go again
      // are answered as it refused them; the others were never sent.
      for (const index of [...stopped.part, ...stopped.rest]) {
        const refusal = refusedForALimit.get(index);
        if (refusal && rows[index] === undefined) rows[index] = refusal;
      }
      throw new WriteCancelledError(objectName, settledPrefix(rows));
    }
    return settledPrefix(rows);
  }

  /**
   * The REST calls of a writer not built to split on limits, as every writer
   * sent them before a Sync run's did: `batchSize` items a call, one after
   * the other, each answer taken as it came, a refusal for a limit included.
   * A pause holds the write between two calls, and a cancel ends it with
   * what the calls before it wrote.
   */
  private async sendInBatches(
    objectName: string,
    count: number,
    batchSize: number,
    send: (part: readonly number[]) => Promise<{ answers: OperationOutcome[] } | 'stop'>,
  ): Promise<OperationOutcome[]> {
    // A batch size of none sends a record a call, never empty calls without end.
    const size = Math.max(1, Math.floor(batchSize) || 1);
    const outcomes: OperationOutcome[] = [];
    for (let i = 0; i < count; i += size) {
      if (i > 0) {
        await this.deps.pauseGate?.whilePaused(this.deps.signal);
        if (this.deps.signal?.aborted) throw new WriteCancelledError(objectName, outcomes);
      }
      const reply = await send(Array.from({ length: Math.min(size, count - i) }, (_, k) => i + k));
      if (reply === 'stop') throw new WriteCancelledError(objectName, outcomes);
      outcomes.push(...reply.answers);
    }
    return outcomes;
  }

  /**
   * The calls of a write each row of which goes once (`UpdateOptions.sendOnce`):
   * {@link REST_CALL_MAX} items a call, one after the other, nothing waited
   * on between them but a cancel, which ends it with what the calls before
   * it wrote.
   */
  private async sendOnce(
    objectName: string,
    count: number,
    send: (part: readonly number[]) => Promise<{ answers: OperationOutcome[] } | 'stop'>,
  ): Promise<OperationOutcome[]> {
    const outcomes: OperationOutcome[] = [];
    for (let i = 0; i < count; i += REST_CALL_MAX) {
      if (i > 0 && this.deps.signal?.aborted) throw new WriteCancelledError(objectName, outcomes);
      const part = Array.from({ length: Math.min(REST_CALL_MAX, count - i) }, (_, k) => i + k);
      const reply = await send(part);
      if (reply === 'stop') throw new WriteCancelledError(objectName, outcomes);
      outcomes.push(...reply.answers);
    }
    return outcomes;
  }

  /**
   * One REST result as an outcome. The first error is the one reported, now
   * with its status code — the code is what says a row already exists — and
   * every error, with the records a duplicate rule matched, decides whether
   * the target named the record it already holds. Every error goes with it,
   * with the fields it named, when one named a field (`errorDetails`).
   */
  private restOutcome(objectName: string, r: JsforceResult): OperationOutcome {
    // An upsert's answer says whether it created the record or updated it:
    // dropped, the audit trail could only count the records as "upserted".
    if (r.success) return { id: r.id, success: true, errors: [], ...createdOf(r) };
    const errors: unknown[] = r.errors ?? [];
    const read = toSaveOutcome({ success: false, errors }, objectName);
    const outcome: OperationOutcome = {
      id: r.id,
      success: false,
      errors: [read.errors[0] ?? 'Unknown error'],
      ...detailsOf(errors.map(saveErrorDetail)),
      // What a duplicate rule matched the row on, by the fields' names.
      ...(read.duplicateMatchIds
        ? { duplicateMatch: read.duplicateMatch ?? { fields: [], rules: [] } }
        : {}),
    };
    const existing = existingRecordOf(read, this.deps.keyPrefixOf?.(objectName));
    if (existing.kind === 'linked') return { ...outcome, existingId: existing.id };
    const matched = new Set(read.duplicateMatchIds).size;
    return existing.kind === 'unidentified' && matched > 1
      ? { ...outcome, matchedSeveral: matched }
      : outcome;
  }
}
