/**
 * How a Seed run writes the records of one object: the panel's write path,
 * which the command line takes too.
 *
 * Past {@link STREAMING_THRESHOLD} records, one Bulk API 2.0 job whose records
 * are gathered a chunk at a time, the cancel looked at between two, and
 * uploaded once (`ChunkedBulkExecutor`). Past the Bulk API threshold — 200 by
 * default, `RobustnessConfig.bulk.threshold` — one Bulk API job. Either way,
 * an object an active duplicate rule watches goes through REST, however many
 * records it holds: a job carries no header that lets the rule's matches be
 * saved, and the rule refuses such a job's records wholesale. Under the
 * threshold, REST calls of `batchSize` records, each tried again on what a
 * retry can cure. A cancel stops the write before its next call, or aborts a
 * job still open.
 *
 * The command line wrote by REST alone, 200 records a call, whatever the
 * object held: a seed of 10 500 records took 53 calls where the panel opened
 * one job, and the panel's bulk path, its job limits and its chunked upload
 * were never run outside the editor.
 *
 * Whatever the path, the records the org refused because it could not lock
 * a record their insert needed go again through REST, alone, after a wait
 * that doubles each time, three times at most (`lockedRows`), and the
 * object's result says so.
 *
 * A REST call the target's automation refused for a Salesforce limit goes
 * again smaller, as Forge's do (`sendSplittingOnLimits`): a trigger that ran
 * a query per record passed the 100 a transaction allows on a call of 200,
 * and Salesforce rolled the whole call back, so a seed into such an org wrote
 * none of the object. A record of the call goes on its own first, then the
 * rest in calls half as large, the size kept for the rest of the run on that
 * object. Every call more than calls of `batchSize` would have taken is paid
 * out of the run's allowance (`SeedInsertDeps.splitAllowance`), and the
 * object's result says who hit what, the size it went at and the calls it
 * cost. A call that threw once its tries were spent — the retry tries again
 * only the codes the org answers when it refused the call whole — may have
 * written: none of its records is sent again, whatever its words. One that
 * broke once it was out (`whatTheWriteLeft`) is left under way in the run's
 * file, and its records say the org may hold them.
 *
 * A Bulk API job hands a trigger its records 200 at a time, a size no one
 * sets, and a trigger past a limit on 200 has each such chunk refused whole:
 * a seed of 250 into a target whose trigger ran two queries per record wrote
 * the 50 of the job's last chunk and left 200 refused, where the same seed
 * through REST wrote them all. The records a job was refused so, by the words
 * of their own one error, go again through REST as the records of a call of
 * 200 refused (`SplitRun.refusedIn`), before those refused for a lock: a
 * record on its own first, then in calls half as large, never at 200, out of
 * the same allowance. Each is answered in its place; one the cancel left
 * unsent keeps the job's answer. The next records of the object open no job
 * the trigger is known to refuse again: they go through REST at the size
 * learnt, as Forge sends them, as long as the allowance pays for them all
 * (`jobGoesByRest`). The object's result says how many were
 * written so — counted once the records refused for a lock went again too —
 * and what a stop left of them, before what the calls cost. A record refused
 * there is not counted: the pass of the object without the fields a rule
 * refused may write it, as a job again, and a line that counted it said
 * "still refused" of records the run wrote, and counted them twice.
 */

