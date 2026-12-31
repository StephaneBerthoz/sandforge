/**
 * Cycle FK patcher stage (pass 2) of the Forge execution pipeline.
 *
 * Records inserted with `Foo.BarId = null` because Bar had not been cloned
 * yet at insert time would stay disconnected without this pass. Pending
 * updates are grouped by (objectApiName, newId) so multiple FK fields on
 * the same record collapse to a single UPDATE call, then dispatched
 * through `deps.updateRecords` in per-object batches.
 *
 * Those batches are bounded by the same REST limit as pass 1.
 * `deps.updateRecords` is wired onto `conn.sobject(name).update(records)`,
 * and jsforce only splits an oversized array when `options.allowRecursive`
 * is set, which that call site did not pass — so the whole array went out
 * as one request. Pass 1 was bounded and pass 2, which it feeds, was not:
 * a cyclic clone (Account.ParentId, Contact.ReportsToId) of more than 200
 * records still failed entirely, one stage later. The call site passes it
 * now, with the duplicate-rule header, and this stage still bounds its own
 * batches.
 *
 * A run that writes through the Bulk API (`bulkUpdate`) sends an object's
 * updates as Bulk API jobs from `FORGE_BULK_MIN_ROWS` of them, ten thousand a
 * job: a clone of a whole org owes its second pass by the million. An object
 * an active duplicate rule watches (`restOnly`) is updated by REST all the
 * same — a rule refuses an update as it refuses an insert, and only the REST
 * call's header waives it. An update a job's chunk was refused for a limit
 * goes again by REST as one a call of 200 was refused for, out of the same
 * allowance.
 *
 * An update the target's automation refuses for a Salesforce limit — a
 * trigger on the object that runs a query per record, past the 100 a call
 * allows — is the call's refusal, not the record's: the updates it refused go
 * again, a record on its own first, then in calls half as large, down to one,
 * and the object's later calls go at the size that went through
 * (`sendSplittingOnLimits`). Updates are idempotent and keep no journal line
 * per call, so an update sent again never writes twice. The sizes and the
 * smaller calls are the run's (`splitting`), shared with its first pass. A
 * pass handed none — Seed's — splits nothing: its updates go in calls of 200,
 * and one refused for a limit fails as the org refused it.
 *
 * An update refused for a record the target could not lock, and a call that
 * never reached it, go again after a wait, three times at most, as the rows
 * of the first pass do (`UpdateResends`). And a refusal that names some of
 * the lookups of an update leaves those empty and no other: the rest of the
 * update goes again without them.
 *
 * Between the insert of a record and its update here, minutes go by, hours in a
 * clone of a whole org, and someone may open it and set a lookup still empty.
 * So the records of each call are read right before it goes, and only what is
 * still empty is sent, held to that read (`fillWhereLeft`); before a job, which
 * no date can hold, they are read as well. What someone set stays, and is said.
 *
 * What the target refused none of and still does not have — the network broke
 * the call each time, a record stayed locked — is owed (`lookupsOwed.ts`):
 * handed back to the run while it has a pass to come, and named in the report
 * of the last one, for the run to be taken up.
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  UpdateResult,
} from '../ForgeExecutor.js';
import { limitCauseOf, type GovernorLimitCause } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  fillWhereLeft,
  notSaidWhy,
  WHOSE_NOT_KNOWN,
  whatIsLeftToFill,
  type OrgToFill,
  type WhereLeft,
} from '../../../core/common/fillWhereLeft.js';
import {
  BULK_CHUNK,
  FULL_CALL_SIZE,
  allowedFor,
  limitNoteText,
  limitSplitting,
  sendSplittingOnLimits,
  type CallKey,
  type LimitNote,
  type LimitSplitting,
  type SmallerCalls,
  type SplitRun,
} from '../../../core/common/governorLimit.js';
import { LookupPatchSet } from '../../../core/common/lookupPatches.js';
import { whatFillsItIn } from '../../../core/common/platformRecords.js';
import { LOOKUP_FILTER_REFUSAL } from '../../../core/common/refusedFields.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import {
  CHANGED_EACH_TIME_SENT,
  type WriteCondition,
} from '../../../core/common/updateUnlessChanged.js';
import { fillingIn, sentSince } from '../../../core/engine/sameSentTwice.js';
import type { IdRemapper } from '../IdRemapper.js';
import { logger } from '../../../logger.js';
import { FORGE_BULK_MIN_ROWS } from '../ForgeBatchStrategy.js';
import { BulkJobLostError, FORGE_BULK_JOB_ROWS, type BulkWriteAnswer } from '../forgeBulkWrite.js';
import {
  WRITE_API_MAX_BATCH,
  summarizeRecordForError,
  type PendingFkUpdate,
} from './BatchWriter.js';
import type { LockedRowAnswer, LockedSends } from './lockedSends.js';
import { setByOthersNote } from './LookupsLeftOwed.js';
import { CANCELLED_AS_THEY_WERE, CANCELLED_BEFORE_THEM } from './lookupsAtTheStop.js';
import { LookupsOwed, recordToName, recordsOwing } from './lookupsOwed.js';
import { UPDATE_SENDS, UpdateResends, refusedForALock } from './UpdateResends.js';

/** Inputs for {@link patchCycleFkUpdates}. */
export interface CycleFkPatchInput {
  /** Nullified cycle FKs collected during pass-1 inserts. */
  pendingFkUpdates: readonly PendingFkUpdate[];
  /**
   * Source→target ID mappings accumulated during the full execution: Forge's
   * remapper, or the map a Seed clone keeps, which runs this pass too and
   * owes lookups on records it created alone.
   */
  remapper: Pick<IdRemapper, 'get'> & Partial<Pick<IdRemapper, 'wasUpdated'>>;
  /** Update dep — when omitted, pass 2 is skipped entirely. */
  updateRecords: ForgeExecutorDeps['updateRecords'];
  /** ID of the target Salesforce org. */
  targetOrgId: string;
  /** Master toggle — `false` in dry-run mode (no target writes allowed). */
  enabled: boolean;
  /** Progress sink for the synthetic `__pass2__` event. */
  onProgress: (event: ForgeProgressEvent) => void;
  /**
   * Patch what can be patched now and hand the rest back, silently.
   *
   * The pass runs once at the end of a clone, which is too late for a field a
   * *sibling* insert reads: an opportunity's price book is nullified at
   * insert, and its line items are refused because the opportunity has no
   * price book yet. Called this way after each node, it settles what the run
   * has learned so far and says nothing about the rest, which is still owed
   * and may well resolve later.
   */
  deferUnresolved?: boolean;
  /** Collects the updates that could not be resolved, or whose call broke, when deferring. */
  stillPending?: PendingFkUpdate[];
  /**
   * Whether the run was cancelled, asked before each call. Once it says so,
   * no call more is sent: the lookups of the calls left are counted as left
   * empty, and said so. Without it, a clone cancelled during the pass went
   * on writing to the target until its last lookup.
   */
  stopped?: () => boolean;
  /**
   * Told of each update the target took, with what it filled in: a run that
   * keeps its journal and fills in its lookups node by node keeps there what
   * it filled in, for a run that takes it up to owe again only the rest.
   */
  onPatched?: (objectApiName: string, update: Readonly<Record<string, unknown>>) => void;
  /**
   * Told once the target has answered a call, and what it took has been told
   * to `onPatched`, before the pass sends anything else: what a run keeps in
   * its journal of that call goes to disk then. Held to the next turn, the
   * marks of the call would be lost to a process killed meanwhile, and the
   * part taking the run up would send its lookups again.
   */
  onAnswered?: () => void;
  /**
   * The target, its records read right before the call that fills them in, or
   * the job: only the lookups still empty go, and what someone set since the
   * run created their record stays. Absent, they go unread: a rehearsal's.
   */
  target?: OrgToFill;
  /** Told, once the pass is through, of each lookup someone set since, which stays: a note a lookup. */
  onSetSince?: (note: ExecutionObjectError) => void;
  /** Told of each such lookup as it is read, by the update that would have set it: the run owes it no more. */
  onLeftAsSet?: (objectApiName: string, update: Readonly<Record<string, unknown>>) => void;
  /** Told of each lookup left as it is, still owed, for naming another record nothing says whose: see `WHOSE_NOT_KNOWN`. */
  onWhoseNotKnown?: (recordId: string, field: string) => void;
  /**
   * Told of each lookup of an update a lookup filter of the target refused,
   * which stays empty: the record, by its id in the target, and the field.
   * A verification of the run tells it from a lookup that broke.
   */
  onRefusedByFilter?: (objectApiName: string, field: string, recordId: string) => void;
  /**
   * Told of each lookup of an update the target refused for good, whatever
   * for: the record, by its id in the target, and the field, which stays
   * empty. What a record written after reads of it is known by it.
   */
  onRefused?: (objectApiName: string, field: string, recordId: string) => void;
  /**
   * The size each object's updates go at once a limit of the target's
   * automation refused one of its calls, and the smaller calls the run allows
   * itself: the run's, shared with its first pass, so that what one node's
   * pass learned holds for the passes after it. Absent, the pass splits
   * nothing.
   */
  splitting?: LimitSplitting;
  /**
   * Send one object's updates as one Bulk API job and answer each
   * (`forgeBulkWrite`): what a run that writes through the Bulk API sends an
   * object's updates as, from `FORGE_BULK_MIN_ROWS` of them. Throws only once
   * the job was closed and could not be read back. Absent, every update goes
   * by REST, as it always did.
   */
  bulkUpdate?: (
    objectApiName: string,
    records: Record<string, unknown>[],
  ) => Promise<BulkWriteAnswer>;
  /**
   * Objects whose updates go by REST whatever their number: those an active
   * duplicate rule of the target watches, which only the REST call's header
   * waives. Read only with `bulkUpdate`.
   */
  restOnly?: ReadonlySet<string>;
  /**
   * Objects the org said the Bulk API does not write, in the run: the run's
   * own (`BulkTransport.bulkUnsupported`), so an object its first write or an
   * earlier node's pass learned that of is not sent as a job again, and one
   * this pass learns it of is not sent so by the passes after. Absent, the
   * pass keeps its own. Read only with `bulkUpdate`.
   */
  bulkUnsupported?: Set<string>;
  /** Where the updates sent again for a record lock are counted: the run's own. */
  lockedSends?: LockedSends;
  /** Waits out the delay before updates the target could not take yet go again. */
  wait?: (ms: number) => Promise<void>;
  /** Whether no call of the run reaches the target any more: see {@link UpdateResends}. */
  targetGone?: () => boolean;
  /**
   * Of a sample of the whole org, whether a lookup owed names a record the
   * run was never to write: one outside its plan, or one of the plan gone
   * from the source since it was drawn. Such a lookup stays empty, told to
   * `onLeftOutsideTheSample` by its object and field, and is no failure of
   * the pass: said "could not be resolved", it failed the run for a record
   * the sample left out by design.
   */
  outsideTheSample?: (update: PendingFkUpdate) => boolean;
  /**
   * What to say of a lookup whose record the run did not write, when it knows
   * why: the record, and what the target refused it with. Absent, or without
   * an answer, the lookup is said to name a record that was not cloned.
   */
  leftOut?: (update: PendingFkUpdate) => string[] | undefined;
  /** Told of each lookup left empty for {@link outsideTheSample}. */
  onLeftOutsideTheSample?: (objectApiName: string, field: string) => void;
}

