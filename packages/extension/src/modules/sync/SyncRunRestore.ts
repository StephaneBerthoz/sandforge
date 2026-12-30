/**
 * Giving back what a Sync run wrote over: the records of the target an
 * update, or an upsert that matched, wrote, given the values they held
 * before the run, as the run kept them in the DataOps backup store
 * (`syncOverwrites`) and named them in its file.
 *
 * A record changed since the run — modified, by the org's clock, after the
 * run's last write — is left as it is unless the removal includes the
 * changed ones, as a removal keeps a record of the run changed since: the
 * change is someone's, and the run's values it holds alongside stay with it.
 * Of a record put back, only the fields that differ from their values before
 * the run are written: a record that holds them already — a call the run had
 * under way when it stopped, which the target never took — is counted put
 * back and not written. A record gone from the target, a record whose values
 * are no longer kept — its backup deleted, or past its retention — and what
 * the target refuses are counted apart, the refusals in its words. A value
 * from before the target no longer takes — a lookup to a record in its
 * recycle bin among them — is left as the run wrote it and named with the
 * records' Ids, their other fields given back, however many of its values the
 * target refuses, and one after the other.
 *
 * The removal of the run makes it before its first delete
 * (`SyncRunRemoval`): a record the run wrote over that now names a record the
 * run created would keep that record in the org, depending on it.
 *
 * A checkpoint's rewind gives records their values back through it too, a
 * chunk of a snapshot at a time, its values read from the org just before
 * they are written. It names the fields that may be written back, as a
 * snapshot's row holds the org's stamps and `attributes` beside its values;
 * it holds the records to the moment it read the org, on the org's clock,
 * leaving what anyone but itself and its automation changed since; and it
 * keeps what each update writes over before it is sent, which its undo gives
 * back. A Sync run's removal names none of these and sends what it sent,
 * but for an object too wide to read in one statement, which the org
 * refused (414, or 431) and is now read in column groups.
 */

import {
  encryptedViewWords,
  type AuditObjectCounts,
  type SyncRestoreObjectResult,
  type SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fieldsRefused, refusedWords, ValuesRefused } from '../../core/common/fieldsRefused.js';