import {
  limitCauseOf,
  recordWriteHeaders,
  SF_LIMITS,
  type GovernorLimitCause,
  type SeedLimitCost,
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
  type CallKey,
  type LimitSplitting,
  type SmallerCalls,
} from '../../core/common/governorLimit.js';
import { nameTheirTasks } from '../../core/connection/emailsTogether.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import type {
  BulkApiConnection,
  BulkApiExecutorDeps,
  BulkExecutionResult,
} from '../../core/engine/BulkApiExecutor.js';
import type { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { ChunkedBulkExecutor } from '../../core/engine/ChunkedBulkExecutor.js';
import { MAY_HAVE_BEEN_WRITTEN, mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import {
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
import type { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { messageThrown } from '../../core/common/extractErrorMessage.js';
import {
  bulkSaveErrorDetail,
  recordErrorText,
  saveErrorDetail,
} from '../../core/common/existingRecordMatch.js';
import type { InsertedRow, InsertResult } from './SeedOrchestrator.js';
import {
  objectsUnderDuplicateRules,
  STANDARD_DUPLICATE_RULE_OBJECTS,
} from './seedDuplicateRules.js';

/** Records of one object past which the write goes as one job uploaded a chunk at a time. */
export const STREAMING_THRESHOLD = 10_000;

/**
 * What a record of a REST call that threw where it may have written is told,
 * after what it threw (`whatTheWriteLeft`): the words Sync's writer gives one
 * too, kept with them.
 */
export { MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';

/** The most records one REST call takes: the records refused for a lock go again so. */
const REST_CALL_MAX = SF_LIMITS.REST_API_BATCH_SIZE;

/**
 * Whether the org refused a record because it could not lock a record the
 * insert needed, by an answer of the record's own: a call the org failed
 * whole is tried again by the run's retry, and its records carry no code.
 */
function refusedForTheLock(row: InsertedRow): boolean {
  return (
    row.id === undefined &&
    row.error !== undefined &&
    (row.errorDetails?.length ?? 0) > 0 &&
    refusedForALock([row.error], row.errorDetails)
  );
}

/** A record still refused for a lock after its last send, saying how many times it went. */
function stillLocked(row: InsertedRow, times: number): InsertedRow {
  return row.error === undefined ? row : { ...row, error: withStillLockedNote(row.error, times) };
}

/** The ids of the records created and the errors of the others, in the order of `rows`. */
function answeredBy(rows: readonly InsertedRow[]): Pick<InsertResult, 'successIds' | 'errors'> {
  return {
    successIds: rows.flatMap((row) => (row.id === undefined ? [] : [row.id])),
    errors: rows.flatMap((row) => (row.error === undefined ? [] : [row.error])),
  };
}

/**
 * What a Bulk API job answered for each record, in the order sent, its
 * refusals read with the code and fields of their `sf__Error`
 * (`bulkSaveErrorDetail`): what a row refused on a field a validation rule
 * named is sent again from. Nothing when the job's answer cannot be laid on
 * the records one for one — a row matched to none, a record written without
 * its id said — or when the cancel aborted it: a row is never sent again on a
 * guess. An upload of more than {@link STREAMING_THRESHOLD} records is read
 * so too, its answer saying no failure apart from its outcomes.
 */
export function bulkRows(
  result: Pick<BulkExecutionResult, 'outcomes' | 'unmatchedIds'> & {
    aborted?: boolean;
    failures?: BulkExecutionResult['failures'];
  },
  sent: number,
): InsertedRow[] | undefined {
  if (result.aborted || result.outcomes.length !== sent || (result.unmatchedIds?.length ?? 0) > 0) {
    return undefined;
  }
  if ((result.failures ?? []).some((failure) => failure.recordIndex < 0)) return undefined;
  const rows: InsertedRow[] = new Array<InsertedRow>(sent);
  for (const outcome of result.outcomes) {
    if (outcome.recordIndex < 0 || outcome.recordIndex >= sent) return undefined;
    if (outcome.success) {
      if (!outcome.id) return undefined;
      rows[outcome.recordIndex] = { id: outcome.id };
    } else {
      const error = outcome.error ?? 'Unknown error';
      const detail = bulkSaveErrorDetail(error);
      rows[outcome.recordIndex] = { error, ...(detail ? { errorDetails: [detail] } : {}) };
    }
  }
  return rows.every((row) => row !== undefined) ? rows : undefined;
}

/** What a seed writes through: the org's REST API, its Bulk API, and its duplicate rules. */
export interface SeedInsertConnection extends BulkApiConnection {
  sobject: (objectApiName: string) => {
    create: (
      records: Record<string, unknown>[],
      options: { headers: Record<string, string> },
    ) => Promise<unknown>;
  };
  query: (soql: string) => PromiseLike<{ records: Array<Record<string, unknown>> }>;
}

/** What {@link seedInsert} writes with. */
export interface SeedInsertDeps {
  conn: SeedInsertConnection;
  /** Records of one insert past which it goes as a Bulk API job (`RobustnessConfig.bulk.threshold`). */
  bulkThreshold: number;
  /** The Bulk API job limiter of the run. */
  bulkManager: BulkApiManager;
  /** How a REST call the org failed on is tried again. */
  retry: RetryableOperation;
  /** The run's cancel. */
  signal: AbortSignal;
  /** Who the log lines are of: `seed:execute <operation>` in the panel. */
  label: string;
  /** A line for the run's log: an object sent through REST for a duplicate rule, a rule not read. */
  log: (line: string) => void;
  /** Told as a bulk insert goes: the records processed of the insert's, and what it is. */
  onProgress: (processed: number, total: number, step: string) => void;
  /**
   * Told of each call before it goes — a REST call, a Bulk API job, said again
   * with its id once the org has opened it — and of the records it created
   * once it answers, none included. An object a duplicate rule sends through
   * REST goes in many calls inside one insert, and its records were kept once
   * the insert returned: a window closed during it kept none of the calls
   * already answered; and a job still running when the window closed was
   * named nowhere, though it wrote all its records.
   */
  calls?: SeedInsertCalls;
  /**
   * Waits out the delay before the records the org refused for a lock are
   * sent again. Absent, a timer the run's cancel cuts short.
   */
  wait?: (ms: number) => Promise<void>;
  /**
   * The smaller calls the run may send when the target's automation refuses
   * a call for a Salesforce limit, from the daily requests its gate read of
   * the target (`splitAllowanceAnswerOf`): half of what they leave past what
   * the seed was priced at, 2 000 at most. Absent — a gate that could not
   * read them — the run allows itself 2 000, as a clone does.
   */
  splitAllowance?: number;
}

/** See {@link SeedInsertDeps.calls}. */
export interface SeedInsertCalls {
  /**
   * A call of `rows` records of an object is about to go; `call.job` once the
   * org opened its job, `call.sent` the records a REST call sends.
   *
   * @returns The promise of its line in the run's file: the call goes, or the
   *   job is closed, once it is written; nothing for a hook that keeps none.
   */
  sending(
    objectApiName: string,
    rows: number,
    call?: { job?: string; sent?: ReadonlyArray<Record<string, unknown>> },
  ): CallLine;
  /** The call answered: the records it created, none included. */
  answered(objectApiName: string, ids: readonly string[]): void;
  /**
   * The REST call broke once it was out (`whatTheWriteLeft`): its answer never
   * came back, and the org may hold its records. Kept named until a sweep
   * settles it, whatever the run sends after it (`SyncRunKept.brokenCalls`).
   */
  broken?(objectApiName: string, rows: number): void;
}

/** The orchestrator's `insert`, the panel's and the command line's. */
export type SeedInsert = (
  orgId: string,
  objectApiName: string,
  records: Record<string, unknown>[],
  batchSize: number,
) => Promise<InsertResult>;

/** The size a call of `batchSize` goes at: one record at least, a REST call's 200 at most. */
function callSizeOf(batchSize: number): number {
  return Math.min(Math.max(1, Math.floor(batchSize) || 1), REST_CALL_MAX);
}

/** The key the sizes and the notes of an object's inserts are kept under. */
function insertKey(objectApiName: string): CallKey {
  return { objectApiName, op: 'insert' };
}

/**
 * The limit the org refused a record for, with the trigger its words name
 * (`limitCauseOf`): read from the record's own errors, as the org answered
 * it. Nothing for a record written, refused for anything else, or of a call
 * that threw — which answers no record of its own, and may have written.
 */
function limitOf(row: InsertedRow | undefined): GovernorLimitCause | undefined {
  if (row === undefined || row.id !== undefined || !row.errorDetails) return undefined;
  return limitCauseOf(row.errorDetails.map((detail) => detail.message));
}

/**
 * What became, over the run, of the records of an object a Bulk API job was
 * refused for a limit of the target's automation and that went again through
 * REST, counted on each record's last answer once the insert is through — a
 * send for a lock included —, and only so far as no later pass of the object
 * can change it: written, answered by a call that broke once sent, or left
 * refused when the run was stopped, as the job refused them or as a REST call
 * refused them again. A record refused there is not counted: the pass of the
 * object without the fields a rule refused may write it, as a job again, and
 * counted then it would be counted twice, or said refused once written.
 */
interface JobRowsAgain {
  written: number;
  mayHaveWritten: number;
  leftAsTheJobRefused: number;
  leftAsACallRefused: number;
  /** The limit the first of them was refused for, and the trigger it named. */
  cause?: GovernorLimitCause;
}

/**
 * Of one insert, the records a job was refused for a limit that went to
 * REST: their places among the insert's, and how many the cancel left.
 */
interface RowsAgain {
  at: readonly number[];
  leftAsTheJobRefused: number;
  leftAsACallRefused: number;
  cause?: GovernorLimitCause;
}

/** A count of an object's records with what they are, read as a list: `99 left as the job refused them`. */
function counted(count: number, what: string): string[] {
  return count > 0 ? [`${count} ${what}`] : [];
}

/** Whether a record's answer is that of a REST call that broke once sent: see {@link MAY_HAVE_BEEN_WRITTEN}. */
function mayHaveBeenWritten(row: InsertedRow): boolean {
  return row.id === undefined && row.error?.endsWith(MAY_HAVE_BEEN_WRITTEN) === true;
}

/**
 * The line of an object some of whose records a job was refused for a limit
 * went again (see {@link JobRowsAgain}): what they were written as, and what
 * the stop left of them. Nothing when none of them was written so, nor left
 * by a stop: the cost line says how they were sent.
 */
function jobRowsAgainLine(objectApiName: string, again: JobRowsAgain): string | undefined {
  const sent = again.written + again.mayHaveWritten;
  const left = again.leftAsTheJobRefused + again.leftAsACallRefused;
  if (sent + left === 0) return undefined;
  return (
    `${objectApiName}: records a Bulk API job was refused for a Salesforce limit of the ` +
    `target's automation, ${BULK_CHUNK} at a time as a job hands them to a trigger, go again ` +
    `through REST in smaller calls: ${again.written} written` +
    (again.mayHaveWritten > 0
      ? `, ${again.mayHaveWritten} in a call that broke once sent: the org may hold them`
      : '') +
    (left > 0
      ? `; the run was stopped before ${left}${sent > 0 ? ' more' : ''} were written: ` +
        [
          ...counted(again.leftAsTheJobRefused, 'left as the job refused them'),
          ...counted(again.leftAsACallRefused, 'left as a REST call refused them again'),
        ].join(', ')
      : '') +
    '.'
  );
}

/** {@link jobRowsAgainLine} in figures: nothing where it says nothing. */
function jobRowsFigures(again: JobRowsAgain): SeedLimitCost['jobRowsAgain'] {
  const { written, mayHaveWritten, leftAsTheJobRefused, leftAsACallRefused } = again;
  const left = leftAsTheJobRefused + leftAsACallRefused;
  return written + mayHaveWritten + left > 0 ? { written, mayHaveWritten, left } : undefined;
}

/**
 * What an object's result says of the calls a limit of the target's
 * automation refused, over the run so far: what the records a Bulk API job
 * was refused so were written as through REST, and what a stop left; which
 * trigger hit which limit on a call of how many, the size it went at and the
 * calls that cost; the records kept from smaller calls once the allowance
 * was spent; and, for a record refused though sent on its own, what to fix.
 * The cost said only once a record of it was settled after a refusal. As a
 * removal says them (`deleteLimitNotes`), its object named first, as the
 * object's other notes. Given with every insert of the object as its whole
 * account (`InsertResult.limitNotes`), which the object's result says once.
 */
function limitNotesOf(
  objectApiName: string,
  report: SmallerCalls | undefined,
  splitting: LimitSplitting,
  jobRows: JobRowsAgain | undefined,
): string[] {
  const jobLine = jobRows && jobRowsAgainLine(objectApiName, jobRows);
  const notes = jobLine === undefined ? [] : [jobLine];
  if (!report || report.rows + report.alone + report.notSplit + report.keptWhole === 0) {
    return notes;
  }
  const key = insertKey(report.objectApiName);
  notes.push(`${report.objectApiName}: ${smallerCallsNote(report)}`);
  if (report.notSplit > 0) {
    notes.push(notSplitNote(report.notSplit, allowedFor(splitting.allowance, key), 'run'));
  }
  if (report.keptWhole > 0) notes.push(GOVERNOR_LIMIT_KEPT_WHOLE);
  else if (report.alone > 0) notes.push(GOVERNOR_LIMIT_ALONE);
  return notes;
}

/**
 * The rows settled in the order of the records, up to the first that was
 * not: a call stopped leaves unsent the records from its own on, and an
 * answer is never given a record it is not of.
 */
function settledRows(rows: ReadonlyArray<InsertedRow | undefined>): InsertedRow[] {
  const first = rows.findIndex((row) => row === undefined);
  return (first === -1 ? rows : rows.slice(0, first)) as InsertedRow[];
}

/** The write path of a seed: see the module's comment. */
export function seedInsert(deps: SeedInsertDeps): SeedInsert {
  const { conn, bulkManager, retry, signal, label } = deps;
  const bulkExecutor = new BulkApiExecutor(deps.bulkThreshold);
  // An object an active duplicate rule watches goes through REST, whose
  // header lets the rule's matches be saved, rather than as a Bulk API job,
  // which carries none (`objectsUnderDuplicateRules`). Read once for the run.
  let duplicateRules: Promise<ReadonlySet<string> | undefined> | undefined;
  const watchedByDuplicateRule = async (
    objectApiName: string,
    count: number,
    batchSize: number,
  ): Promise<boolean> => {
    duplicateRules ??= objectsUnderDuplicateRules(conn).then((ruled) => {
      if (!ruled) {
        deps.log(
          `[WARN] ${label}: the org's duplicate rules could not be read: ` +
            'an object of more than the Bulk API threshold goes as a Bulk API job, which a ' +
            'duplicate rule may refuse',
        );
      }
      return ruled;
    });
    const ruled = await duplicateRules;
    // Not read — the query needs View Setup and Configuration — the objects
    // the standard rules watch go through REST all the same: the job sent
    // them past rules nobody could see, and said so only in the log.
    if (ruled === undefined) {
      if (!STANDARD_DUPLICATE_RULE_OBJECTS.has(objectApiName)) return false;
      deps.log(
        `[INFO] ${label}: ${objectApiName} goes through REST: the duplicate rules could not be ` +
          'read, and a standard rule watches it',
      );
      return true;
    }
    const watched = ruled.has(objectApiName);
    if (watched) {
      deps.log(
        `[INFO] ${label}: ${objectApiName} goes through REST: an active ` +
          'duplicate rule watches it, which a Bulk API job cannot waive' +
          // Past the streaming threshold, the calls are many: said, as they take longer.
          (count > STREAMING_THRESHOLD
            ? ` — ${count} records in ${Math.ceil(count / Math.max(1, batchSize))} calls, slower than one job`
            : ''),
      );
    }
    return watched;
  };

  /**
   * The sizes the run's calls go at and the smaller calls it allows itself,
   * shared by every object and every slice it inserts: a size a limit called
   * for is kept for the rest of the run on that object.
   */
  const splitting = limitSplitting(deps.splitAllowance);

  /**
   * The line of a call the run's file refused, once one was
   * (`RunFileLineError`): no call goes after it, as after a cancel.
   */
  let lineRefused: RunFileLineError | undefined;

  /**
   * Insert `records` through REST, in calls of `batchSize` records — or of
   * the size a limit of the target's automation called for on the object
   * (`sendSplittingOnLimits`) — each tried again on what a retry can cure,
   * and answer for each record in order: what a row refused on fields a
   * validation rule named is sent again without them from. `stopped` when
   * the cancel came before a call: the rows are those of the records before
   * it, one the org refused for a limit and that waited to go again smaller
   * as the org refused it.
   *
   * Given `refusedIn`, the records are those a Bulk API job was refused for a
   * limit, with what it answered each: they go as the records of a call of
   * {@link BULK_CHUNK} refused, never at that size (`SplitRun.refusedIn`),
   * and each waits to go with the job's answer, which one the cancel left
   * unsent keeps. `left` names the records the cancel left waiting to go:
   * `byJob` as the job refused them, `byCall` as a REST call refused them
   * again, waiting to go in a smaller one.
   */
  const sendThroughRest = async (
    objectApiName: string,
    records: Record<string, unknown>[],
    batchSize: number,
    refusedIn?: { answers: readonly InsertedRow[]; cause?: GovernorLimitCause },
    inPlaceOfAJob = false,
  ): Promise<{
    rows: InsertedRow[];
    stopped?: true;
    left: { byJob: ReadonlySet<number>; byCall: ReadonlySet<number> };
  }> => {
    /** The records the cancel left waiting to go, answered as the org last refused them. */
    const left = { byJob: new Set<number>(), byCall: new Set<number>() };
    // A cancel stops the insert before each call, with what the calls
    // before it created: the rest of a large object used to be inserted
    // after the seed was cancelled. The first call included, as in the
    // writer Sync writes through: the run looks at the cancel just before it
    // inserts, and nothing between the two waits today, but a cancel that
    // came between them would still send a call. The calls after it are
    // looked at by `beforeEachSend`. Records a job refused keep its answer.
    if (signal.aborted) {
      if (!refusedIn) return { rows: [], stopped: true, left };
      records.forEach((_, index) => left.byJob.add(index));
      return { rows: [...refusedIn.answers], stopped: true, left };
    }
    const rows = Array.from<InsertedRow | undefined>({ length: records.length });
    /**
     * What the org answered a record it refused for a limit, while it waits
     * to go again smaller: a job's answer first, for the records it refused.
     */
    const refusedForALimit = new Map<number, InsertedRow>(
      (refusedIn?.answers ?? []).map((answer, index): [number, InsertedRow] => [index, answer]),
    );
    const { stopped } = await sendSplittingOnLimits<number, InsertedRow>(
      records.map((_, index) => index),
      {
        key: insertKey(objectApiName),
        sizes: splitting.sizes,
        allowance: splitting.allowance,
        // The batch size is a REST call's: a job never went by it.
        maxSize: inPlaceOfAJob ? REST_CALL_MAX : callSizeOf(batchSize),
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
        beforeEachSend: () => (signal.aborted || lineRefused ? 'stop' : undefined),
        send: async (part) => {
          const batch = part.map((index) => records[index]);
          // Kept before it goes, each smaller call as its own: a run killed
          // during one names that call and its records, none other. The
          // call waits for its line to be on the disk: put in the file's
          // queue and left, the line came after the call, and a run killed
          // in between named nothing of it.
          try {
            await deps.calls?.sending(objectApiName, batch.length, { sent: batch });
          } catch (err: unknown) {
            // Its line refused, the call is not sent, nor any after it.
            if (!(err instanceof RunFileLineError)) throw err;
            lineRefused ??= err;
            return 'stop';
          }
          let tries = 0;
          const retryResult = await retry.execute(async () => {
            // Said again before each try after the first, once its wait is
            // over: the call's line is dated when it last went, and a sweep
            // of a run killed during it looks a minute past that. Dated by
            // its first try alone, a call tried again after a wait wrote past
            // the window the sweep looked through, and was settled all the same.
            if (tries++ > 0) {
              await deps.calls?.sending(objectApiName, batch.length, { sent: batch });
            }
            // Seeded rows are invented and land in an org that may already
            // hold rows like them — a duplicate rule stops exactly that. Forge
            // learnt it in 1.25.3 and Sync in 1.28.0; a hundred seeded
            // contacts were refused here for want of the same header. A
            // unique index still refuses, which is right.
            return conn
              .sobject(objectApiName)
              .create(batch, { headers: recordWriteHeaders() }) as Promise<
              Array<{ success: boolean; id?: string; errors?: Array<{ message: string }> }>
            >;
          });
          // The line of a try after the first refused: that try was not sent.
          if (retryResult.error instanceof RunFileLineError) {
            lineRefused ??= retryResult.error;
            return 'stop';
          }
          // The call failed and the cancel came before it was tried again:
          // none of it was created, and nothing after it is sent.
          if (retryResult.cancelled) {
            deps.calls?.answered(objectApiName, []);
            return 'stop';
          }
          if (retryResult.success && retryResult.result) {
            const created: string[] = [];
            const answers = retryResult.result.map((r): InsertedRow => {
              if (r.success && r.id) {
                created.push(r.id);
                return { id: r.id };
              }
              const error = recordErrorText(r.errors);
              return { error, errorDetails: (r.errors ?? []).map(saveErrorDetail) };
            });
            deps.calls?.answered(objectApiName, created);
            return { answers };
          }
          // The whole call is lost, not one record: the errors are what
          // SeedOrchestrator reports as recordsFailed, so a single one made
          // a 180-record wipe-out read as "1 failed". It threw once its tries
          // were spent: its records carry no answer of their own, which no
          // limit is read from, and none of them goes again.
          const failMsg = retryResult.error
            ? messageThrown(retryResult.error)
            : 'Insert failed after retries';
          if (whatTheWriteLeft(retryResult.error) === 'may-have-written') {
            // Sent, and its answer never came back: the org may hold any of
            // its records. Not answered "nothing created" — the run's file
            // keeps the call under way, as Forge keeps one, and a run cut
            // short now names it — and each record says it may be there.
            // Said broken, the call stays named past the calls after it and
            // the run's end, until a sweep settles it.
            deps.calls?.broken?.(objectApiName, batch.length);
            return {
              answers: batch.map((): InsertedRow => ({
                error: mayHaveBeenWrittenWords(failMsg),
              })),
            };
          }
          // Answered as Sync's writer answers a call that failed: with nothing created.
          deps.calls?.answered(objectApiName, []);
          return { answers: batch.map((): InsertedRow => ({ error: failMsg })) };
        },
        limited: (answer, index) => {
          const cause = limitOf(answer);
          if (cause && answer) refusedForALimit.set(index, answer);
          return cause;
        },
        settle: (part, answers, again) => {
          part.forEach((index, at) => {
            if (again.has(at)) return;
            // One answer per record sent is what the API gives; a record it
            // gave none for failed.
            rows[index] = answers[at] ?? {
              error:
                `No result returned for the record: the org answered ${answers.length} ` +
                `of the ${part.length} records of its call`,
            };
          });
        },
        // The refusal alone: what follows it — a record on its own, smaller
        // calls, or none when the allowance pays for none — is the object's
        // result's to say. A job's chunk is said as such: no call of that
        // size went, and no batch size makes one smaller.
        onFirstRefusal: (report) =>
          deps.log(
            `[WARN] ${label}: ${report.objectApiName}: ` +
              `${report.automation ?? "the target's automation"} hit ` +
              `${report.limit ?? 'a Salesforce limit'} on ` +
              (refusedIn ? `a Bulk API job's chunk of ${report.from}` : `a call of ${report.from}`),
          ),
      },
    );
    if (stopped) {
      // The records the org refused for a limit and that waited to go again
      // are refused as it refused them — a job's as the job did —; the
      // others were never sent.
      for (const index of [...stopped.part, ...stopped.rest]) {
        const refusal = refusedForALimit.get(index);
        if (refusal && rows[index] === undefined) {
          rows[index] = refusal;
          (refusal === refusedIn?.answers[index] ? left.byJob : left.byCall).add(index);
        }
      }
      return { rows: settledRows(rows), stopped: true, left };
    }
    return { rows: settledRows(rows), left };
  };

  /**
   * By object, what became of the records a Bulk API job was refused for a
   * limit and that went again through REST, over every insert of the run:
   * the object's result says it once, as its whole account.
   */
  const jobRowsAgain = new Map<string, JobRowsAgain>();

  /**
   * `answer` with the object's whole account of the limits its calls met over
   * the run (`InsertResult.limitNotes`), when a limit refused one: the
   * object's result says it once, from the last insert of it.
   */
  const withLimitNotes = (objectApiName: string, answer: InsertResult): InsertResult => {
    const key = insertKey(objectApiName);
    const jobRows = jobRowsAgain.get(objectApiName);
    const limitNotes = limitNotesOf(objectApiName, splitting.sizes.report(key), splitting, jobRows);
    if (limitNotes.length === 0) return answer;
    // The same in figures, for the page, which says them in its language.
    const limitCost = limitCostOf(
      splitting,
      key,
      jobRows && { from: BULK_CHUNK, cause: jobRows.cause, rowsAgain: jobRowsFigures(jobRows) },
    );
    return { ...answer, limitNotes, ...(limitCost ? { limitCost } : {}) };
  };

  /**
   * The records of `rows` — a Bulk API job's answer, in the order of
   * `records` — the job was refused for a limit of the target's automation,
   * by the words of their own one error (`limitOf`), sent again through REST
   * as the records of a call of {@link BULK_CHUNK} refused (`sendThroughRest`
   * given `refusedIn`): a record on its own first, then in calls half as
   * large, every call paid out of the run's allowance — or left refused as
   * the job answered them, the object left whole or the allowance spent. Each
   * row of the job's in its place, but theirs, which the REST calls answer.
   *
   * A record refused for anything else is not among them, nor one the job
   * never processed or gave no result for, whatever the job's own error
   * says: none of those answers is the record's own. `again` when some went
   * to REST — their places, and what the cancel left of them —, counted once
   * the insert is through (`countAgain`); `stopped` when the cancel came first
   * or between two calls: the records not sent again keep the job's answer.
   */
  const limitsAgain = async (
    objectApiName: string,
    records: Record<string, unknown>[],
    rows: InsertedRow[],
    batchSize: number,
  ): Promise<{ rows: InsertedRow[]; again?: RowsAgain; stopped?: true }> => {
    let cause: GovernorLimitCause | undefined;
    const at = rows.flatMap((row, i) => {
      const found = limitOf(row);
      if (!found) return [];
      cause ??= found;
      return [i];
    });
    if (at.length === 0) return { rows };
    const sent = await sendThroughRest(
      objectApiName,
      at.map((i) => records[i]),
      batchSize,
      { answers: at.map((i) => rows[i]), ...(cause ? { cause } : {}) },
    );
    const merged = [...rows];
    sent.rows.forEach((row, k) => {
      merged[at[k]] = row;
    });
    const again: RowsAgain = {
      at,
      leftAsTheJobRefused: sent.left.byJob.size,
      leftAsACallRefused: sent.left.byCall.size,
      ...(cause ? { cause } : {}),
    };
    return { rows: merged, again, ...(sent.stopped ? { stopped: true } : {}) };
  };

  /**
   * Counts in the object's account what became of the records a job was
   * refused for a limit, at the places they went again from, by `final`: the
   * insert's last answer of each, a send for a lock included. A record
   * written so is written once, and one whose call broke is never sent
   * again; a record refused there is not counted — a later pass of the
   * object may write it (see {@link JobRowsAgain}).
   */
  const countAgain = (
    objectApiName: string,
    again: RowsAgain,
    final: readonly InsertedRow[],
  ): void => {
    const tally = jobRowsAgain.get(objectApiName) ?? {
      written: 0,
      mayHaveWritten: 0,
      leftAsTheJobRefused: 0,
      leftAsACallRefused: 0,
      ...(again.cause ? { cause: again.cause } : {}),
    };
    for (const place of again.at) {
      const row = final[place];
      // Every place was the job's refusal: an id there is a REST call's.
      if (row?.id !== undefined) tally.written++;
      else if (row !== undefined && mayHaveBeenWritten(row)) tally.mayHaveWritten++;
    }
    tally.leftAsTheJobRefused += again.leftAsTheJobRefused;
    tally.leftAsACallRefused += again.leftAsACallRefused;
    jobRowsAgain.set(objectApiName, tally);
  };

  const wait = deps.wait ?? ((ms: number) => waitUnlessStopped(ms, signal));

  /**
   * The records of `rows` the org refused because it could not lock a record
   * their insert needed, sent again through REST, alone, after a wait that
   * doubles each time, three times at most (`sendLockedRowsAgain`): each
   * row's answer in its place, and what the object's result says of them.
   * A record refused so was not created, its call or its job's chunk
   * committing each record on its own: a seed of contacts under one account
   * other writes held had them refused, and the lock's hint said to run
   * again, which created every other record of the object a second time.
   */
  const lockedAgain = async (
    objectApiName: string,
    records: Record<string, unknown>[],
    rows: InsertedRow[],
    batchSize: number,
  ): Promise<{ rows: InsertedRow[]; notes: string[] }> => {
    const size = Math.min(Math.max(1, batchSize), REST_CALL_MAX);
    const again = await sendLockedRowsAgain<InsertedRow>({
      outcomes: rows,
      locked: refusedForTheLock,
      written: (row) => row.id !== undefined,
      send: async (at) =>
        (
          await sendThroughRest(
            objectApiName,
            at.map((i) => records[i]),
            size,
          )
        ).rows,
      note: stillLocked,
      wait,
      stopped: () => signal.aborted || lineRefused !== undefined,
    });
    const line = lockedRowsLine('record(s)', again);
    return {
      rows: again.outcomes,
      notes: line === undefined ? [] : [`${objectApiName}: ${line}.`],
    };
  };

  const insertObject: SeedInsert = async (_orgId, objectApiName, records, batchSize) => {
    // Emails that name their task go in no job: see `nameTheirTasks`.
    const asAJob =
      (records.length > STREAMING_THRESHOLD || bulkExecutor.shouldUseBulkApi(records.length)) &&
      !nameTheirTasks(objectApiName, records);
    // A job of either kind is not for an object a duplicate rule watches.
    const throughRest =
      asAJob && (await watchedByDuplicateRule(objectApiName, records.length, batchSize));
    // Nor for one a limit cut earlier in the run: see `jobGoesByRest`.
    const inPlaceOfAJob =
      asAJob && !throughRest && jobGoesByRest(splitting, insertKey(objectApiName), records.length);
    // Said in the object's result, not the log alone: why it went in many
    // calls, and that a rule may still have refused records.
    const unreadRulesNote =
      throughRest && (await duplicateRules) === undefined
        ? [
            `The org's duplicate rules could not be read (the user SandForge connects as needs ` +
              `View Setup and Configuration): ${objectApiName}, which a standard duplicate rule ` +
              'watches, was sent through REST, whose header lets its matches be saved, rather ' +
              'than as a Bulk API job.',
          ]
        : [];
    // Streaming path for large record sets
    if (asAJob && records.length > STREAMING_THRESHOLD && !throughRest && !inPlaceOfAJob) {
      // A cancel that came before the insert opens no job: see the Bulk
      // API path.
      if (signal.aborted) return { successIds: [], errors: [], stopped: true };
      const chunkedExecutor = new ChunkedBulkExecutor({ signal });
      // The job is created once its line is written, and closed once the
      // line naming it by its id is (`closedOnceNamed`).
      let named: CallLine;
      const bulkDeps: BulkApiExecutorDeps = {
        connection: closedOnceNamed(conn, () => named),
        bulkManager,
        onProgress: (processed, total) => {
          deps.onProgress(processed, total, `Streaming insert ${objectApiName}`);
        },
        onOpened: (job) => {
          named = heldLine(deps.calls?.sending(objectApiName, records.length, { job }));
        },
        onUnclosed: () => deps.calls?.answered(objectApiName, []),
      };
      await deps.calls?.sending(objectApiName, records.length);
      const streamResult = await chunkedExecutor.executeChunked(
        bulkDeps,
        objectApiName,
        'insert',
        chunkedExecutor.createChunkGenerator(records),
        records.length,
      );
      deps.calls?.answered(objectApiName, streamResult.aborted ? [] : streamResult.successIds);
      // Read record by record, as a job's answer is, to send again those
      // refused for a limit, then for a lock; the rows stay the job's own, as
      // before.
      const streamed = streamResult.aborted
        ? undefined
        : bulkRows(
            { outcomes: streamResult.outcomes ?? [], unmatchedIds: streamResult.unmatchedIds },
            records.length,
          );
      const limits = streamed && (await limitsAgain(objectApiName, records, streamed, batchSize));
      // Cancelled as they went: what the job and the calls before the cancel answered.
      if (limits?.stopped) {
        if (limits.again) countAgain(objectApiName, limits.again, limits.rows);
        return { ...answeredBy(limits.rows), stopped: true };
      }
      const locked = limits && (await lockedAgain(objectApiName, records, limits.rows, batchSize));
      // Counted once the records refused for a lock went again too.
      if (locked && limits.again) countAgain(objectApiName, limits.again, locked.rows);
      if (locked && (locked.notes.length > 0 || limits.again)) {
        return {
          ...answeredBy(locked.rows),
          ...(locked.notes.length > 0 ? { notes: locked.notes } : {}),
        };
      }
      return {
        successIds: streamResult.successIds,
        errors: streamResult.errors,
        // An upload the cancel stopped answers with nothing written: told
        // nothing more, the run went on to the next object.
        ...(streamResult.aborted ? { stopped: true } : {}),
      };
    }

    if (asAJob && !throughRest && !inPlaceOfAJob) {
      // Bulk API 2.0 path. A cancel that came before the insert opens no
      // job: the executor opened one all the same, then aborted it before
      // its upload, which wrote nothing but asked the org for a job, and
      // for its abort, for an insert that never started.
      if (signal.aborted) return { successIds: [], errors: [], stopped: true };
      // The job is created once its line is written, and closed once the
      // line naming it by its id is (`closedOnceNamed`).
      let named: CallLine;
      const bulkDeps: BulkApiExecutorDeps = {
        connection: closedOnceNamed(conn, () => named),
        bulkManager,
        onProgress: (processed, total) => {
          deps.onProgress(processed, total, `Bulk insert ${objectApiName}`);
        },
        signal,
        onOpened: (job) => {
          named = heldLine(deps.calls?.sending(objectApiName, records.length, { job }));
        },
        onUnclosed: () => deps.calls?.answered(objectApiName, []),
      };
      await deps.calls?.sending(objectApiName, records.length);
      const bulkResult = await bulkExecutor.executeBulk(bulkDeps, objectApiName, 'insert', records);
      deps.calls?.answered(objectApiName, bulkResult.aborted ? [] : bulkResult.successIds);
      // Never sent again on a guess: a job the cancel aborted, or one whose
      // answer cannot be laid on its records, gives no rows.
      const rows = bulkRows(bulkResult, records.length);
      // The records it was refused for a limit go again first, then those
      // refused for a lock, in the order Sync's writer sends them: one a
      // REST call of the first refuses for a lock goes again with the job's.
      const limits = rows && (await limitsAgain(objectApiName, records, rows, batchSize));
      // Cancelled as they went: what the job and the calls before the cancel
      // answered, each record in its place, nothing sent again for a lock.
      if (limits?.stopped) {
        if (limits.again) countAgain(objectApiName, limits.again, limits.rows);
        return { ...answeredBy(limits.rows), rows: limits.rows, stopped: true };
      }
      const locked = limits && (await lockedAgain(objectApiName, records, limits.rows, batchSize));
      // Counted once the records refused for a lock went again too: one a
      // REST call refused for a lock and a send for the lock wrote is written.
      if (locked && limits.again) countAgain(objectApiName, limits.again, locked.rows);
      // Once a record went again, the result is that of the rows merged,
      // not the job's alone.
      if (locked && (locked.notes.length > 0 || limits.again)) {
        return {
          ...answeredBy(locked.rows),
          rows: locked.rows,
          ...(locked.notes.length > 0 ? { notes: locked.notes } : {}),
        };
      }
      return {
        successIds: bulkResult.successIds,
        errors: bulkResult.failures.map((f) => f.error),
        ...(rows ? { rows } : {}),
        // The cancel aborted the job before it was closed, as it does a
        // streamed upload: none of its records was written.
        ...(bulkResult.aborted ? { stopped: true } : {}),
      };
    }

    // REST API path with retry and batching
    const sent = await sendThroughRest(objectApiName, records, batchSize, undefined, inPlaceOfAJob);
    // Cancelled: what the calls before the cancel answered, nothing sent again.
    if (sent.stopped) return { ...answeredBy(sent.rows), rows: sent.rows, stopped: true };
    const locked = await lockedAgain(objectApiName, records, sent.rows, batchSize);
    const notes = [...unreadRulesNote, ...locked.notes];
    return {
      ...answeredBy(locked.rows),
      rows: locked.rows,
      ...(notes.length > 0 ? { notes } : {}),
    };
  };

  /**
   * An insert stopped as a cancel stops it once the run's file refused the
   * line of a call: what it wrote before, `stopped`, and why. A job whose line
   * was refused before it was created, or before it was closed, was aborted
   * open: nothing of it was written. An insert after it sends nothing.
   */
  const stoppingOnARefusedLine: SeedInsert = async (orgId, objectApiName, records, batchSize) => {
    const stopped = (answer: InsertResult): InsertResult => ({
      ...answer,
      stopped: true,
      stoppedBecause: lineRefusedNote(objectApiName, lineRefused as RunFileLineError),
    });
    if (lineRefused) return stopped({ successIds: [], errors: [] });
    let answer: InsertResult;
    try {
      answer = await insertObject(orgId, objectApiName, records, batchSize);
    } catch (err: unknown) {
      if (!(err instanceof RunFileLineError)) throw err;
      lineRefused ??= err;
      return stopped({ successIds: [], errors: [] });
    }
    return lineRefused ? stopped(answer) : answer;
  };

  return async (orgId, objectApiName, records, batchSize) =>
    withLimitNotes(
      objectApiName,
      await stoppingOnARefusedLine(orgId, objectApiName, records, batchSize),
    );
}