/** The code a duplicate rule refuses a row with: a job carries no header that waives it. */
const DUPLICATE_RULE_REFUSAL = 'DUPLICATES_DETECTED';

/**
 * Times an update a job could not answer for goes by REST after it: the
 * job's chunks run side by side, and two of them updating children of one
 * record wait on its lock.
 */
const SENDS_AFTER_A_JOB = 3;

/**
 * Rounds an update goes again without the lookups the target refused it on,
 * as an inserted row goes without its fields: a refusal on another lookup,
 * once the first are left out, gets a round of its own.
 */
const ROUNDS_WITHOUT_LOOKUPS = 3;

/**
 * Whether an update a job refused goes once more by REST: refused for a lock,
 * by a duplicate rule the REST call's header waives, or with an error that
 * did not read as exactly one (`forgeBulkWrite` reads one into `errorDetails`).
 */
function goesAgainByRest(result: UpdateResult): boolean {
  const details = result.errorDetails;
  return (
    details?.length !== 1 ||
    details[0].statusCode === DUPLICATE_RULE_REFUSAL ||
    refusedForALock(result)
  );
}

/**
 * The value an update sets first, which the updates of a job are sorted by:
 * those that point at one record go together, in one of the job's chunks,
 * rather than wait on its lock from two.
 */
function valueSet(update: Readonly<Record<string, unknown>>): string {
  const field = Object.keys(update).find((name) => name !== 'Id');
  const value = field === undefined ? undefined : update[field];
  return typeof value === 'string' ? value : '';
}

/**
 * How a run of updates sent by REST is priced, and whether a job's chunk
 * refused them for a limit already: see `SplitRun`.
 */
type SplitHow = Pick<
  SplitRun<Record<string, unknown>, UpdateResult>,
  'pricedAs' | 'paid' | 'refusedIn'
>;

