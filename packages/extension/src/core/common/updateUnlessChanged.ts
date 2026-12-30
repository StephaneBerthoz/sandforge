/**
 * An update that writes over no change made since its records were read: what
 * gives values back to records goes through it.
 *
 * Between the read that says nobody changed a record and the write that
 * follows, someone can change it, and the write took their change: the time of
 * one call, for each of the 200 records in it. `PATCH /composite/sobjects`
 * takes a date for the whole call, `If-Unmodified-Since`: seen live (API
 * 66.0), each record the org dates modified later is refused alone,
 * `ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE`, naming no field, the others
 * written, at the same speed.
 *
 * The date sent is the latest the org gives the records of the call, as just
 * read. The org dates a write to its second, and takes a record dated that
 * very second: so the records are written once that second is over on the
 * org's clock — read again if it was not when they were read —, and whatever
 * is changed after the read is dated later. A record refused is read again
 * and judged as before: changed by someone, it is left; changed by what the
 * writer's own calls set off — a roll-up, a flow —, it is written with a later
 * date, a few times at most.
 *
 * A call none of whose records changed costs what it cost. One with a changed
 * record costs a read more, a write more when some of its records are written
 * after all, and up to a second of waiting.
 *
 * Only an update by `PATCH /composite/sobjects` takes that date. On a DELETE,
 * the same header has the org answer 500 `UNKNOWN_EXCEPTION` and delete
 * nothing; `POST /composite/batch` refuses it. A delete is looked at right
 * before it goes instead (`removal/unlessChanged.ts`), and keeps the window
 * between that read and the call.
 */

import { CHANGED_SINCE_SENT, leftAsChanged, mayHoldWhatWasSent } from './changedSinceSent.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import { monotonicNow } from './monotonic.js';
import { ORG_SECOND_MS, secondOf, type OrgClock } from './orgClock.js';

/** What an update is held to: the org refuses each record it dates modified later, alone. */
export interface WriteCondition {
  /** In epoch milliseconds, to the second. */
  unmodifiedSince: number;
}

/** The headers that hold an update by `PATCH /composite/sobjects` to `condition`; none without one. */
export function conditionHeaders(condition: WriteCondition | undefined): Record<string, string> {
  return condition
    ? { 'If-Unmodified-Since': new Date(condition.unmodifiedSince).toUTCString() }
    : {};
}

/** The org's refusal of a record modified since the date an update gave, as it answered it live. */
export const CHANGED_SINCE_REFUSAL = {
  statusCode: 'ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE',
  message: 'entity failed If-Unmodified-Since test on update',
} as const;

/**
 * What the org answers a whole call it does not take the date on, as it
 * answered a DELETE that carried it: 500.
 */
export const CONDITION_NOT_TAKEN = 'UNKNOWN_EXCEPTION';

/** The errors of a row of an update's answer. */
function errorsOf(answer: unknown): unknown {
  return (answer as { errors?: unknown } | null | undefined)?.errors;
}

/**
 * Whether a row of an update's answer refuses its record as modified since
 * the date given, or since the update was first sent, its connection cut: by
 * the `statusCode` of the answer, or the `code` a port of ours reads it into.
 */
export function refusedAsChanged(answer: unknown): boolean {
  const errors = errorsOf(answer);
  return (
    Array.isArray(errors) &&
    errors.some((error) => {
      const { statusCode, code } = (error ?? {}) as { statusCode?: unknown; code?: unknown };
      const refusal = statusCode ?? code;
      return refusal === CHANGED_SINCE_REFUSAL.statusCode || refusal === CHANGED_SINCE_SENT;
    })
  );
}

/** The org's own dates of rows that show an earlier one: see {@link datedByTheOrgAs}. */
const orgDates = new WeakMap<object, number>();

/**
 * When the org dates the last change of a record, by its row, in epoch
 * milliseconds; NaN when the row does not say. Not always the date the row
 * shows: a removal reads a record another one dated anew by the date it had
 * before (`asGivenBack`), and held to that one, its update would be refused.
 */