import { datedByStamp } from '../../core/common/readByStamp.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import {
  CHANGED_EACH_TIME,
  orgDateOf,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
} from '../../core/common/updateUnlessChanged.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { BackupRecord } from '../dataops/BackupRecordStore.js';
import { othersUnreadWords, type OthersChanges } from '../forge/changedMeanwhile.js';
import { redatedAlso } from '../forge/changedWhileWriting.js';
import { CLOCK_LEEWAY_MS, whoChangedUnread, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { SyncRunOverwritten } from './SyncRunCreations.js';
import { changedSinceRead, type ChangedSince, type ReadRecord } from './changedSinceRead.js';
import { laterStands } from './keptLines.js';
import { PricesGivenBack } from './pricesGivenBack.js';
import type { OverwriteBackup } from './syncOverwrites.js';
import { callOfRecord, countUnderway, type CallStillRunning } from './unansweredCalls.js';
import { byAPerson, type WrittenOverChanges } from './writtenOverChanges.js';

/** The backups a restore reads the values from before of: the DataOps store (`BackupRecordStore`). */
export interface BackupReader {
  /** One object's records of a backup, `size` at a time; null when no file holds them. */
  batches(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null>;
}

/** A record as the org holds it as a restore is about to write it, and the fields it would write. */
export interface RecordAsItStands {
  id: string;
  now: Readonly<Record<string, unknown>>;
  fields: readonly string[];
}

/** What a restore of a run's records is given. */
export interface SyncRestoreInput {
  org: Pick<RemovalOrg, 'query' | 'update' | 'serverTime'> &
    Partial<Pick<RemovalOrg, 'userId' | 'describe'>>;
  /** What the run wrote over and a removal puts back now (`syncRestorePlan`). */
  plan: readonly SyncRunOverwritten[];
  /**
   * Whether the plan holds every record to give back, and not a part of an
   * object's: a price held to its product's standard one is then given back
   * but for an amount the org would refuse (`PricesGivenBack`).
   */
  wholePlan?: true;
  backups: BackupReader;
  /**
   * When the run last wrote, on this machine's clock (`SyncRunKept.lastWriteAt`):
   * a record modified after it, read on the org's clock, was changed since.
   * Absent, every record reads as changed since.
   */
  lastWriteAt?: string;
  /**
   * How far the org's clock was ahead of this machine's as the run wrote, in
   * milliseconds, when the run kept it: `lastWriteAt` is read on the org's
   * clock with it, and the org is not asked.
   */
  orgAheadMs?: number;
  /**
   * When the records are held to instead, on the org's own clock: a record
   * the org cannot date modified before it was changed since. Given,
   * `lastWriteAt` is not read, and no leeway is added — read on the org, the
   * date has no drift between two clocks to allow for, and the ten seconds a
   * date of this machine's gets would take a change made seconds after it
   * for none. The org dates a write to its second, truncated: a record dated
   * within the second the date falls in may have been modified after it, and
   * is taken for changed since. A rewind gives the moment it read the org to
   * rewind it.
   */
  changedAfter?: string;
  /**
   * The users, by id of either length, whose changes are the restore's own
   * doing: a record one of them modified last is given back as one unchanged
   * since, whenever it was modified, and one anyone else modified since is
   * left as they made it (`LastModifiedById`). A rewind names the user it
   * writes as and the org's Automated Process: what its own writes and the
   * automation they fired did in answer, which its second pass gives back
   * again. Where people sign in as that same user, their changes cannot be
   * told from its own.
   */
  ownWriters?: readonly string[];
  /**
   * The fields each object's records may be given back, by object: the only
   * columns read of them and the only fields written. A kept row's other
   * keys — the `attributes` the org answers a query with, the stamps, a
   * field deleted or hidden since — are neither read nor written, and a
   * record that holds none of these fields is counted as not kept. An object
   * it does not name has none. Absent, every key of a kept row is given
   * back, as a Sync run keeps only the fields it writes.
   */
  fields?: Readonly<Record<string, readonly string[]>>;
  /**
   * Keeps what the records of an update hold of the fields it writes, read
   * just before it, each with its `Id`, before the update is sent: a rewind's
   * journal, which its undo gives back from (`storeOverwriteBackup`). An
   * update whose values could not be kept is not sent, its records counted
   * refused with why, as a Sync run writes over nothing it cannot put back
   * (`syncOverwriteKeeper`); the next one is tried all the same.
   */
  keep?: OverwriteBackup['keep'];
  /**
   * Give back the last value kept of a field, not the first: what a Sync run
   * keeps twice of a record is what someone wrote in it between a call the
   * target refused and the one that went (`keptLines`). Not a rewind's, which
   * writes a record again over its own values.
   */
  lastKept?: true;
  /** Put back the records changed since the run too. */
  includeChanged: boolean;
  /**
   * Tells whose the last change of each record was as the run still wrote:
   * one someone else made then is left as they made it, as one made since is,
   * and one the target's automation made is given back, said so
   * (`WrittenOverChanges`). Absent, whoever changed a record before the run's
   * end, it is given back.
   */
  meanwhile?: Pick<WrittenOverChanges, 'judge' | 'whose'>;
  /**
   * What earlier removals — the run's own, and those of runs after it that
   * wrote the same records — left on its records, by id: a record modified
   * no later than its stamp was not changed since the run, the removal that
   * dated it having taken back what made it so (`SyncRunRemovalState.removalStamps`).
   */
  stamps?: Readonly<Record<string, string>>;
  /**
   * The records whose `LastModifiedDate` the restore says back once it has
   * given them their values from before (`SyncRestoreOutcome.stamps`): those
   * an earlier run of the same target names too, which would otherwise read
   * the restore as a change since that run.
   */
  stampsFor?: (id: string) => boolean;
  /**
   * The encrypted fields the run wrote whose values from before were not
   * kept, read masked (`SyncRunKept.unkept`): said with each object's
   * reasons, as left as the run wrote them.
   */
  unkept?: ReadonlyArray<{ objectApiName: string; fields: readonly string[] }>;
  /** Why the org would not say whether the run's user views them (`SyncRunKept.encryptedUnread`). */
  encryptedUnread?: string;
  /**
   * Told each record it counts given back whole (`restored`) or no longer in
   * the org (`alreadyGone`), by the id the plan names it by: a rewind tells
   * apart, of what it gives back, the records it brought back from the
   * recycle bin, which come back with the values they had when deleted.
   */
  counted?: (id: string, as: 'restored' | 'alreadyGone') => void;
  /**
   * Told each record it counts refused, by the id the plan names it by, and
   * why: the reasons of the object's result are of all its records.
   */
  onRefused?: (id: string, why: string) => void;
  /**
   * Told each record it leaves counted `keptChanged`, by the id the plan
   * names it by, with who the org says last modified it, where it does, and
   * when: the undo of a rewind names them.
   */
  onKept?: (id: string, last: { by?: unknown; at: number }) => void;
  /**
   * Reads the dates of the records of each call again right before it is
   * sent, and leaves, counted `keptChanged`, those someone other than these
   * users changed since the restore read them (`changedSinceRead`): they are
   * read 2,000 together and written 200 at a time. Each call then writes over
   * no change made since that read (`updateUnlessChanged`). Absent, the calls
   * are held to the read of the records alone, and whatever the org dates
   * after it is someone's: whose the writes are is not known.
   */
  readAgainBut?: readonly string[];
  /**
   * What others changed as the act this restore is part of went, read before
   * each of its writes (`OthersMeanwhile`): a record they changed is held to
   * that change, though the org names the act itself since, which brought back
   * or deleted a record under it. The records of an object whose changes could
   * not be read are refused, saying so.
   */
  others?: OthersChanges;
  /**
   * Of records last changed by the restore's own user since the caller read
   * them, and that no stamp of its own writes covers, those that hold another
   * value than it read, of the fields to write: the act signed them as it
   * brought back or deleted a record under them, and what someone typed in
   * them that moment with it. They are kept as changed since, whose change it
   * is not told.
   */
  changedValues?: (
    objectApiName: string,
    records: readonly RecordAsItStands[],
  ) => Promise<ReadonlySet<string>>;
  /** The clock of the org, when the caller follows it too: asked once for both. */
  clock?: OrgClock;
  /**
   * The calls of the run that write records over and that the org may still be
   * running, read before (`runCallsNow`). Their records are left as they are,
   * and stay to put back: given their values from before now, they would be
   * written over once more as the call reaches them.
   */
  stillRunning?: readonly CallStillRunning[];
  /** Stops the restore before its next call to the org. */
  signal?: AbortSignal;
}

/** What a record the org no longer takes every value from before of is without. */
export interface GivenWithout {
  /** Those fields. */
  fields: readonly string[];
  /** Why, in the org's words: a line a refusal, each naming its own fields. */
  words: readonly string[];
}

/** What a restore did. */
export interface SyncRestoreOutcome {
  objects: SyncRestoreObjectResult[];
  /**
   * The records still to put back: changed since and left, refused, not
   * reached, or in a call of the run the org may still be running.
   */
  left: string[];
  /**
   * Of the records with fields the org no longer takes, those fields and why,
   * by the record's key: given back but for them, or, with nothing else to
   * give back, among {@link left}. Absent when there is none.
   */
  without?: ReadonlyMap<string, GivenWithout>;
  /** Whether it wrote to the org. */
  wrote: boolean;
  /** Whether a stop ended it before it was through. */
  cancelled: boolean;
  /**
   * Of the records {@link SyncRestoreInput.stampsFor} names, those the restore
   * left holding their values from before the run, unchanged since it, by
   * id: the `LastModifiedDate` the org gives each — written back by the
   * restore's user, or holding them already — for that earlier run's removal
   * to read as no change since it.
   */
  stamps: Record<string, string>;
}

/** Fields of a record left as the run wrote them, and the org's words for why. */
export interface FieldsLeft {
  fields: string[];
  why: string;
}

/** Why records were refused, a few of each: the org repeats a handful of reasons. */
const REASONS_KEPT = 5;

/** Columns past which a read by Id names fewer records per query, so it stays short enough for a URL. */
const WIDE_COLUMNS = 100;

/** A record by its first fifteen characters. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** Whether a value reads as nothing, as the org answers an empty field. */
function empty(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/** An ISO date and time, as the org writes one. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Whether two values of a field are the same as the org holds them: nothing
 * and an empty text alike, a number whatever its form, a date and time
 * whatever its zone and precision.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return true;
    if (DATE_TIME.test(a) && DATE_TIME.test(b)) {
      const at = Date.parse(a);
      return Number.isFinite(at) && at === Date.parse(b);
    }
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The user a session writes as, by the first fifteen characters of its id,
 * read once, for the stamps of what it writes; undefined when the org does
 * not say.
 */
export function writerOnce(
  org: Partial<Pick<RemovalOrg, 'userId'>>,
): () => Promise<string | undefined> {
  let writer: Promise<string | undefined> | undefined;
  return () => {
    writer ??= (async () => {
      try {
        const user = await org.userId?.();
        return typeof user === 'string' && user !== '' ? recordKey(user) : undefined;
      } catch {
        return undefined;
      }
    })();
    return writer;
  };
}

/** The org's clock ahead of this machine's, in milliseconds; 0 when the org will not say. */
export async function orgAheadOf(org: Pick<RemovalOrg, 'serverTime'>): Promise<number> {
  return new OrgClock(org).aheadMs();
}

/**
 * When a run last wrote, `lastWriteAt` on this machine's clock, read on the
 * org's, a little later for the drift of one clock from the other, in epoch
 * milliseconds: a record the org dates modified after it was changed since
 * the run. Minus infinity when the run's last write is unknown: every record
 * reads as changed since. What a restore of the values a run wrote over —
 * its removal's, or DataOps' of the run's backup — holds each record to.
 *
 * @param orgAheadMs - As {@link SyncRestoreInput.orgAheadMs}.
 * @param clock - The org's, asked when `orgAheadMs` is not given.
 */
export async function runEndOnOrgClock(
  org: Pick<RemovalOrg, 'serverTime'>,
  lastWriteAt: string | undefined,
  orgAheadMs?: number,
  clock = new OrgClock(org),
): Promise<number> {
  const lastWrite = Date.parse(lastWriteAt ?? '');
  return Number.isFinite(lastWrite)
    ? lastWrite + (orgAheadMs ?? (await clock.aheadMs())) + CLOCK_LEEWAY_MS
    : Number.NEGATIVE_INFINITY;
}

/**
 * The grain the org dates a write to: its second, truncated. An undelete
 * begun at :26.731 by the org's clock was dated :26.000.
 */
const ORG_DATE_GRAIN_MS = 1_000;

/**
 * The latest date the org can give a record and have it modified before
 * `date`, a date of its own clock (`SyncRestoreInput.changedAfter`), in epoch
 * milliseconds: a write is dated the start of its second, so one dated a
 * whole second or more before `date` was made before it, and one dated later
 * may not have been. Minus infinity when `date` does not read as a date:
 * every record then reads as changed since.
 */
function datedBefore(date: string): number {
  const at = Date.parse(date);
  return Number.isFinite(at) ? at - ORG_DATE_GRAIN_MS : Number.NEGATIVE_INFINITY;
}

/**
 * The fields of `objectApiName` that may be written back, by their name in
 * lower case, as Salesforce matches a field whatever its case, to the name
 * as given; none when the object is not named.
 */
function allowedFieldsOf(
  fields: Readonly<Record<string, readonly string[]>>,
  objectApiName: string,
): Map<string, string> {
  const named = Object.hasOwn(fields, objectApiName) ? fields[objectApiName] : [];
  return new Map(
    named
      .filter((field) => field.toLowerCase() !== 'id')
      .map((field) => [field.toLowerCase(), field]),
  );
}

/** One record's answer to an update, as jsforce gives it: a REST collection names the fields refused. */
interface UpdateAnswer {
  success?: boolean;
  errors?: Array<{ statusCode?: string; message?: string; fields?: unknown } | string>;
}

/** A record as an update sends it. */
type ToWrite = Record<string, unknown> & { Id: string };

/** What a read of the org says of `items`, by when it dates each record's last change. */
function datesRead<T extends { record: ToWrite }>(
  items: readonly T[],
  read: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): Map<T, RecordRead<ChangedSince>> {
  return new Map(
    items.map((item) => [item, { at: orgDateOf(read.get(recordKey(item.record.Id))) }] as const),
  );
}

/** What an update's answer said of each record, by its place. */
function answersOf(answer: unknown, count: number): UpdateAnswer[] {
  const rows = Array.isArray(answer) ? (answer as UpdateAnswer[]) : [answer as UpdateAnswer];
  return Array.from({ length: count }, (_, at) => rows[at] ?? { success: false });
}

/** The code of a refusal: of its first error, when it has one. */
function codeOf(answer: UpdateAnswer): string | undefined {
  const error = answer.errors?.[0];
  return typeof error === 'object' ? error.statusCode : undefined;
}

/** A record the org has not settled: what is left of it to write, and what it was refused on so far. */
interface Unsettled {
  record: Record<string, unknown> & { Id: string };
  leftOut: FieldsLeft[];
  /** Whether some of it, its lookups sent alone, was written already. */
  given: boolean;
}

/** Fields left as the run wrote them, said with why the org no longer takes their values from before. */
export function fieldsLeftWords(objectApiName: string, { fields, why }: FieldsLeft): string {
  return (
    `${fields.map((field) => `${objectApiName}.${field}`).join(', ')}: the value from ` +
    `before is no longer taken (${why}) — left as the run wrote it`
  );
}

/**
 * Of `ids`, the records of `object` still in the org, by key, read by their
 * Ids, up to 200 a query; or, when the org could not be read, why.
 */
async function stillThere(
  org: Pick<RemovalOrg, 'query'>,
  object: string,
  ids: readonly string[],
): Promise<{ live: Set<string>; unread?: undefined } | { unread: string }> {
  const live = new Set<string>();
  try {
    for (const list of idLists(ids)) {
      const answer = await org.query(`SELECT Id FROM ${object} WHERE Id IN (${list})`);
      for (const row of answer.records as Array<Record<string, unknown>>) {
        if (typeof row.Id === 'string') live.add(recordKey(row.Id));
      }
    }
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
  return { live };
}

/** The tally of one object. */
class ObjectRestore {
  readonly result: SyncRestoreObjectResult;
  private readonly said = new Set<string>();
  private readonly values = new ValuesRefused();

  constructor(objectApiName: string, planned: number) {
    this.result = {
      objectApiName,
      planned,
      restored: 0,
      keptChanged: 0,
      alreadyGone: 0,
      refused: 0,
      notKept: 0,
      reasons: [],
    };
  }

  /** A record left as someone changed it while the run was still writing. */
  changedDuring(): void {
    this.result.keptChangedDuring = (this.result.keptChangedDuring ?? 0) + 1;
  }

  /** A record given back though `user`, read as the target's automation, modified it last. */
  redated(user: string): void {
    this.result.redatedByAutomation = redatedAlso(this.result.redatedByAutomation, user, false);
  }

  /** Records given back their values but for fields the org no longer takes. */
  without(): void {
    this.result.restoredWithout = (this.result.restoredWithout ?? 0) + 1;
  }

  /** The fields record `id` is left without, named with it, and what is said of each refusal. */
  leftOn(id: string, leftOut: readonly FieldsLeft[]): string[] {
    const { objectApiName } = this.result;
    const words = leftOut.map((left) => fieldsLeftWords(objectApiName, left));
    for (const line of words) this.reason(line);
    for (const { fields, why } of leftOut) this.values.add(objectApiName, id, fields, why);
    this.result.valuesRefused = this.values.list();
    return words;
  }

  reason(words: string): void {
    if (this.said.has(words) || this.said.size >= REASONS_KEPT) return;
    this.said.add(words);
    this.result.reasons.push(words);
  }
}

/**
 * Give back to the records a run wrote over the values they held before it:
 * see the module's comment. A call to the org that fails outright fails the
 * object it was for, its records counted refused with why; the next object
 * is tried all the same.
 */
export async function restoreOverwrites(input: SyncRestoreInput): Promise<SyncRestoreOutcome> {
  const { org, plan } = input;
  const objects: SyncRestoreObjectResult[] = [];
  const left: string[] = [];
  const givenWithout = new Map<string, GivenWithout>();
  const stamps: Record<string, string> = {};
  let wrote = false;
  let cancelled = false;
  if (plan.length === 0) return { objects, left, wrote, cancelled, stamps };

  const clock = input.clock ?? new OrgClock(org);
  const runEnd =
    input.changedAfter !== undefined
      ? datedBefore(input.changedAfter)
      : await runEndOnOrgClock(org, input.lastWriteAt, input.orgAheadMs, clock);
  const stampedBefore = new Map(
    Object.entries(input.stamps ?? {}).map(([id, date]) => [recordKey(id), Date.parse(date)]),
  );
  const owners =
    input.ownWriters && input.ownWriters.length > 0
      ? new Set(input.ownWriters.map(recordKey))
      : undefined;
  const stampsFor = input.stampsFor;
  const writerOf = writerOnce(org);
  // Told to take what changed, it gives those back too: whose they are is not asked.
  const meanwhile = input.includeChanged ? undefined : input.meanwhile;
  const others = input.includeChanged ? undefined : input.others;

  /** The call of the run each record is of, of those the org may still be running. */
  const running = callOfRecord(input.stillRunning);

  for (const { objectApiName, backup, ids: planned } of plan) {
    const tally = new ObjectRestore(objectApiName, planned.length);
    objects.push(tally.result);
    const masked = input.unkept?.find((object) => object.objectApiName === objectApiName);
    if (masked && masked.fields.length > 0) {
      tally.reason(
        `${masked.fields.map((field) => `${objectApiName}.${field}`).join(', ')}: not kept, ` +
          `encrypted — ${encryptedViewWords(input.encryptedUnread, "the run's user")}, and ` +
          (input.encryptedUnread === undefined
            ? 'read their values from before masked'
            : 'their values from before may have been masks') +
          '; left as the run wrote them',
      );
    }
    if (cancelled || input.signal?.aborted) {
      cancelled = true;
      tally.result.notReached = planned.length;
      left.push(...planned);
      continue;
    }
    const ids: string[] = [];
    for (const id of planned) {
      const one = running.get(recordKey(id));
      if (!one) {
        ids.push(id);
        continue;
      }
      countUnderway(tally.result, one);
      tally.reason(one.why);
      left.push(id);
    }
    if (ids.length === 0) continue;
    const othersUnread = others?.unreadOf(objectApiName);
    if (othersUnread !== undefined) {
      const why = othersUnreadWords(objectApiName, othersUnread);
      tally.result.refused += ids.length;
      tally.reason(why);
      left.push(...ids);
      for (const id of ids) input.onRefused?.(id, why);
      continue;
    }
    const object = assertSoqlIdentifier(objectApiName);
    const wanted = new Map(ids.map((id) => [recordKey(id), id]));
    const allowed = input.fields ? allowedFieldsOf(input.fields, objectApiName) : undefined;

    // The values from before, as the run kept them: each field once, as it
    // was before the run first wrote it (`lastKept`) — of the fields that may
    // be written back, when they are named: a checkpoint's row holds the org's
    // `attributes` and its stamps beside its values, and a restore that took
    // every key of it read them and wrote them.
    const before = new Map<string, Record<string, unknown>>();
    /** Records kept, by key, whose kept values are of no field that may be written back. */
    const noneAllowed = new Set<string>();
    try {
      const batches = await input.backups.batches(backup, objectApiName, RECORDS_PER_CALL);
      for await (const batch of batches ?? []) {
        for (const record of batch) {
          if (typeof record.Id !== 'string' || !wanted.has(recordKey(record.Id))) continue;
          const values = before.get(recordKey(record.Id)) ?? {};
          const stands = input.lastKept === true && laterStands(record);
          for (const [key, value] of Object.entries(record)) {
            if (key === 'Id') continue;
            const field = allowed ? allowed.get(key.toLowerCase()) : key;
            if (field !== undefined && (stands || !(field in values))) values[field] = value;
          }
          if (allowed && Object.keys(values).length === 0) {
            noneAllowed.add(recordKey(record.Id));
            continue;
          }
          before.set(recordKey(record.Id), values);
        }
      }
    } catch (err: unknown) {
      tally.reason(`The values from before the run could not be read: ${extractErrorMessage(err)}`);
      before.clear();
      noneAllowed.clear();
    }
    const nothingAllowed = [...noneAllowed].filter((key) => !before.has(key)).length;
    if (nothingAllowed > 0) {
      tally.reason(
        `${nothingAllowed} ${objectApiName} record(s) hold no value of a field that may be ` +
          'written back now: left as they are',
      );
    }
    for (const key of [...wanted.keys()]) {
      if (before.has(key)) continue;
      tally.result.notKept++;
      wanted.delete(key);
    }
    if (wanted.size === 0) continue;

    // What the records hold now, when they were last modified, and by whom
    // when some writers are the restore's own. A record too wide for one
    // statement is read in column groups, each held to the write its
    // modified date names: merged across a write made between two groups,
    // it would show values that write left under the date of the one before,
    // and be given back over a change made since.
    const named = new Set<string>();
    for (const values of before.values()) {
      for (const field of Object.keys(values)) named.add(assertSoqlIdentifier(field));
    }
    const now = new Map<string, Record<string, unknown>>();
    const readBegan = monotonicNow();
    /** Whether the object says who last changed its records. */
    let saysWho = true;
    const dated = datedByStamp(org, objectApiName);
    const read = async (statement: string): Promise<Array<Record<string, unknown>>> => {
      if (input.signal?.aborted) throw new RestoreStopped();
      const answer = await dated.query(statement);
      return answer.records as Array<Record<string, unknown>>;
    };
    const readNow = async (withWho: boolean): Promise<void> => {
      const who = withWho ? ['LastModifiedById'] : [];
      const columns = ['Id', 'LastModifiedDate', ...who, ...named];
      const perQuery = columns.length > WIDE_COLUMNS ? RECORDS_PER_CALL / 4 : RECORDS_PER_CALL;
      for (const list of idLists([...wanted.values()], perQuery)) {
        const rows = await readColumnsApart(
          `SELECT ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`,
          read,
          { stamp: 'LastModifiedDate' },
        );
        for (const row of rows) {
          if (typeof row.Id === 'string') now.set(recordKey(row.Id), row);
        }
      }
    };
    const stampedSince = (key: string, modified: number): boolean =>
      modified <= (stampedBefore.get(key) ?? Number.NaN);
    try {
      try {
        await readNow(owners !== undefined || meanwhile !== undefined);
      } catch (err: unknown) {
        // An object that does not say who changed its records is read without.
        const words = extractErrorMessage(err);
        if (owners || !meanwhile || !words.includes('LastModifiedById')) throw err;
        saysWho = false;
        await readNow(false);
        tally.reason(whoChangedUnread(words));
      }
      await meanwhile?.judge(
        objectApiName,
        [...now].flatMap(([key, row]) =>
          stampedSince(key, Date.parse(String(row.LastModifiedDate ?? ''))) ? [] : [row],
        ),
      );
    } catch (err: unknown) {
      if (err instanceof RestoreStopped) {
        cancelled = true;
        tally.result.notReached = wanted.size;
        left.push(...wanted.values());
        continue;
      }
      tally.result.refused += wanted.size;
      const why = extractErrorMessage(err);
      tally.reason(why);
      left.push(...wanted.values());
      for (const id of wanted.values()) input.onRefused?.(id, why);
      continue;
    }

    /** What a record is given back: the fields of its values from before that differ now. */
    const toGiveBack = (
      key: string,
      current: Readonly<Record<string, unknown>>,
    ): Record<string, unknown> & { Id: string } => {
      const back: Record<string, unknown> & { Id: string } = { Id: current.Id as string };
      for (const [field, value] of Object.entries(before.get(key) ?? {})) {
        if (!sameValue(value, current[field])) back[field] = empty(value) ? null : value;
      }
      return back;
    };
    /** Whether the restore's own user changed a record last, after the caller read it, and by none of its stamps. */
    const signedOver = (key: string, current: Readonly<Record<string, unknown>>): boolean => {
      const { LastModifiedById: by, LastModifiedDate: date } = current;
      const modified = Date.parse(String(date ?? ''));
      return (
        modified > runEnd &&
        !stampedSince(key, modified) &&
        typeof by === 'string' &&
        owners?.has(recordKey(by)) === true
      );
    };
    const signed = input.changedValues
      ? [...wanted].flatMap(([key, id]) => {
          const current = now.get(key);
          if (!current || !signedOver(key, current)) return [];
          const fields = Object.keys(toGiveBack(key, current)).filter((name) => name !== 'Id');
          return fields.length > 0 ? [{ id, now: current, fields }] : [];
        })
      : [];
    const retyped =
      signed.length > 0 ? await input.changedValues?.(objectApiName, signed) : undefined;

    // What each record is given back: the fields that differ.
    const updates: Array<Record<string, unknown> & { Id: string }> = [];
    /** The records written back whose new date an earlier run of the target reads, by id. */
    const stamping = new Set<string>();
    /** When the writes began, by the org's clock, give or take the drift; read only when stamped. */
    const writesFrom = stampsFor ? Date.now() + (await clock.aheadMs()) - CLOCK_LEEWAY_MS : 0;
    for (const [key, id] of wanted) {
      const current = now.get(key);
      if (!current) {
        tally.result.alreadyGone++;
        input.counted?.(id, 'alreadyGone');
        continue;
      }
      // Someone else's change the restore's own act signed over since is
      // still theirs, whoever the org names.
      const theirs = others?.changeOf(id);
      const modified = theirs?.at ?? Date.parse(String(current.LastModifiedDate ?? ''));
      const typed = retyped?.has(id) === true;
      const lastBy = theirs ? theirs.by : typed ? undefined : current.LastModifiedById;
      // Changed since the run: modified after it, and after what a removal
      // that took back a later run's write of it left on it, by someone
      // other than the restore's own writers.
      const change = meanwhile?.whose(id);
      const unchanged =
        !byAPerson(change) &&
        (modified <= runEnd ||
          stampedSince(key, modified) ||
          (owners !== undefined && typeof lastBy === 'string' && owners.has(recordKey(lastBy))));
      const back = toGiveBack(key, current);
      // Holding every one of them, it has nothing left to be given, whoever
      // changed it last: the run's backup restored, say, or set by hand.
      const holdsThem = Object.keys(back).length === 1;
      if (!unchanged && !input.includeChanged && !holdsThem) {
        tally.result.keptChanged++;
        if (change?.by === 'someone') tally.changedDuring();
        input.onKept?.(id, { by: lastBy, at: modified });
        left.push(id);
        continue;
      }
      if (change?.by === 'automation') tally.redated(change.userId);
      if (holdsThem) {
        tally.result.restored++;
        input.counted?.(id, 'restored');
        // Holding them already, as last modified by the run — or a run after
        // it whose removal gave it back its values: no change since either.
        if (unchanged && stampsFor?.(id) && typeof current.LastModifiedDate === 'string') {
          stamps[current.Id as string] = current.LastModifiedDate;
        }
        continue;
      }
      updates.push(back);
      if (unchanged && stampsFor?.(id)) stamping.add(back.Id);
    }

    /**
     * The records refused for some of their fields, sent again without them,
     * with the fields left out and why. One field the org no longer takes
     * refused the whole record, and every later removal sent it again and
     * was refused the same way: the fields put back with it kept the run's
     * values. Refused then for another, it goes again without that one too:
     * a real org names one restricted picklist of two it refuses.
     */
    const again: Unsettled[] = [];
    /**
     * The records refused `ENTITY_IS_DELETED` naming no field, and why. The
     * org answers so, word for word, an update of a record no longer there
     * and one that sets a lookup to a record in its recycle bin, in a single
     * write as in a collection. Read as gone, a record whose parent stays in
     * the bin would be counted no longer in the org, and none of its other
     * fields written.
     */
    const unnamed: Array<Unsettled & { why: string }> = [];
    const refused = (record: { Id: string }, words: string): void => {
      tally.result.refused++;
      tally.reason(words);
      const id = wanted.get(recordKey(record.Id)) ?? record.Id;
      left.push(id);
      input.onRefused?.(id, words);
    };
    const whole = (record: { Id: string }): void => {
      tally.result.restored++;
      input.counted?.(wanted.get(recordKey(record.Id)) ?? record.Id, 'restored');
    };
    const gone = (record: { Id: string }): void => {
      tally.result.alreadyGone++;
      input.counted?.(wanted.get(recordKey(record.Id)) ?? record.Id, 'alreadyGone');
    };
    const stopped = (records: ReadonlyArray<{ Id: string }>): void => {
      cancelled = true;
      tally.result.notReached = (tally.result.notReached ?? 0) + records.length;
      left.push(...records.map((record) => wanted.get(recordKey(record.Id)) ?? record.Id));
    };
    /**
     * A record sent in full but for the fields the org refused: given back
     * whole when there are none, given back but for them when any of it was
     * written, refused for them otherwise, and named with them.
     */
    const settled = ({ record, leftOut }: Unsettled, written: boolean): void => {
      if (leftOut.length === 0) {
        whole(record);
        return;
      }
      if (written) {
        // Its fields left out keep the run's values: the run settles, and
        // nothing more is sent for them.
        tally.without();
      } else {
        tally.result.refused++;
        left.push(wanted.get(recordKey(record.Id)) ?? record.Id);
      }
      givenWithout.set(recordKey(record.Id), {
        fields: leftOut.flatMap(({ fields }) => fields),
        words: tally.leftOn(record.Id, leftOut),
      });
    };
    /** `item` without `fields`, sent again; settled when nothing else of it is left to write. */
    const goOnWithout = (item: Unsettled, fields: readonly string[]): void => {
      const record: Record<string, unknown> & { Id: string } = { Id: item.record.Id };
      for (const field of Object.keys(item.record)) {
        if (!fields.includes(field)) record[field] = item.record[field];
      }
      if (Object.keys(record).length > 1) again.push({ ...item, record });
      else settled(item, item.given);
    };
    /** What the org answered of a record sent whole, or without the fields it refused before. */
    const answered = (item: Unsettled, answer: UpdateAnswer): void => {
      if (answer.success === true) {
        settled(item, true);
        return;
      }
      const fields = fieldsRefused(answer.errors, item.record);
      const why = refusedWords(answer.errors, item.record, fields);
      if (fields.length > 0) {
        goOnWithout({ ...item, leftOut: [...item.leftOut, { fields, why }] }, fields);
      } else if (codeOf(answer) === 'ENTITY_IS_DELETED') {
        unnamed.push({ ...item, why });
      } else {
        refused(item.record, why);
      }
    };
    /**
     * What an update is about to write over, kept before it is sent: the
     * values the records hold now of the fields it writes, as read just
     * before. Whether it may go; when they could not be kept, its records
     * are refused, with why. Its records sent again without a refused field
     * write fewer of the same fields, already kept.
     */
    const keptFirst = async (
      batch: ReadonlyArray<Record<string, unknown> & { Id: string }>,
    ): Promise<boolean> => {
      const keep = input.keep;
      if (!keep) return true;
      const held = batch.map((record) => {
        const current = now.get(recordKey(record.Id)) ?? {};
        const values: Record<string, unknown> = { Id: record.Id };
        for (const field of Object.keys(record)) {
          if (field !== 'Id') values[field] = current[field] ?? null;
        }
        return values;
      });
      try {
        await keep(objectApiName, held);
        return true;
      } catch (err: unknown) {
        const words =
          `What these ${batch.length} ${objectApiName} record(s) hold now could not be kept ` +
          `before they were written (${extractErrorMessage(err)}), so none of them was written: ` +
          'nothing is written over that cannot be put back.';
        for (const record of batch) refused(record, words);
        return false;
      }
    };
    /** The records the read before a call left out of it, by key: settled, no later call sends them. */
    const leftAlone = new Set<string>();
    /** Whether the records are held to their dates alone: whose a change is is not told. */
    const byDate = !input.readAgainBut || !saysWho;
    const ownKeys = new Set(byDate ? [] : input.readAgainBut?.map(recordKey));
    /** Held to their dates, the records the restore wrote itself since it read them, by key. */
    const ownDate = new Set<string>();
    const redate = (key: string, date: string | undefined): void => {
      now.set(key, { ...now.get(key), LastModifiedDate: date });
    };
    /** What the org dates `items` now, those someone else changed since they were read told. */
    const datesOf = async <T extends { record: ToWrite }>(
      items: readonly T[],
      told: ReadonlySet<T>,
    ): Promise<Map<T, RecordRead<ChangedSince>>> => {
      const dates = await changedSinceRead(
        dated,
        object,
        items.map((item): ReadRecord => {
          const { Id } = item.record;
          return { ...now.get(recordKey(Id)), Id, changedAsItWaited: told.has(item) };
        }),
        ownKeys,
        !byDate,
      );
      return new Map(
        items.flatMap((item) => {
          const key = recordKey(item.record.Id);
          const dated = dates.get(key);
          if (!dated) return [];
          // Signed over by the act before this read.
          const theirs = others?.changeOf(item.record.Id);
          const readAt = Date.parse(String(now.get(key)?.LastModifiedDate ?? ''));
          if (theirs && theirs.at > readAt) return [[item, { ...dated, theirs }] as const];
          if (Number.isFinite(dated.at) && ownDate.delete(key)) {
            redate(key, new Date(dated.at).toISOString());
          }
          return [[item, dated] as const];
        }),
      );
    };
    /**
     * Send `items` in one call, but those whose record someone else changed
     * since it was read, up to the write itself: those are left as they are,
     * and so is every one when the org does not say, a change unread being no
     * proof of none.
     *
     * @param toWrite - What is sent of an item's record.
     * @returns The org's answer to each of those it is to be settled by, and
     *   the items not reached, the restore stopped before them.
     */
    const sendAsRead = async <T extends { record: ToWrite }>(
      items: readonly T[],
      toWrite: (item: T) => ToWrite,
      keepFirst = false,
    ): Promise<{ answers: Array<[T, UpdateAnswer]>; notReached: T[] }> => {
      if (input.signal?.aborted) return { answers: [], notReached: [...items] };
      const done = new Set<T>();
      let kept = !keepFirst;
      const leave = (item: T): void => {
        leftAlone.add(recordKey(item.record.Id));
        done.add(item);
      };
      const outcomes = await updateUnlessChanged<T, UpdateAnswer, ChangedSince>({
        rows: items,
        clock,
        givesBack: true,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.includeChanged
          ? { read: { began: readBegan, of: new Map() } }
          : byDate && !items.some(({ record }) => ownDate.has(recordKey(record.Id)))
            ? { read: { began: readBegan, of: datesRead(items, now) } }
            : {}),
        readAgain: (rows, told) => readFrom(() => datesOf(rows, told)),
        send: async (rows, condition) => {
          if (!kept) {
            if (!(await keptFirst(rows.map(({ record }) => record)))) {
              for (const item of rows) done.add(item);
              return undefined;
            }
            kept = true;
          }
          wrote = true;
          const answers = answersOf(
            await org.update(objectApiName, rows.map(toWrite), condition),
            rows.length,
          );
          // Read back at once: read once every call is through, the date of an edit
          // made meanwhile as the same user is taken for the one given here.
          const given = rows.flatMap(({ record: { Id } }, place) =>
            answers[place]?.success === true && stamping.has(Id) ? [Id] : [],
          );
          Object.assign(stamps, await stampsWritten(org, object, given, writesFrom, writerOf));
          return answers;
        },
      });
      const answers: Array<[T, UpdateAnswer]> = [];
      let unread: { words: string; items: T[] } | undefined;
      for (const [item, outcome] of outcomes) {
        if ('answer' in outcome) {
          answers.push([item, outcome.answer]);
          if (byDate && outcome.answer.success === true) {
            const key = recordKey(item.record.Id);
            ownDate.add(key);
            redate(key, undefined);
          }
        } else if ('failed' in outcome) {
          const errors = [extractErrorMessage(outcome.failed)];
          answers.push([item, { success: false, errors }]);
        } else if ('theirs' in outcome) {
          leave(item);
          tally.result.keptChanged++;
          const id = wanted.get(recordKey(item.record.Id)) ?? item.record.Id;
          input.onKept?.(id, outcome.theirs);
          left.push(id);
        } else if ('changing' in outcome) {
          leave(item);
          refused(item.record, CHANGED_EACH_TIME);
        } else {
          leave(item);
          unread ??= { words: extractErrorMessage(outcome.unread), items: [] };
          unread.items.push(item);
        }
      }
      for (const { record } of unread?.items ?? []) {
        refused(
          record,
          `Whether someone changed these ${unread?.items.length ?? 0} ${objectApiName} record(s) since they ` +
            `were read could not be read (${unread?.words ?? ''}), so none of them was ` +
            'written: what they hold now may be someone else’s.',
        );
      }
      return {
        answers,
        notReached: items.filter((item) => !outcomes.has(item) && !done.has(item)),
      };
    };
    const prices = new PricesGivenBack(org, input.wholePlan === true);
    const calls = await prices.calls(objectApiName, updates, RECORDS_PER_CALL);
    for (const [at, call] of calls.entries()) {
      const items: Unsettled[] = [];
      for (const given of await prices.settled(objectApiName, call)) {
        const item: Unsettled = { ...given, given: false };
        if (Object.keys(item.record).length > 1) items.push(item);
        else settled(item, false);
      }
      const sent = await sendAsRead(items, ({ record }) => record, true);
      for (const [item, answer] of sent.answers) answered(item, answer);
      if (sent.notReached.length > 0) {
        stopped([...sent.notReached.map(({ record }) => record), ...calls.slice(at + 1).flat()]);
        break;
      }
    }

    // Until none is left: refused again, a record goes again without the
    // fields refused since, or its lookups are told apart.
    while (unnamed.length > 0 || again.length > 0) {
      // Gone, or a lookup to a record in the bin: told apart by whether the
      // record is still there, one read of up to 200 of them by their Ids, sent
      // only once the org refused some. Still there, the refused lookup is the
      // one the org was sent, or, of several, the one it refuses alone.
      /** Records still there that were sent several lookups, and what each one sent alone met. */
      const probes: Array<{
        item: Unsettled;
        record: Unsettled['record'];
        lookups: string[];
        written: string[];
        refusedAlone: Array<{ field: string; why: string }>;
      }> = [];
      const asDeleted = unnamed.splice(0);
      if (asDeleted.length > 0 && input.signal?.aborted) {
        stopped(asDeleted.map(({ record }) => record));
      } else if (asDeleted.length > 0) {
        const there = await stillThere(
          org,
          object,
          asDeleted.map(({ record }) => record.Id),
        );
        if (there.unread !== undefined) {
          tally.reason(
            `Whether ${asDeleted.length} ${objectApiName} record(s) refused as deleted are still in ` +
              `the org could not be read (${there.unread}): left to be given back again`,
          );
        }
        for (const { why, ...item } of asDeleted) {
          const { record } = item;
          if (there.unread !== undefined) {
            refused(record, why);
            continue;
          }
          if (!there.live.has(recordKey(record.Id))) {
            gone(record);
            continue;
          }
          const lookups = Object.keys(record).filter(
            (field) => field !== 'Id' && isRecordId(record[field]),
          );
          if (lookups.length === 0) {
            // There, and sent no lookup: refused for something else of it.
            refused(record, why);
          } else if (lookups.length === 1) {
            goOnWithout({ ...item, leftOut: [...item.leftOut, { fields: lookups, why }] }, lookups);
          } else {
            probes.push({ item, record, lookups, written: [], refusedAlone: [] });
          }
        }
      }
      let probing = probes.length > 0;
      const untouched = ({ record }: { record: { Id: string } }): boolean =>
        !leftAlone.has(recordKey(record.Id));
      for (
        let round = 0;
        probing && probes.some(({ lookups }) => lookups.length > round);
        round++
      ) {
        const asked = probes.filter((probe) => probe.lookups.length > round && untouched(probe));
        for (let at = 0; at < asked.length; at += RECORDS_PER_CALL) {
          const sent = await sendAsRead(
            asked.slice(at, at + RECORDS_PER_CALL),
            ({ record, lookups }) => ({
              Id: record.Id,
              [lookups[round]]: record[lookups[round]],
            }),
          );
          for (const [probe, answer] of sent.answers) {
            const field = probe.lookups[round];
            if (answer.success === true) probe.written.push(field);
            else {
              const why = refusedWords(answer.errors, probe.record, [field]);
              probe.refusedAlone.push({ field, why });
            }
          }
          if (sent.notReached.length > 0) {
            stopped(probes.filter(untouched).map(({ record }) => record));
            probing = false;
            break;
          }
        }
      }
      for (const probe of probing ? probes.filter(untouched) : []) {
        const byWhy = new Map<string, string[]>();
        for (const { field, why } of probe.refusedAlone) {
          byWhy.set(why, [...(byWhy.get(why) ?? []), field]);
        }
        goOnWithout(
          {
            record: probe.record,
            leftOut: [
              ...probe.item.leftOut,
              ...[...byWhy].map(([why, fields]) => ({ fields, why })),
            ],
            given: probe.item.given || probe.written.length > 0,
          },
          probe.lookups,
        );
      }

      const resent = again.splice(0);
      for (let at = 0; at < resent.length; at += RECORDS_PER_CALL) {
        const sent = await sendAsRead(
          resent.slice(at, at + RECORDS_PER_CALL),
          ({ record }) => record,
        );
        for (const [item, answer] of sent.answers) answered(item, answer);
        if (sent.notReached.length > 0) {
          stopped(
            [...sent.notReached, ...resent.slice(at + RECORDS_PER_CALL)].map(
              ({ record }) => record,
            ),
          );
          break;
        }
      }
    }
  }
  return {
    objects,
    left,
    ...(givenWithout.size > 0 ? { without: givenWithout } : {}),
    wrote,
    cancelled,
    stamps,
  };
}

/**
 * The `LastModifiedDate` the org gives the records a restore wrote back — or
 * an undelete brought back (`SyncRunUndelete`) — by id, of those its user
 * last modified since its writes began: a record someone else modified since
 * keeps their change. Best effort: records that
 * cannot be read back are left unstamped, and so is every one when the org
 * does not say who the restore writes as.
 */
export async function stampsWritten(
  org: Pick<RemovalOrg, 'query'>,
  object: string,
  ids: readonly string[],
  from: number,
  writerOf: () => Promise<string | undefined>,
): Promise<Record<string, string>> {
  const stamps: Record<string, string> = {};
  if (ids.length === 0) return stamps;
  const user = await writerOf();
  if (user === undefined) return stamps;
  for (const list of idLists(ids)) {
    let rows: Array<Record<string, unknown>>;
    try {
      const answer = await org.query(
        `SELECT Id, LastModifiedDate, LastModifiedById FROM ${object} WHERE Id IN (${list})`,
      );
      rows = answer.records as Array<Record<string, unknown>>;
    } catch {
      continue;
    }
    for (const row of rows) {
      if (
        typeof row.Id === 'string' &&
        typeof row.LastModifiedDate === 'string' &&
        typeof row.LastModifiedById === 'string' &&
        recordKey(row.LastModifiedById) === user &&
        Date.parse(row.LastModifiedDate) >= from
      ) {
        stamps[row.Id] = row.LastModifiedDate;
      }
    }
  }
  return stamps;
}

/** A stop that came while a restore read the records it puts back. */
class RestoreStopped extends Error {}

/**
 * What a removal deleted, per object, for the audit trail, with what it gave
 * back counted as updated, what it brought back from the recycle bin as
 * created, and what the target refused it as failed, each object once.
 */
export function withRestoreAudit(
  deleted: readonly AuditObjectCounts[],
  restored: readonly SyncRestoreObjectResult[],
  undeleted: readonly SyncUndeleteObjectResult[] = [],
): AuditObjectCounts[] {
  const merged = deleted.map((object) => ({ ...object }));
  for (const object of undeleted) {
    const created = object.undeleted + (object.madeAgain ?? 0);
    if (created + object.refused === 0) continue;
    const entry = merged.find((counts) => counts.objectApiName === object.objectApiName);
    if (entry) {
      entry.created += created;
      entry.failed += object.refused;
    } else {
      merged.push({
        objectApiName: object.objectApiName,
        created,
        updated: 0,
        deleted: 0,
        failed: object.refused,
      });
    }
  }
  for (const object of restored) {
    const updated = object.restored + (object.restoredWithout ?? 0);
    if (updated + object.refused === 0) continue;
    const entry = merged.find((counts) => counts.objectApiName === object.objectApiName);
    if (entry) {
      entry.updated += updated;
      entry.failed += object.refused;
    } else {
      merged.push({
        objectApiName: object.objectApiName,
        created: 0,
        updated,
        deleted: 0,
        failed: object.refused,
      });
    }
  }
  return merged;
}