/** The updates of a call the target did not take that the caller sends again. */
interface UpdatesLeft {
  /** Told that a call never reached the target: what it carried is looked at before it goes again. */
  readonly unreached?: () => void;
  /** Those it could not take yet, to go as they are; absent, they fail. */
  readonly again?: Record<string, unknown>[] | undefined;
  /** Those it refused on some of their lookups, without them; absent, they fail whole. */
  readonly without?: Record<string, unknown>[] | undefined;
}

/** Why no answer came of an update: its call threw, or it was not sent, in words. */
type NoAnswer = { readonly failed: unknown } | { readonly notSent: string };

/** What the sizes of an object's updates are kept under. */
function updateKey(objectApiName: string): CallKey {
  return { objectApiName, op: 'update' };
}

/** The log line of an object whose updates a limit first refused. */
function logFirstRefusal(report: SmallerCalls): void {
  const who = report.automation ?? "the target's automation";
  logger.warn(
    `[forge] ${report.objectApiName}: ${who} hit ${report.limit ?? 'a Salesforce limit'} on an ` +
      `update of ${report.from} records — sending a record on its own, then smaller calls.`,
  );
}

/**
 * A refused update as the lookups its refusal names and the rest of it, which
 * goes again without them — or nothing when it is to fail whole: an error
 * that names none of its lookups, or none left to send.
 */
function splitOnTheNamed(
  update: Readonly<Record<string, unknown>>,
  result: UpdateResult,
): { named: Record<string, unknown>; rest: Record<string, unknown> } | undefined {
  const details = result.errorDetails ?? [];
  const isLookup = (field: string): boolean => field !== 'Id' && field in update;
  if (details.length === 0 || !details.every((detail) => detail.fields.some(isLookup))) {
    return undefined;
  }
  const refused = new Set(details.flatMap((detail) => detail.fields));
  const named: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(update)) {
    if (field === 'Id' || refused.has(field)) named[field] = value;
    if (field === 'Id' || !refused.has(field)) rest[field] = value;
  }
  return lookupsIn(rest) > 0 ? { named, rest } : undefined;
}

/** What a lookup of a record is found by. */
function lookupKey(recordId: string, fieldName: string): string {
  return `${recordId}\u0000${fieldName}`;
}

/** What a pass says of the lookups someone set since, in few words. */
function leftAsSet(count: number): string {
  return count === 1
    ? '1 lookup set to another record since, left as it is'
    : `${String(count)} lookups set to another record since, left as they are`;
}

/** The lookups one update fills in: every field it carries but the record's Id. */
function lookupsIn(update: Record<string, unknown>): number {
  return Object.keys(update).filter((field) => field !== 'Id').length;
}

/**
 * Patch nullified cycle FKs whose targets are now cloned. Emits the
 * synthetic `__pass2__` progress event and returns the error entry for
 * the execution summary — `null` when pass 2 did not run or ran clean.
 */
export async function patchCycleFkUpdates(
  input: CycleFkPatchInput,
): Promise<ExecutionObjectError | null> {
  if (!input.enabled || !input.updateRecords || input.pendingFkUpdates.length === 0) {
    return null;
  }
  const pass = new CycleFkPass(input);
  await pass.patch(input.pendingFkUpdates);
  return pass.finish();
}

/** Records the index below holds before it doubles. */
const INITIAL_RECORDS = 1024;
/** Fullness of the index past which it doubles. */
const RECORDS_LOAD = 0.6;