export function orgDateOf(row: Readonly<Record<string, unknown>> | undefined): number {
  return (row && orgDates.get(row)) ?? Date.parse(String(row?.['LastModifiedDate'] ?? ''));
}

/** `row`, made of `read`, its org's date kept with it whatever date it shows. */
export function datedByTheOrgAs<T extends object>(
  row: T,
  read: Readonly<Record<string, unknown>>,
): T {
  const at = orgDateOf(read);
  if (Number.isFinite(at)) orgDates.set(row, at);
  return row;
}

/** A record as last read. */
export interface RecordRead<K> {
  /** When the org dates its last change, in epoch milliseconds; NaN when it does not say. */
  at: number;
  /** Set when that change is someone's, and the record is left as it is: what the caller says of it. */
  theirs?: K;
}

/** A read of the records of a call. */
export interface RecordsRead<T, K> {
  /** When the read began, by `monotonicNow`. */
  began: number;
  /** What it read of each record; one the org no longer gives is not in it, its write answering why. */
  of: ReadonlyMap<T, RecordRead<K>>;
  /**
   * A date of the org's clock before the read began, less a second, when the
   * caller knows one: the update is held to it, whatever the records' own
   * dates, so that they need not be read.
   */
  since?: number;
}

/** What came of one record. */
export type UpdateOutcome<A, K> =
  /** The org answered: written, or refused for anything but a change since it was read. */
  | { answer: A }
  /** Left: someone changed it since it was read. */
  | { theirs: K }
  /** Left: each time it was about to be written, what the writer's own calls set off had changed it again. */
  | { changing: true }
  /** The call it was in failed whole. */
  | { failed: unknown }
  /** Refused as changed, then not read again: what it holds may be someone's. */
  | { unread: unknown };

/**
 * Why a record was left that the writer's own calls set off a change of each
 * time it was about to be written: a roll-up, a flow.
 */
export const CHANGED_EACH_TIME =
  "The org's own automation changed it again each time it was about to be given its values back, " +
  `so it was left as it is (${CHANGED_SINCE_REFUSAL.statusCode}: ` +
  `${CHANGED_SINCE_REFUSAL.message}). Run it again once that automation is through.`;

/** As {@link CHANGED_EACH_TIME}, of a record that was to be given what its run left it without. */
export const CHANGED_EACH_TIME_SENT =
  "The org's own automation changed it again each time it was about to be written, so it was not " +
  `(${CHANGED_SINCE_REFUSAL.statusCode}: ${CHANGED_SINCE_REFUSAL.message}).`;

/** What {@link updateUnlessChanged} is given. */
export interface UpdateUnlessChanged<T, A, K> {
  /** The records of one call: 200 at most. */
  rows: readonly T[];
  /** What a read made before says of them, when one was: it is the first. */
  read?: RecordsRead<T, K>;
  /**
   * Reads `rows` again. Those of `told` someone changed while their call waited
   * for the connection to come back, as the connection says, which made no other
   * meanwhile: theirs, though the org may name the writer's own user, whose
   * change is otherwise taken for one its calls set off.
   */
  readAgain: (rows: readonly T[], told: ReadonlySet<T>) => Promise<RecordsRead<T, K>>;
  /**
   * Sends one update of `rows` held to `condition`, and answers row by row; or
   * undefined when it sent none of them, and said why itself.
   */
  send: (
    rows: readonly T[],
    condition: WriteCondition | undefined,
  ) => Promise<readonly A[] | undefined>;
  /**
   * Set where the values sent are given back to their records. One the org may
   * have written before someone changed it, its answer lost, is then judged as
   * any record changed since: read again, and left or given its values.
   * Elsewhere that is its answer: the run may have written it, and counts it so.
   */
  givesBack?: boolean;
  /** The clock of the org written to. */
  clock: OrgClock;
  /** Stops before the next call. */
  signal?: AbortSignal;
}

/** Reads made of a record before it is left, one read before each write counted. */
const READS_AT_MOST = 4;

/** Whether the org may have failed a whole call for the date it carried. */
function conditionNotTaken(err: unknown): boolean {
  const { errorCode } = (err ?? {}) as { errorCode?: unknown };
  return (
    errorCode === CONDITION_NOT_TAKEN || extractErrorMessage(err).includes(CONDITION_NOT_TAKEN)
  );
}

/**
 * Update the records of one call, none of them changed by someone since it was
 * read: see the module's comment.
 *
 * @returns What came of each record. One that is not named was not written,
 *   the writing stopped before it, or `send` said why.
 */
export async function updateUnlessChanged<T, A, K>(
  input: UpdateUnlessChanged<T, A, K>,
): Promise<Map<T, UpdateOutcome<A, K>>> {
  const { clock, signal } = input;
  const outcomes = new Map<T, UpdateOutcome<A, K>>();
  let pending = input.rows;
  let already = input.read;
  /** The date the records still to write were refused under. */
  let refusedUnder = Number.NEGATIVE_INFINITY;
  let conditioned = true;
  const told = new Set<T>();
  for (let reads = 1; pending.length > 0 && !signal?.aborted; reads++) {
    let read: RecordsRead<T, K>;
    try {
      read = already ?? (await input.readAgain(pending, told));
    } catch (err: unknown) {
      if (!signal?.aborted) for (const row of pending) outcomes.set(row, { unread: err });
      break;
    }
    already = undefined;
    if (signal?.aborted) break;
    let latest = Number.NEGATIVE_INFINITY;
    pending = pending.filter((row) => {
      const now = read.of.get(row);
      if (now?.theirs !== undefined) {
        outcomes.set(row, { theirs: now.theirs });
        return false;
      }
      if (now && now.at > latest) latest = now.at;
      return true;
    });
    if (pending.length === 0) break;
    const lastRead = reads >= READS_AT_MOST;
    let since = conditioned ? read.since : undefined;
    if (conditioned && since === undefined && Number.isFinite(latest)) {
      const orgAt = await clock.at(read.began);
      if (
        !lastRead &&
        orgAt !== undefined &&
        orgAt < secondOf(latest) + ORG_SECOND_MS &&
        (await clock.past(latest, signal))
      ) {
        // A change of the second they were last changed in would bear its date.
        continue;
      }
      if (signal?.aborted) break;
      // Refused under the date they still bear: the org holds them to another
      // of its own, which the second before the read is past of too.
      since =
        latest > refusedUnder || orgAt === undefined
          ? latest
          : Math.max(latest, secondOf(orgAt) - ORG_SECOND_MS);
    }
    const condition = since === undefined ? undefined : { unmodifiedSince: since };
    let answers: readonly A[] | undefined;
    try {
      answers = await input.send(pending, condition);
    } catch (err: unknown) {
      if (condition && !lastRead && conditionNotTaken(err)) {
        // Held to nothing but the read right before it, as it was.
        conditioned = false;
        continue;
      }
      for (const row of pending) outcomes.set(row, { failed: err });
      break;
    }
    if (answers === undefined) break;
    const answered = answers;
    pending = pending.filter((row, place) => {
      const answer = answered[place];
      if (leftAsChanged(errorsOf(answer))) told.add(row);
      if (refusedAsChanged(answer)) return true;
      if (input.givesBack && mayHoldWhatWasSent(errorsOf(answer))) return true;
      outcomes.set(row, { answer });
      return false;
    });
    if (pending.length === 0) break;
    if (lastRead) {
      for (const row of pending) outcomes.set(row, { changing: true });
      break;
    }
    refusedUnder = since ?? refusedUnder;
    // The second they were changed in, over: read then, they may be written.
    const now = await clock.now();
    if (now !== undefined) await clock.past(now, signal);
  }
  return outcomes;
}

/** The reading of `rows` begun now, by what `of` reads of them: see {@link RecordsRead}. */
export async function readFrom<T, K>(
  of: () => Promise<ReadonlyMap<T, RecordRead<K>>>,
): Promise<RecordsRead<T, K>> {
  const began = monotonicNow();
  return { began, of: await of() };
}