/** First 32-bit hash of a record id (FNV-1a). */
function idHashA(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Second 32-bit hash of a record id, independent of the first. */
function idHashB(id: string): number {
  let h = 0x9747b28c;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

/**
 * Which records owe lookups in more than one part of what the second pass is
 * handed — the pages of what a run's journal owes — told from a first read of
 * those parts (`note`), so that the pass gathers what each such record owes
 * into one update (`CycleFkPass.patch`).
 *
 * A record's lookups are owed together as its row is written, but a page of
 * the journal ends where it ends, and a run taken up where it stopped owes
 * lookups in its own part as well as the parts before it: such a record took
 * an update per page, and two values of the same lookup, one per page, went
 * one after the other with neither said. Kept under two hashes of the
 * record's id and none of the id, a few bytes a record, whatever the run
 * wrote: two records whose hashes meet are both taken for records owing in
 * several parts, which costs them a wait to the end of the pass, never a
 * lookup.
 */
export class RecordsOwingAcrossParts {
  private capacity = INITIAL_RECORDS;
  private used = 0;
  private h1 = new Uint32Array(this.capacity);
  private h2 = new Uint32Array(this.capacity);
  /** The part a record was first seen in, plus one; 0 for a free slot. */
  private firstPart = new Float64Array(this.capacity);
  /** Whether a record was seen in another part than its first. */
  private several = new Uint8Array(this.capacity);

  /** Note that the record `recordId` owes a lookup in part `part`. */
  note(part: number, recordId: string): void {
    const a = idHashA(recordId);
    const b = idHashB(recordId);
    const slot = this.find(a, b);
    if (slot >= 0) {
      if (this.firstPart[slot] !== part + 1) this.several[slot] = 1;
      return;
    }
    if (this.used + 1 > this.capacity * RECORDS_LOAD) this.grow();
    const free = this.freeSlotFor(b);
    this.h1[free] = a;
    this.h2[free] = b;
    this.firstPart[free] = part + 1;
    this.used++;
  }

  /** Whether the record `recordId` owes lookups in more than one part. */
  spans(recordId: string): boolean {
    const slot = this.find(idHashA(recordId), idHashB(recordId));
    return slot >= 0 && this.several[slot] === 1;
  }

  private find(a: number, b: number): number {
    const mask = this.capacity - 1;
    for (let slot = b & mask; ; slot = (slot + 1) & mask) {
      if (this.firstPart[slot] === 0) return -1;
      if (this.h1[slot] === a && this.h2[slot] === b) return slot;
    }
  }

  private freeSlotFor(b: number): number {
    const mask = this.capacity - 1;
    let slot = b & mask;
    while (this.firstPart[slot] !== 0) slot = (slot + 1) & mask;
    return slot;
  }

  private grow(): void {
    const { h1, h2, firstPart, several } = this;
    this.capacity *= 2;
    this.h1 = new Uint32Array(this.capacity);
    this.h2 = new Uint32Array(this.capacity);
    this.firstPart = new Float64Array(this.capacity);
    this.several = new Uint8Array(this.capacity);
    for (let i = 0; i < firstPart.length; i++) {
      if (firstPart[i] === 0) continue;
      const slot = this.freeSlotFor(h2[i]);
      this.h1[slot] = h1[i];
      this.h2[slot] = h2[i];
      this.firstPart[slot] = firstPart[i];
      this.several[slot] = several[i];
    }
  }
}

/**
 * The second pass over lookups handed to it in parts — a page of what a
 * run's journal owes at a time — and counted as one: one `__pass2__` event
 * and one error entry once every part is through (`finish`). What a record
 * owes in several parts (`RecordsOwingAcrossParts`) is held back as each
 * part goes by and gathered into one update, sent once the last part is
 * through (`sendHeld`): one update a record, whichever parts owe it, and two
 * values of one of its lookups said as a conflict, wherever they were owed.
 */
export class CycleFkPass {
  private resolvedCount = 0;
  // Counted apart from the samples, which are a few: counted by them, a run
  // that left twelve lookups empty reported three.
  private unresolvedCount = 0;
  /** Lookups only an insert sets whose record is written now, after their row: left empty for good. */
  private insertOnlyLost = 0;
  private readonly unresolved: ExecutionErrorSample[] = [];
  // Counted by lookup, as the resolved ones are: a record owing two goes in
  // one update, and counted once when that update was refused, it read as one
  // lookup of two resolved when neither was written.
  private pass2Failed = 0;
  private readonly pass2Samples: ExecutionErrorSample[] = [];
  /** Of those, the lookups the target refused none of: the run still owes them. */
  private readonly owed = new LookupsOwed();
  /** The lookups someone set since their record was created: left as they are, and owed no more. */
  private readonly setSince = new LookupsOwed();
  /** Whether the pass read the target already: see `OrgToFill.pastWhatWasJustWritten`. */
  private looked = false;
  /** The lookups this pass was handed, by record and field, when it defers what it cannot set. */
  private readonly handedOver = new Map<string, PendingFkUpdate>();
  /** The lookups of the calls a cancel kept from being sent, and their objects. */
  private notSent = 0;
  private readonly notSentObjects = new Set<string>();
  /** Whether one of those is of a record the target held before the run, whose lookup may not be empty. */
  private notSentOfOld = false;
  private cancelled = false;
  /** Lookups handed to the pass, in every part. */
  private handed = 0;
  /** What the records owing in several parts owe, gathered across them: see `sendHeld`. */
  private readonly held = new LookupPatchSet();
  /** The updates being sent, which tell the records the run created. */
  private sending = this.held;
  /** The run's sizes and allowance, or the pass's own when it splits nothing: see `splits`. */
  private readonly splitting: LimitSplitting;
  /** Whether an update refused for a limit is sent again smaller: only by a pass handed the run's. */
  private readonly splits: boolean;
  /** Objects the org said the Bulk API does not update: updated by REST from then on. */
  private readonly bulkUnsupported: Set<string>;
  /** The sends of the updates the target could not take yet. */
  private readonly resends: UpdateResends;

  constructor(private readonly input: Omit<CycleFkPatchInput, 'pendingFkUpdates'>) {
    this.splits = input.splitting !== undefined;
    this.splitting = input.splitting ?? limitSplitting(0);
    this.bulkUnsupported = input.bulkUnsupported ?? new Set<string>();
    this.resends = new UpdateResends(input.wait, input.targetGone, this.splitting.again);
  }

  /** The limit an update was refused for, when the pass splits: see {@link splits}. */
  private limitOf(result: UpdateResult | undefined): GovernorLimitCause | undefined {
    return this.splits && result && !result.success ? limitCauseOf(result.errors) : undefined;
  }

  /**
   * Patch one part of the lookups owed.
   *
   * @param heldBack - Whether a record owes lookups in other parts as well:
   *   what it owes is held, and goes with what those owe (`sendHeld`).
   */
  async patch(
    pendingFkUpdates: readonly PendingFkUpdate[],
    heldBack?: (update: PendingFkUpdate) => boolean,
  ): Promise<void> {
    const { input } = this;
    if (!input.enabled || !input.updateRecords || pendingFkUpdates.length === 0) return;
    this.handed += pendingFkUpdates.length;
    const owed = new LookupPatchSet();
    for (const upd of pendingFkUpdates) {
      this.take(upd, heldBack?.(upd) === true ? this.held : owed);
    }
    await this.send(owed);
  }

  /** Send what the records owing in several parts owe, once every part is through. */
  async sendHeld(): Promise<void> {
    await this.send(this.held);
  }

  /** Count one lookup owed, and add it to the updates of `owed` when it can be filled in. */
  private take(upd: PendingFkUpdate, owed: LookupPatchSet): void {
    const { input } = this;
    const { remapper } = input;
    const newRefId = recordToName(upd, remapper);
    if (!newRefId) {
      if (input.deferUnresolved) {
        input.stillPending?.push(upd);
        return;
      }
      if (input.outsideTheSample?.(upd)) {
        input.onLeftOutsideTheSample?.(upd.objectApiName, upd.fieldName);
        return;
      }
      this.unresolvedCount++;
      if (this.unresolved.length < 3) {
        this.unresolved.push({
          recordSummary: `${upd.objectApiName} source=${upd.sourceId ?? '?'} target=${upd.newId} ${upd.fieldName}=<source ${upd.sourceRefId}>`,
          messages: input.leftOut?.(upd) ?? [
            `Cycle FK '${upd.fieldName}' could not be resolved — referenced parent (source ${upd.sourceRefId}) was not cloned`,
          ],
        });
      }
      return;
    }
    // Only an insert sets it, and its record went in after the row: sent, the
    // update is refused — and takes the row's other lookups of that update
    // down with it. Said to be left empty instead, once, as it now is.
    if (upd.insertOnly) {
      // Said once the run wrote all it writes: a record to come may set it.
      if (input.deferUnresolved) {
        input.stillPending?.push(upd);
        return;
      }
      this.insertOnlyLost++;
      if (this.unresolved.length < 3) {
        this.unresolved.push({
          recordSummary: `${upd.objectApiName} source=${upd.sourceId ?? '?'} target=${upd.newId} ${upd.fieldName}`,
          messages: [
            `Lookup '${upd.fieldName}' left empty: only an insert sets it, and the record it names ` +
              `(source ${upd.sourceRefId}) was written after this one` +
              whatFillsItIn(upd.objectApiName, upd.fieldName, newRefId),
          ],
        });
      }
      return;
    }
    // Detect dup-on-same-record collisions (same record, same field,
    // different remapped target) — surface explicitly so the user
    // can investigate ambiguous polymorphic FKs (Task.WhatId etc.).
    const patched = owed.add({
      objectApiName: upd.objectApiName,
      recordId: upd.newId,
      fieldName: upd.fieldName,
      value: newRefId,
      matched: upd.sourceId !== undefined && remapper.wasUpdated?.(upd.sourceId) === true,
      found: upd.found,
    });
    if (!patched.taken) {
      this.unresolvedCount++;
      if (this.unresolved.length < 3) {
        this.unresolved.push({
          recordSummary: `${upd.objectApiName} source=${upd.sourceId ?? '?'} target=${upd.newId} ${upd.fieldName}`,
          messages: [
            `Conflicting cycle FK update for ${upd.fieldName}: ${String(patched.kept)} vs ${newRefId}`,
          ],
        });
      }
      return;
    }
    if (input.deferUnresolved && input.stillPending) {
      this.handedOver.set(lookupKey(upd.newId, upd.fieldName), upd);
    }
    this.resolvedCount++;
  }

  /**
   * Send the updates `owed` holds, per object: as Bulk API jobs when the run
   * sends them and the object owes enough of them (`jobsFor`), otherwise in
   * calls of the REST limit.
   */
  private async send(owed: LookupPatchSet): Promise<void> {
    this.sending = owed;
    for (const [objectApiName, recordsToUpdate] of owed.updates()) {
      if (this.jobsFor(objectApiName, recordsToUpdate.length)) {
        await this.sendAsJobs(objectApiName, recordsToUpdate);
        continue;
      }
      await this.sendByRest(objectApiName, recordsToUpdate);
    }
  }

  /**
   * Send the updates of one object by REST (`sendObject`), again after a wait
   * those the target could not take yet, and again without them those it
   * refused on some of their lookups: see the module's header.
   *
   * @param how - How the first of those sends is paid: see `SplitRun`.
   * @param sends - Times an update the target could not take yet goes at most.
   */
  private async sendByRest(
    objectApiName: string,
    recordsToUpdate: readonly Record<string, unknown>[],
    how?: SplitHow,
    sends = UPDATE_SENDS,
  ): Promise<void> {
    let left = recordsToUpdate;
    const firstSentAt = Date.now();
    let unreached = false;
    for (let round = 0; left.length > 0; round++) {
      const without: Array<Record<string, unknown>> = [];
      const goingWithout = round < ROUNDS_WITHOUT_LOOKUPS ? without : undefined;
      const send = (): Promise<void> =>
        this.resends.send(objectApiName, left, sends, (updates, again, sent) => {
          const sendThem = (): Promise<void> =>
            this.sendObject(
              objectApiName,
              updates,
              { again, without: goingWithout, unreached: () => void (unreached = true) },
              round === 0 && sent === 0 ? how : undefined,
            );
          return unreached ? sentSince({ firstSentAt }, sendThem) : sendThem();
        });
      await (round > 0 ? this.splitting.again.during('fields', send) : send());
      left = without;
    }
  }

  /**
   * Whether `count` updates of `objectApiName` go as Bulk API jobs: the run
   * sends them, they are `FORGE_BULK_MIN_ROWS` or more, and the object is
   * neither one a duplicate rule watches nor one the org said the Bulk API
   * does not update. What a limit did to the object's updates is read job by
   * job (`sendAsJobs`).
   */
  private jobsFor(objectApiName: string, count: number): boolean {
    const { input } = this;
    return (
      input.bulkUpdate !== undefined &&
      count >= FORGE_BULK_MIN_ROWS &&
      input.restOnly?.has(objectApiName) !== true &&
      !this.bulkUnsupported.has(objectApiName)
    );
  }

  /** Count the lookups of updates a cancel kept from being sent. */
  private leaveNotSent(objectApiName: string, records: readonly Record<string, unknown>[]): void {
    for (const record of records) {
      this.notSent += lookupsIn(record);
      this.notSentOfOld ||= !this.sending.created(String(record['Id']));
    }
    if (records.length > 0) this.notSentObjects.add(objectApiName);
  }

  /**
   * Send the updates of one object in calls of the REST limit, or of the size
   * a limit cut the object's updates to, read again before each call, after
   * asking whether the run was cancelled before each. The updates a call of
   * more than one was refused for a limit go again at once, a record on its
   * own first, then in calls half as large (`sendSplittingOnLimits`); one
   * refused so on its own, kept from smaller calls because records sent on
   * their own were refused too, or past the smaller calls the run allows
   * itself, fails with a sentence that says so after the org's.
   *
   * @param left - Where the updates the caller sends again go: see
   *   {@link UpdatesLeft}.
   * @param how - How the calls cut smaller are paid, and whether a job's
   *   chunk refused the updates for a limit already: see `SplitRun`.
   */
  private async sendObject(
    objectApiName: string,
    recordsToUpdate: readonly Record<string, unknown>[],
    left: UpdatesLeft,
    how?: SplitHow,
  ): Promise<void> {
    const { input } = this;
    const { targetOrgId } = input;
    const updateRecords = input.updateRecords;
    if (!updateRecords || recordsToUpdate.length === 0) return;
    const askStopped = (): boolean => {
      if (!this.cancelled) this.cancelled = input.stopped?.() === true;
      return this.cancelled;
    };
    if (askStopped()) {
      this.leaveNotSent(objectApiName, recordsToUpdate);
      return;
    }
    // The updates of a call no answer came of, read by the settle of that
    // call: one rejected call does not abandon the rest, whose records are
    // independent FK patches.
    const unanswered = new Map<Record<string, unknown>, NoAnswer>();
    const outcome = await sendSplittingOnLimits<Record<string, unknown>, UpdateResult>(
      recordsToUpdate,
      {
        key: updateKey(objectApiName),
        sizes: this.splitting.sizes,
        allowance: this.splitting.allowance,
        maxSize: WRITE_API_MAX_BATCH['rest'],
        ...how,
        beforeEachSend: () => (askStopped() ? 'stop' : undefined),
        send: async (part) => {
          this.splitting.again.went();
          const send = (rows: readonly Record<string, unknown>[], condition?: WriteCondition) =>
            fillingIn(
              () =>
                condition
                  ? updateRecords(targetOrgId, objectApiName, [...rows], condition)
                  : updateRecords(targetOrgId, objectApiName, [...rows]),
              this.sending.created,
            );
          return { answers: await this.sendWhereEmpty(objectApiName, part, send, unanswered) };
        },
        limited: (answer) => this.limitOf(answer),
        settle: (part, answers, again, notes) => {
          this.settleUnanswered(objectApiName, part, unanswered, left);
          this.settleAnswers(objectApiName, part, answers, again, notes, left, unanswered);
          for (const update of part) unanswered.delete(update);
          input.onAnswered?.();
        },
        onFirstRefusal: logFirstRefusal,
      },
    );
    // Stopped before a call by a cancel: that call and every one after it
    // were never sent. No call is stopped as one that may have written.
    if (outcome.stopped) {
      this.leaveNotSent(objectApiName, [...outcome.stopped.part, ...outcome.stopped.rest]);
    }
  }

  /** What tells the lookups of an object still empty from those someone set, and what the pass does of each. */
  private whereEmpty(objectApiName: string): WhereLeft {
    const { input } = this;
    return {
      matched: ({ Id }) => !this.sending.created(String(Id)),
      heldThen: ({ Id }, field) => this.sending.foundIn(String(Id), field),
      unsure: ({ Id, ...values }, field) => {
        input.onWhoseNotKnown?.(String(Id), field);
        this.countOwed(objectApiName, [{ Id, [field]: values[field] }], [WHOSE_NOT_KNOWN]);
      },
      already: ({ Id, ...values }, field) =>
        input.onPatched?.(objectApiName, { Id, [field]: values[field] }),
      kept: ({ Id, ...values }, field) => {
        this.setSince.add(objectApiName, { Id, [field]: values[field] });
        this.resolvedCount--;
        input.onLeftAsSet?.(objectApiName, { Id, [field]: values[field] });
      },
    };
  }

  /** The target to read, what the run itself wrote a moment ago dated before any change to come; none to read. */
  private async lookedAt(): Promise<OrgToFill | undefined> {
    const { target } = this.input;
    if (target && !this.looked) {
      this.looked = true;
      await target.pastWhatWasJustWritten();
    }
    return target;
  }

  /**
   * Send one call of updates through `send`, each lookup only where the target
   * still holds it empty, and answer an update each. Those no answer came of
   * go in `unanswered`, with why.
   */
  private async sendWhereEmpty(
    objectApiName: string,
    part: readonly Record<string, unknown>[],
    send: (
      rows: readonly Record<string, unknown>[],
      condition?: WriteCondition,
    ) => Promise<readonly UpdateResult[]>,
    unanswered: Map<Record<string, unknown>, NoAnswer>,
  ): Promise<Array<UpdateResult | undefined>> {
    const org = await this.lookedAt();
    if (!org) {
      try {
        return [...(await send(part))];
      } catch (failed) {
        for (const update of part) unanswered.set(update, { failed });
        return [];
      }
    }
    const came = await fillWhereLeft({
      objectApiName,
      rows: part,
      org,
      send,
      ...this.whereEmpty(objectApiName),
    });
    return part.map((update) => {
      const of = came.get(update);
      if (of === undefined) return undefined;
      if ('answer' in of) return of.answer;
      if ('theirs' in of) return { id: String(update['Id']), success: true, errors: [] };
      unanswered.set(
        update,
        'failed' in of
          ? { failed: of.failed }
          : {
              notSent:
                'unread' in of
                  ? notSaidWhy(extractErrorMessage(of.unread))
                  : CHANGED_EACH_TIME_SENT,
            },
      );
      return undefined;
    });
  }

  /**
   * Settle the updates of a call no answer came of: those of a call that threw
   * (`callThrew`), and those not sent, the target not saying what they still
   * lack, which go again after a wait or stay owed.
   */
  private settleUnanswered(
    objectApiName: string,
    batch: readonly Record<string, unknown>[],
    unanswered: ReadonlyMap<Record<string, unknown>, NoAnswer>,
    left: UpdatesLeft,
  ): void {
    const threw = new Map<unknown, Record<string, unknown>[]>();
    for (const update of batch) {
      const why = unanswered.get(update);
      if (!why) continue;
      if ('failed' in why) threw.set(why.failed, [...(threw.get(why.failed) ?? []), update]);
      else if (left.again) left.again.push(update);
      else this.leaveOwed(objectApiName, [update], [why.notSent]);
    }
    for (const [error, updates] of threw) this.callThrew(objectApiName, updates, error, left);
  }

  /**
   * Settle what one call answered: the updates the target took, those the
   * caller sends again (`left`), and the others it refused — those of `again`
   * aside, which go again in smaller calls, and of `unanswered`, settled apart.
   */
  private settleAnswers(
    objectApiName: string,
    batch: readonly Record<string, unknown>[],
    updateResults: readonly (UpdateResult | undefined)[],
    again: ReadonlySet<number>,
    notes: ReadonlyMap<number, LimitNote>,
    left: UpdatesLeft,
    unanswered: ReadonlyMap<Record<string, unknown>, NoAnswer>,
  ): void {
    const { input } = this;
    for (let i = 0; i < batch.length; i++) {
      if (again.has(i) || unanswered.has(batch[i])) continue;
      const r = updateResults[i];
      if (!r) {
        // An answer shorter than its batch says nothing of the records past
        // its end, and nothing is not success: left uncounted, their lookups
        // read as resolved. Counted as left empty, as the insert of a batch
        // counts the rows its answer leaves out.
        this.leaveOwed(
          objectApiName,
          [batch[i]],
          [
            `No result returned for record (API truncated batch: ${updateResults.filter(Boolean).length}/${batch.length})`,
          ],
        );
      } else if (r.success) {
        // One nothing was left to send of has told its lookups: see `whereEmpty`.
        if (lookupsIn(batch[i]) > 0) input.onPatched?.(objectApiName, batch[i]);
        this.countLockAnswer(objectApiName, batch[i], 'written');
      } else if (left.again && refusedForALock(r)) {
        left.again.push(batch[i]);
        this.countLockAnswer(objectApiName, batch[i], 'again');
      } else {
        const split = left.without && !notes.has(i) ? splitOnTheNamed(batch[i], r) : undefined;
        if (split) left.without?.push(split.rest);
        const locked = refusedForALock(r) ? 'locked' : 'refused';
        this.countLockAnswer(objectApiName, batch[i], split ? 'goes-on' : locked);
        this.refused(objectApiName, split?.named ?? batch[i], r, notes.get(i));
        // Locked through every send, it was refused for nothing it carries.
        if (locked === 'locked') this.owed.add(objectApiName, batch[i]);
      }
    }
  }

  /** Count the answer of an update sent again for a lock, known by its record throughout. */
  private countLockAnswer(
    objectApiName: string,
    update: Readonly<Record<string, unknown>>,
    answer: LockedRowAnswer,
  ): void {
    this.input.lockedSends?.answered(objectApiName, 'update', update['Id'], answer);
  }

  /**
   * Count an update the target refused: its lookups stay empty, and a filter
   * that named one is told. One refused for a limit and not sent again says
   * why after the org's words (`note`): sent on its own, kept whole, or past
   * the smaller calls the run allows itself.
   */
  private refused(
    objectApiName: string,
    update: Readonly<Record<string, unknown>>,
    result: UpdateResult,
    note?: LimitNote,
  ): void {
    this.tellRefusedByFilter(objectApiName, update, result);
    for (const field of Object.keys(update)) {
      if (field !== 'Id') this.input.onRefused?.(objectApiName, field, String(update['Id']));
    }
    this.pass2Failed += lookupsIn(update);
    if (this.pass2Samples.length < 3) {
      this.pass2Samples.push({
        recordSummary: summarizeRecordForError(update),
        messages:
          note === undefined
            ? result.errors
            : [
                ...result.errors,
                limitNoteText(
                  note,
                  allowedFor(this.splitting.allowance, updateKey(objectApiName)),
                  'run',
                ),
              ],
      });
    }
  }

  /**
   * Settle the updates of a call that threw: sent again when it never reached
   * the target, owed when no send of it had an answer (`leaveOwed`), and left
   * empty, with what it threw, when the target refused it whole. One rejected
   * batch does not abandon the rest: the records in the other batches are
   * independent FK patches.
   */
  private callThrew(
    objectApiName: string,
    batch: readonly Record<string, unknown>[],
    err: unknown,
    left: UpdatesLeft,
  ): void {
    const what = whatTheWriteLeft(err);
    if (left.again && what === 'not-received') {
      left.unreached?.();
      left.again.push(...batch);
      return;
    }
    if (what !== 'not-written') {
      this.leaveOwed(objectApiName, batch, [extractErrorMessage(err)]);
      return;
    }
    for (const record of batch) this.pass2Failed += lookupsIn(record);
    if (this.pass2Samples.length < 3) {
      this.pass2Samples.push({
        recordSummary: `${objectApiName} batch failed`,
        messages: [extractErrorMessage(err)],
      });
    }
  }

  /**
   * Leave the lookups of `updates` owed, no send of them having had an answer:
   * handed back to a run that has a pass to come, otherwise counted as left
   * empty and named, with why.
   */
  private leaveOwed(
    objectApiName: string,
    updates: readonly Record<string, unknown>[],
    why: string[],
  ): void {
    const { stillPending } = this.input;
    const kept: Record<string, unknown>[] = [];
    for (const update of updates) {
      const pending = Object.keys(update).flatMap((field) => {
        const handed = this.handedOver.get(lookupKey(String(update['Id']), field));
        return handed ? [handed] : [];
      });
      if (stillPending && pending.length > 0) {
        stillPending.push(...pending);
        this.resolvedCount -= pending.length;
        continue;
      }
      kept.push(update);
    }
    this.countOwed(objectApiName, kept, why);
  }

  /** Count the lookups of `updates` as left as they are, owed, and name them with why. */
  private countOwed(
    objectApiName: string,
    updates: readonly Record<string, unknown>[],
    why: string[],
  ): void {
    const kept = new LookupsOwed();
    for (const update of updates) {
      this.pass2Failed += lookupsIn(update);
      this.owed.add(objectApiName, update);
      kept.add(objectApiName, update);
    }
    for (const lookup of kept.list()) {
      if (this.pass2Samples.length >= 3) return;
      this.pass2Samples.push({
        recordSummary: `${objectApiName} ${recordsOwing(lookup)}: ${lookup.field} not set`,
        messages: why,
      });
    }
  }

  /**
   * Send updates of one object as Bulk API jobs of `FORGE_BULK_JOB_ROWS`,
   * sorted by the value each sets, after asking whether the run was cancelled
   * before each job. What a job took is marked once its results are read; an
   * update it could not answer for itself — left unprocessed, refused for a
   * lock, by a duplicate rule, or with an error that does not read as one —
   * goes again by REST, an update refused for a lock up to three times. A job
   * that wrote nothing has its updates sent by REST, and once the org says
   * the Bulk API does not update the object, every update of it after, as
   * does a job that threw before the org held anything of it. Of a job lost
   * once closed, and of the updates a job never answered for, what the target
   * still lacks goes (`sendTheLost`).
   *
   * An update a job's chunk refused for a limit goes again by REST as one a
   * call of `BULK_CHUNK` refused (`SplitRun.refusedIn`), out of the run's
   * allowance; the jobs of the object still to send go by REST at the size
   * kept, as far as the allowance pays every one of their calls, each one
   * more than the job, and once it is spent a job planned stays a job.
   */
  private async sendAsJobs(
    objectApiName: string,
    recordsToUpdate: readonly Record<string, unknown>[],
  ): Promise<void> {
    const { input } = this;
    const bulkUpdate = input.bulkUpdate;
    if (!bulkUpdate) return;
    const sorted = recordsToUpdate
      .map((record, at) => ({ record, at, value: valueSet(record) }))
      .sort((a, b) => (a.value === b.value ? a.at - b.at : a.value < b.value ? -1 : 1))
      .map(({ record }) => record);
    const key = updateKey(objectApiName);
    const { sizes, allowance } = this.splitting;
    for (let offset = 0; offset < sorted.length; offset += FORGE_BULK_JOB_ROWS) {
      let job = sorted.slice(offset, offset + FORGE_BULK_JOB_ROWS);
      if (!this.cancelled) this.cancelled = input.stopped?.() === true;
      if (this.cancelled) {
        this.leaveNotSent(objectApiName, job);
        continue;
      }
      // A limit cut the object's updates: a job's chunks of 200 are the calls
      // that were refused, and the job goes by REST at the size kept, as far
      // as the allowance pays for each of its calls, before the first goes.
      // The key is spent once they went — a spent key's calls go at 200 — and
      // what it did not pay for goes as the job it was planned as, or at 200
      // under the threshold of a job.
      const size = sizes.of(key);
      if (size < FULL_CALL_SIZE) {
        const asked = Math.ceil(job.length / size);
        const granted = allowance.take(key, asked);
        sizes.countExtraCalls(key, granted);
        const byRest = job.slice(0, granted * size);
        try {
          await this.sendByRest(objectApiName, byRest, {
            pricedAs: 'job',
            paid: { calls: granted },
          });
        } finally {
          if (granted < asked) sizes.spend(key);
        }
        if (granted === asked) continue;
        job = job.slice(byRest.length);
        if (this.cancelled) {
          this.leaveNotSent(objectApiName, job);
          continue;
        }
        if (job.length < FORGE_BULK_MIN_ROWS) {
          await this.sendByRest(objectApiName, job);
          continue;
        }
      }
      job = await this.stillEmptyBeforeAJob(objectApiName, job);
      if (job.length === 0) continue;
      let answer: BulkWriteAnswer;
      try {
        answer = await bulkUpdate(objectApiName, job);
      } catch (err) {
        if (!(err instanceof BulkJobLostError)) {
          // Thrown before the org held anything of it — no connection to the
          // target: nothing was updated, and an update sent twice sets the
          // same value, so the job's updates go by REST.
          await this.sendByRest(objectApiName, job);
          continue;
        }
        // Closed, and what it did could not be read back.
        logger.warn(
          `[forge] ${objectApiName}: a Bulk API job of ${job.length} updates was lost ` +
            `(${extractErrorMessage(err)}) — what the target still lacks of them is sent by REST.`,
        );
        await this.sendTheLost(objectApiName, job);
        continue;
      }
      if (answer.aborted) {
        // Cancelled while the job was open: it updated nothing.
        this.cancelled = true;
        this.leaveNotSent(objectApiName, job);
        continue;
      }
      if (answer.untouched) {
        if (answer.untouched.unsupported) this.bulkUnsupported.add(objectApiName);
        await this.sendByRest(objectApiName, job);
        continue;
      }
      const again: Array<Record<string, unknown>> = [];
      const maybeTaken: Array<Record<string, unknown>> = [];
      const limitedRecords: Array<Record<string, unknown>> = [];
      const limitedAnswers: UpdateResult[] = [];
      let cause: GovernorLimitCause | undefined;
      job.forEach((record, i) => {
        const state = answer.rows[i] ?? 'unprocessed';
        const result = answer.answers[i];
        const limited = state === 'answered' ? this.limitOf(result) : undefined;
        if (limited && result) {
          // Refused with its chunk for a limit: by REST, as a call of 200 refused.
          cause ??= limited;
          limitedRecords.push(record);
          limitedAnswers.push(result);
        } else if (state === 'answered' && result?.success) {
          input.onPatched?.(objectApiName, record);
        } else if (state === 'may-have-written') {
          maybeTaken.push(record);
        } else if (state !== 'answered' || !result || goesAgainByRest(result)) {
          again.push(record);
          if (state === 'answered' && result && refusedForALock(result)) {
            this.countLockAnswer(objectApiName, record, 'again');
          }
        } else {
          const split = splitOnTheNamed(record, result);
          if (split) again.push(split.rest);
          this.refused(objectApiName, split?.named ?? record, result);
        }
      });
      // The marks of what the job took go to disk before anything else is sent.
      input.onAnswered?.();
      if (maybeTaken.length > 0) await this.sendTheLost(objectApiName, maybeTaken);
      // What the job could not answer for goes by REST, and what it refused on
      // some of its lookups goes without them.
      await this.sendByRest(objectApiName, again, undefined, SENDS_AFTER_A_JOB);
      // Never sent at 200 again: a record on its own first, then halves, out
      // of the same allowance, or left refused as the org refused them.
      await this.sendByRest(objectApiName, limitedRecords, {
        refusedIn: { from: BULK_CHUNK, answers: limitedAnswers, ...(cause ? { cause } : {}) },
      });
    }
  }

  /**
   * Of the updates of a job about to go, what the target still lacks: read
   * right before, as no date holds a job to what was read. What someone sets
   * while it runs is not seen. Those the target would not say of go by REST,
   * which asks it again.
   */
  private async stillEmptyBeforeAJob(
    objectApiName: string,
    job: Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    const org = await this.lookedAt();
    if (!org) return job;
    const { toSend, unread } = await whatIsLeftToFill({
      objectApiName,
      rows: job,
      org,
      ...this.whereEmpty(objectApiName),
    });
    this.input.onAnswered?.();
    await this.sendByRest(objectApiName, unread);
    return toSend;
  }

  /**
   * Send by REST, of updates a job may have carried out, what the target still
   * lacks: it is asked before each call. Those it never says of stay owed.
   */
  private async sendTheLost(
    objectApiName: string,
    lost: readonly Record<string, unknown>[],
  ): Promise<void> {
    const { input } = this;
    input.onAnswered?.();
    await this.splitting.again.during('answerLost', () =>
      this.sendByRest(
        objectApiName,
        lost,
        undefined,
        input.target ? UPDATE_SENDS : SENDS_AFTER_A_JOB,
      ),
    );
  }

  /**
   * Tell `onRefusedByFilter` of each lookup of a refused update that a lookup
   * filter of the target named: the update fails whole and leaves it empty.
   */
  private tellRefusedByFilter(
    objectApiName: string,
    update: Readonly<Record<string, unknown>>,
    result: UpdateResult,
  ): void {
    const told = this.input.onRefusedByFilter;
    const recordId = update['Id'];
    if (!told || typeof recordId !== 'string') return;
    const named = new Set(
      (result.errorDetails ?? [])
        .filter((detail) => detail.statusCode === LOOKUP_FILTER_REFUSAL)
        .flatMap((detail) => detail.fields),
    );
    for (const field of Object.keys(update)) {
      if (field !== 'Id' && named.has(field)) told(objectApiName, field, recordId);
    }
  }

  /**
   * Say what the pass came to, in every part: the `__pass2__` event, and the
   * error entry for the summary — `null` when it had nothing to do, ran
   * clean, or, deferring, resolved nothing yet.
   */
  finish(): ExecutionObjectError | null {
    const { resolvedCount, unresolvedCount, insertOnlyLost, pass2Failed, notSent, setSince } = this;
    if (this.handed === 0) return null;
    for (const lookup of setSince.list()) this.input.onSetSince?.(setByOthersNote(lookup));
    const totalAttempted = resolvedCount + unresolvedCount + insertOnlyLost + setSince.count;
    if (
      this.input.deferUnresolved &&
      resolvedCount === 0 &&
      setSince.count === 0 &&
      pass2Failed === 0 &&
      insertOnlyLost === 0
    ) {
      // Nothing was owed yet; saying so on every node would be noise.
      return null;
    }
    const leftEmpty = pass2Failed + unresolvedCount + insertOnlyLost + notSent;
    this.input.onProgress({
      objectName: '__pass2__',
      status: leftEmpty > 0 ? 'error' : 'done',
      progress: 100,
      message:
        `Pass 2 (cycle FK update): ${resolvedCount - pass2Failed - notSent}/${totalAttempted} resolved` +
        (setSince.count > 0 ? `; ${leftAsSet(setSince.count)}` : '') +
        (notSent > 0 ? `; cancelled with ${notSent} not sent` : ''),
    });
    if (leftEmpty > 0) {
      // What the cancel left goes first: the samples are cut at three.
      const stoppedSample: ExecutionErrorSample[] =
        notSent > 0
          ? [
              {
                recordSummary: `${[...this.notSentObjects].join(', ')}: ${notSent} lookup${notSent === 1 ? '' : 's'} not sent`,
                messages: [this.notSentOfOld ? CANCELLED_AS_THEY_WERE : CANCELLED_BEFORE_THEM],
              },
            ]
          : [];
      return {
        objectApiName: '__pass2__',
        stage: 'insert',
        failedCount: leftEmpty,
        attemptedCount: totalAttempted,
        samples: [...stoppedSample, ...this.pass2Samples, ...this.unresolved].slice(0, 3),
        ...(this.owed.count > 0 ? { lookupsOwed: this.owed.list() } : {}),
      };
    }
    return null;
  }
}
