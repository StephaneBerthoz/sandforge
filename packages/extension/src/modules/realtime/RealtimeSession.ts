import type {
  ConflictStrategy,
  FieldResolution,
  RealTimeEventResult,
  RealTimeSyncMetrics,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import { CdcSubscription, nothingSubscribed, type SubscribeOutcome } from './CdcSubscription.js';
import { isOwnWrite, type ChangeEvent } from './changeEvent.js';
import type { CometdTransport } from './cometdTransport.js';
import {
  eventResultOf,
  partsOf,
  recordResultsOf,
  type EventResult,
  type RecordResult,
} from './eventOutcome.js';
import { heldAfter, LaterWrites, type WrittenChange } from './laterWrites.js';
import { SessionTally } from './sessionTally.js';
import { SESSION_TEXTS } from './sessionTexts.js';
import { batchOrder, type BatchPart } from './batchOrder.js';
import type {
  Applied,
  FoundDeletions,
  HeldChange,
  LeftByDecision,
  RealtimeApplier,
  Resolution,
} from './RealtimeApplier.js';
import type { ReplayStore } from './ReplayStore.js';

/** One change as the feed shows it. */
export interface FeedEvent extends RealTimeEventResult {
  replayId: number;
  objectApiName: string;
  changeType: string;
  recordIds: string[];
  commitTimestamp: string;
  changedFields: Record<string, unknown>;
  commitUser: string;
  transactionKey: string;
}

/** What a change the feed shows came to since: see {@link RealtimeSink.settled}. */
export interface SettledEvent extends RealTimeEventResult {
  objectApiName: string;
  replayId: number;
}

/** A change shown some records of which are held for a decision, and what became of each. */
interface OpenEvent {
  objectApiName: string;
  replayId: number;
  records: Map<string, RecordResult>;
}

/** What a session asks of the writer of one object. */
export type ChangeApplier = Pick<RealtimeApplier, 'apply' | 'resolve'> &
  Partial<Pick<RealtimeApplier, 'takenAlong' | 'deletions' | 'carrier'>>;

/** Where a session is. */
export type SessionState = 'connecting' | 'syncing' | 'error' | 'disconnected';

/** What the page is told of a session. */
export interface SessionSnapshot {
  status: SessionState;
  sessionId: string;
  watchedObjects: string[];
  refused: Array<{ objectApiName: string; reason: string }>;
  notes: string[];
  error?: string;
}

/** Where a session's news goes. */
export interface RealtimeSink {
  /** Changes processed in one flush, oldest first. */
  events(batch: FeedEvent[]): void;
  /** What changes given to {@link events} came to since, their held records decided or dropped. */
  settled(changes: SettledEvent[]): void;
  /** A change held for a decision. */
  conflict(change: HeldChange): void;
  /** The session changed state on its own: it lost its connection, got it back, or gave up. */
  status(snapshot: SessionSnapshot): void;
}

/** What a session is started with. */
export interface RealtimeSessionConfig {
  sessionId: string;
  /** Objects whose change events are received. */
  watchedObjects: string[];
  /** Watched objects whose changes are written to the target, by API name. */
  appliers: ReadonlyMap<string, ChangeApplier>;
  /** Longest a received change waits before it is processed. */
  flushIntervalMs: number;
  /** Most changes processed together. */
  maxBatchSize: number;
}

/** The changes of one object to write at once, and what writes them. */
interface PartToWrite {
  part: BatchPart;
  applier: ChangeApplier;
  events: ChangeEvent[];
}

/** Take in what `applying` says became of a part's changes. */
type SettlePart = (
  part: BatchPart,
  applier: ChangeApplier,
  applying: () => Promise<Applied>,
) => Promise<void>;

/** Dependencies of a {@link RealtimeSession}. */
export interface RealtimeSessionDeps {
  /** A new CometD connection to the source org, with credentials fresh enough to use. */
  openTransport: () => Promise<CometdTransport>;
  /** Resume points of the source org's channels, and when a quiet one was first listened to. */
  replayStore: Pick<ReplayStore, 'get' | 'save'> &
    Partial<Pick<ReplayStore, 'since' | 'markSince'>>;
  sink: RealtimeSink;
  log: (message: string) => void;
  now?: () => number;
  /** The language it says its notes and refusals in; English when absent. */
  say?: Say;
}

/**
 * Pauses between attempts to reconnect a session whose connection the org
 * closed for good — an access token that expired under a long session is the
 * usual cause, and a new connection carries a fresh one.
 */
const RECONNECT_DELAYS_MS = [2_000, 10_000, 30_000];

/** How far back the per-minute rate looks. */
const RATE_WINDOW_MS = 60_000;

/**
 * One real-time session: the source org's change events for the watched
 * objects, written to the target for the objects the user applies.
 *
 * Changes are processed in batches, in the order the org sent them. After each
 * batch the replay id of its last change is stored per channel, so a session
 * started later on the same org resumes right after it — what was received but
 * not yet processed when a session stops is replayed, not lost.
 */
export class RealtimeSession {
  private readonly say: Say;
  private state: SessionState = 'disconnected';
  private subscription: CdcSubscription | undefined;
  private watched: string[] = [];
  private refused: Array<{ objectApiName: string; reason: string }> = [];
  private notes: string[] = [];
  /** What the limits of the target's automation cost its writes: see {@link sayLimits}. */
  private limitNotes: string[] = [];
  /** The order products it created without the source's list price: see {@link noteListPrices}. */
  private listPricesLeftOut = 0;
  /** The prices it wrote at the amount of the target's standard price: see {@link notePricesAtStandard}. */
  private pricesAtStandard = 0;
  /** What its deletions leave its removal unable to undo: see {@link sayDeletions}. */
  private deletionNotes: string[] = [];
  private error: string | undefined;
  /** What the last attempt to reopen its connection failed on: see {@link lostTo}. */
  private notReopenedFor: unknown;
  private stopped = false;
  /** Settles {@link halted}: called by {@link stop}. */
  private halt: () => void = () => {};
  /** Settled once the session is stopped, for a start still on its way. */
  private readonly halted = new Promise<void>((resolve) => {
    this.halt = resolve;
  });

  private buffer: ChangeEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> = Promise.resolve();
  /** The last batch or decision given its turn to write: see {@link inTurn}. */
  private turn: Promise<unknown> = Promise.resolve();

  private readonly held = new Map<string, { change: HeldChange; applier: ChangeApplier }>();
  /** The decisions taken and not answered yet, by the change each is on. */
  private readonly deciding = new Map<string, { decision: string; answer: Promise<Resolution> }>();
  /** What was written since of the records a change is held for, by {@link recordOf}. */
  private readonly laterWrites = new LaterWrites();
  /** The changes shown that each held one stands for, by the id it is held under. */
  private readonly shownHeld = new Map<string, OpenEvent[]>();
  /** Those of them settled since the page was last told, and when it was. */
  private readonly unsaid = new Set<OpenEvent>();
  private saidAt = 0;
  private readonly tally = new SessionTally();

  private startedAt = 0;
  private lastEventAt: number | undefined;
  private received = 0;
  private lagTotal = 0;
  private lagCount = 0;
  private currentLag = 0;
  private recentReceipts: number[] = [];

  /**
   * @param config - Id, objects, appliers and batching.
   * @param deps - Connection, resume points, sink and log.
   */
  constructor(
    private readonly config: RealtimeSessionConfig,
    private readonly deps: RealtimeSessionDeps,
  ) {
    this.say = deps.say ?? inEnglish;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The session's id. */
  get sessionId(): string {
    return this.config.sessionId;
  }

  /** Whether the session is receiving, or trying to. */
  get running(): boolean {
    return this.state === 'syncing' || this.state === 'connecting';
  }

  /**
   * Subscribe to every watched object.
   *
   * Stopped meanwhile, it answers at once, whatever the connection it waited
   * for comes to: the page reopened during a start can stop it, and an org
   * that never answers held the start, and the next one, for good.
   *
   * @returns What the org accepted and refused. With nothing accepted the
   *   session ends in `error`; stopped meanwhile, it stays stopped and
   *   neither subscribed nor was refused anything.
   */
  async start(): Promise<SubscribeOutcome> {
    this.state = 'connecting';
    this.startedAt = this.now();
    let outcome: SubscribeOutcome;
    try {
      outcome = await Promise.race([
        this.open(this.config.watchedObjects),
        this.halted.then(nothingSubscribed),
      ]);
    } catch (err: unknown) {
      if (this.stopped) return nothingSubscribed();
      this.state = 'error';
      this.error = extractErrorMessage(err);
      throw err;
    }
    if (this.stopped) return nothingSubscribed();
    this.watched = outcome.subscribed;
    this.refused = outcome.refused;
    this.notes = outcome.notes;
    if (outcome.subscribed.length === 0) {
      this.state = 'error';
      this.error = this.say(SESSION_TEXTS.allRefused);
      this.closeSubscription();
    } else {
      this.state = 'syncing';
    }
    return outcome;
  }

  /**
   * Close the subscription. A batch being written is finished and its resume
   * point stored, and so is a decision being written; what was received and
   * not yet processed is replayed by the next session.
   *
   * @returns How many held changes were dropped undecided, each shown so.
   */
  async stop(): Promise<number> {
    this.stopped = true;
    this.halt();
    this.state = 'disconnected';
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.closeSubscription();
    this.buffer = [];
    await this.flushing;
    // A decision being written is not one dropped, and what it writes is the
    // session's: its end waits for it.
    await this.turn;
    const dropped = this.held.size;
    // No decision can come any more: the page showed them waiting for one.
    for (const { change } of this.held.values()) {
      this.settleShown(change, { outcome: 'undecided' });
    }
    this.saySettled();
    this.held.clear();
    this.laterWrites.clear();
    return dropped;
  }

  /** Where the session is, for the page. */
  snapshot(): SessionSnapshot {
    return {
      status: this.state,
      sessionId: this.config.sessionId,
      watchedObjects: this.watched,
      refused: this.refused,
      notes: [...this.notes, ...this.limitNotes, ...this.priceNotes(), ...this.deletionNotes],
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /**
   * What kept its connection from being opened again, once it gave up: a
   * session that ended, a certificate refused. The reason it was closed for,
   * which its words give, says none of it, nor what to do.
   */
  lostTo(): unknown {
    return this.state === 'error' ? this.notReopenedFor : undefined;
  }

  /**
   * What the limits of the target's automation have cost the session's writes:
   * which trigger hit which limit, and the size its calls go at since. Among
   * the session's notes, in place of what was said before, and the page told
   * when it changed. The feed alone said the changes a limit refused.
   */
  sayLimits(notes: readonly string[]): void {
    if (notes.length === this.limitNotes.length && notes.every((n, i) => n === this.limitNotes[i]))
      return;
    this.limitNotes = [...notes];
    if (this.running) this.deps.sink.status(this.snapshot());
  }

  /**
   * `lines` more order products created without the list price the source holds
   * them at, which Salesforce wants equal to the amount of their price: counted
   * over the session, among its notes, and the page told.
   */
  noteListPrices(lines: number | undefined): void {
    if (!lines) return;
    this.listPricesLeftOut += lines;
    if (this.running) this.deps.sink.status(this.snapshot());
  }

  /**
   * `prices` more prices written that use the standard price and went at the
   * amount the target holds it at, the only one Salesforce takes: counted and
   * told as {@link noteListPrices}.
   */
  notePricesAtStandard(prices: number | undefined): void {
    if (!prices) return;
    this.pricesAtStandard += prices;
    if (this.running) this.deps.sink.status(this.snapshot());
  }

  private priceNotes(): string[] {
    const counted = (count: number, one: string, several: string): string[] =>
      count === 0 ? [] : [count === 1 ? this.say(one) : this.say(several, { count })];
    return [
      ...counted(
        this.pricesAtStandard,
        SESSION_TEXTS.priceAtStandardOne,
        SESSION_TEXTS.pricesAtStandard,
      ),
      ...counted(
        this.listPricesLeftOut,
        SESSION_TEXTS.listPriceLeftOutOne,
        SESSION_TEXTS.listPricesLeftOut,
      ),
    ];
  }

  /**
   * What the session's deletions leave its removal unable to undo: among its
   * notes, in place of what was said before.
   */
  sayDeletions(notes: readonly string[]): void {
    this.deletionNotes = [...notes];
    if (this.running) this.deps.sink.status(this.snapshot());
  }

  /**
   * The changes held for a decision, in the order they were held, without
   * those whose decision is on its way to the target: a page opened again
   * meanwhile was offered them once more. One its decision could not write is
   * held for a decision again.
   */
  heldChanges(): HeldChange[] {
    return [...this.held.values()]
      .map(({ change }) => change)
      .filter((change) => !this.deciding.has(change.conflictId));
  }

  /** The records a change is held for, one being decided included: its decision may fail. */
  private heldRecords(): Set<string> {
    return new Set([...this.held.values()].map(({ change }) => recordOf(change)));
  }

  /**
   * Run `work` once the batches and the decisions asked before it are done,
   * one at a time, each in its turn. Decided while a batch wrote a later
   * change of its record, a held change was not known to be older, and was
   * written over it.
   */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** Per object, what the session did in the target, and could not. */
  objectCounts(): ReturnType<SessionTally['objects']> {
    return this.tally.objects();
  }

  /** What the session has done so far. */
  metrics(): RealTimeSyncMetrics {
    const now = this.now();
    this.recentReceipts = this.recentReceipts.filter((at) => now - at < RATE_WINDOW_MS);
    const { applied, failed, kept, held } = this.tally;
    const settled = applied + failed;
    return {
      eventsReceived: this.received,
      eventsApplied: applied,
      eventsFailed: failed,
      recordsKept: kept,
      recordsHeld: held,
      eventsPerMinute: this.recentReceipts.length,
      averageLagMs: this.lagCount > 0 ? this.lagTotal / this.lagCount : 0,
      currentLagMs: this.currentLag,
      errorRate: settled > 0 ? (failed / settled) * 100 : 0,
      startedAt: new Date(this.startedAt).toISOString(),
      ...(this.lastEventAt !== undefined
        ? { lastEventAt: new Date(this.lastEventAt).toISOString() }
        : {}),
    };
  }

  /**
   * Decide a change held for a decision. The same decision asked again while
   * the first is on its way is answered as the first is, and writes nothing;
   * another one is taken after it, if the change is still held then.
   *
   * @param conflictId - The id the Conflicts tab knows it by.
   * @param resolution - The strategy picked, or `manual` with per-field picks.
   * @param fieldResolutions - The picks of a `manual` resolution.
   */
  async resolveConflict(
    conflictId: string,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ): Promise<Resolution> {
    const decision = JSON.stringify([resolution, fieldResolutions ?? null]);
    let first = this.deciding.get(conflictId);
    while (first) {
      const answered = await first.answer;
      if (first.decision === decision) return answered;
      first = this.deciding.get(conflictId);
    }
    const answer = this.inTurn(() => this.decide(conflictId, resolution, fieldResolutions))
      .catch((err: unknown): Resolution => ({
        success: false,
        resolvedValues: {},
        error: extractErrorMessage(err),
      }))
      .then((result) => {
        this.deciding.delete(conflictId);
        // Of many decided at once, the page is told every so often, and of the last.
        if (this.deciding.size === 0 || this.now() - this.saidAt >= this.config.flushIntervalMs) {
          this.saySettled();
        }
        // Not written, it is to be decided again: said to a page opened
        // since, whose status left it out.
        const still = this.held.get(conflictId);
        if (!result.success && still && !this.stopped) this.deps.sink.conflict(still.change);
        return result;
      });
    this.deciding.set(conflictId, { decision, answer });
    return answer;
  }

  /** Write a decision on a held change: see {@link resolveConflict}. */
  private async decide(
    conflictId: string,
    resolution: ConflictStrategy,
    fieldResolutions?: Record<string, FieldResolution>,
  ): Promise<Resolution> {
    const entry = this.stopped ? undefined : this.held.get(conflictId);
    if (!entry) {
      return {
        success: false,
        resolvedValues: {},
        error: this.say(SESSION_TEXTS.noLongerHeld),
      };
    }
    // A held change is written as it was held: over a field a later change of
    // its record wrote, it would put an older value.
    const { replayId, kind } = entry.change;
    const record = recordOf(entry.change);
    const writes = resolution !== 'target_wins' && resolution !== 'newest_wins';
    const still = writes
      ? this.laterWrites.stillToWrite(record, entry.change, resolution, fieldResolutions)
      : { refused: false as const, change: entry.change, overtaken: [] };
    if (still.refused) {
      return {
        success: false,
        resolvedValues: {},
        error: this.say(SESSION_TEXTS.laterWritten),
      };
    }
    const { left, ...result } = await entry.applier.resolve(
      still.change,
      resolution,
      fieldResolutions,
    );
    if (!result.success) {
      // Edited in the target since it was shown: held on, as it stands now.
      if (result.now) {
        const change = {
          ...entry.change,
          ...result.now,
          targetValues: { ...entry.change.targetValues, ...result.now.targetValues },
        };
        delete change.targetDeleted;
        this.held.set(conflictId, { ...entry, change });
      }
      return result;
    }
    this.held.delete(conflictId);
    if (left) {
      this.showAsLeft(record, left);
      this.tally.wrote(
        entry.change.objectApiName,
        left.deleted ? 'deleted' : left.created ? 'created' : 'updated',
      );
    }
    // Written by its decision, it is a later change for an older one of its
    // record still held, as a change written as it came is: with every field it
    // carried, those the decision left alone and those the target refused too,
    // as an older value of one is no better.
    const wrote = Object.keys(result.resolvedValues).length > 0;
    this.settleShown(
      entry.change,
      wrote
        ? { outcome: 'applied', ...(result.leftOut ? { leftOut: result.leftOut } : {}) }
        : { outcome: 'kept-target' },
    );
    if (wrote && this.heldRecords().has(record)) {
      this.laterWrites.note(record, {
        replayId,
        ...(kind === 'delete' ? {} : { fields: Object.keys(entry.change.targetValues) }),
      });
    }
    return still.overtaken.length > 0 ? { ...result, overtaken: still.overtaken } : result;
  }

  /**
   * Hold the other changes of a record as a decision left it, and show each
   * again: those decided with it are not, their decisions being on their way.
   */
  private showAsLeft(record: string, left: LeftByDecision): void {
    for (const [conflictId, entry] of this.held) {
      if (recordOf(entry.change) !== record) continue;
      const change = heldAfter(entry.change, left);
      if (change === entry.change) continue;
      this.held.set(conflictId, { ...entry, change });
      if (!this.deciding.has(conflictId)) this.deps.sink.conflict(change);
    }
  }

  /**
   * Give the record of a held change what became of it, on each change shown
   * that it stands for: the line of a change went on saying it waited for a
   * decision once every one was taken.
   */
  private settleShown({ conflictId, recordId }: HeldChange, result: RecordResult): void {
    const { outcome } = result;
    for (const event of this.shownHeld.get(conflictId) ?? []) {
      event.records.set(recordId, result);
      if (outcome === 'applied' || outcome === 'kept-target') this.tally.decided(outcome);
      this.unsaid.add(event);
    }
    this.shownHeld.delete(conflictId);
  }

  /** Tell the page what the changes settled since it was last told came to. */
  private saySettled(): void {
    if (this.unsaid.size === 0) return;
    this.saidAt = this.now();
    this.deps.sink.settled(
      [...this.unsaid].map(({ objectApiName, replayId, records }) => ({
        objectApiName,
        replayId,
        ...shownResult(eventResultOf([...records])),
      })),
    );
    this.unsaid.clear();
  }

  private closeSubscription(): void {
    this.subscription?.close();
    this.subscription = undefined;
  }

  private async open(objects: readonly string[]): Promise<SubscribeOutcome> {
    const transport = await this.deps.openTransport();
    if (this.stopped) {
      // Stopped while it opened: nothing holds this connection but here.
      transport.disconnect();
      return nothingSubscribed();
    }
    transport.onDown((reason) => {
      void this.reconnect(reason);
    });
    this.subscription = new CdcSubscription({
      transport,
      replayStore: this.deps.replayStore,
      onEvent: (event) => this.receive(event),
      onUnreadable: (channel, reason) => this.deps.log(`[WARN] realtime ${channel}: ${reason}`),
      now: () => this.now(),
      say: this.say,
    });
    return this.subscription.open(objects);
  }

  /** A connection the org closed for good is reopened, from the stored resume points. */
  private async reconnect(reason: string): Promise<void> {
    if (this.stopped || this.state !== 'syncing') return;
    this.state = 'connecting';
    this.notReopenedFor = undefined;
    this.error = this.say(SESSION_TEXTS.reconnecting, { reason });
    this.deps.sink.status(this.snapshot());
    this.closeSubscription();
    // What was received and not processed is replayed by the new subscription.
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    await this.flushing;
    this.buffer = [];

    for (const delay of RECONNECT_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (this.stopped) return;
      try {
        const outcome = await this.open(this.watched);
        // Stopped while it opened, what it opened is closed, and it says
        // nothing more. Its status, pushed once the next session ran, went
        // for that session's.
        if (this.stopped) return;
        if (outcome.subscribed.length > 0) {
          this.watched = outcome.subscribed;
          this.notes = [...this.notes, ...outcome.notes];
          this.state = 'syncing';
          this.error = undefined;
          this.deps.sink.status(this.snapshot());
          return;
        }
        this.closeSubscription();
      } catch (err: unknown) {
        this.notReopenedFor = err;
        this.deps.log(`[WARN] realtime reconnect failed: ${extractErrorMessage(err)}`);
      }
    }
    if (this.stopped) return;
    this.state = 'error';
    this.error = this.say(SESSION_TEXTS.notReopened, { reason });
    this.deps.sink.status(this.snapshot());
  }

  private receive(event: ChangeEvent): void {
    if (this.stopped) return;
    const now = this.now();
    this.received++;
    this.lastEventAt = now;
    this.recentReceipts.push(now);
    this.buffer.push(event);
    this.scheduleFlush(
      this.buffer.length >= this.config.maxBatchSize ? 0 : this.config.flushIntervalMs,
    );
  }

  private scheduleFlush(delayMs: number): void {
    if (this.flushTimer !== undefined) {
      if (delayMs > 0) return;
      clearTimeout(this.flushTimer);
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushing = this.flushing.then(() => this.flush());
    }, delayMs);
  }

  private async flush(): Promise<void> {
    while (this.buffer.length > 0 && !this.stopped) {
      const batch = this.buffer.splice(0, this.config.maxBatchSize);
      try {
        await this.inTurn(() => this.process(batch));
      } catch (err: unknown) {
        this.deps.log(`[ERR] realtime batch: ${extractErrorMessage(err)}`);
      }
    }
  }

  private async process(batch: ChangeEvent[]): Promise<void> {
    const results: EventResult[] = batch.map(() => ({ outcome: 'watched' }));
    const toWrite: number[] = [];
    const writes: Array<WrittenChange & { objectApiName: string }> = [];
    const newlyHeld: HeldChange[] = [];
    batch.forEach((event, index) => {
      if (isOwnWrite(event)) {
        results[index] = { outcome: 'own-write' };
      } else if (this.config.appliers.has(event.objectApiName)) {
        toWrite.push(index);
      }
    });

    /** Take in what became of the changes of one object, or why it could not be told. */
    const settle: SettlePart = async ({ objectApiName, indexes }, applier, applying) => {
      try {
        const { results: applied, held, written } = await applying();
        for (const write of written) writes.push({ ...write, objectApiName });
        applied.forEach((result, j) => {
          results[indexes[j]] = result;
        });
        for (const change of held) {
          this.held.set(change.conflictId, { change, applier });
          newlyHeld.push(change);
          this.deps.sink.conflict(change);
        }
      } catch (err: unknown) {
        const error = extractErrorMessage(err);
        for (const index of indexes) results[index] = { outcome: 'failed', error };
      }
    };
    for (const step of await batchOrder(batch, toWrite, (name) => this.takenAlong(name))) {
      const parts = step.parts.flatMap((part) => {
        const applier = this.config.appliers.get(part.objectApiName);
        return applier ? [{ part, applier, events: part.indexes.map((i) => batch[i]) }] : [];
      });
      if (step.deletes) await this.deleteTogether(parts, settle);
      else {
        for (const { part, applier, events } of parts) {
          await settle(part, applier, () => applier.apply(events));
        }
      }
    }

    const processedAt = this.now();
    const positions = new Map<string, number>();
    const heldRecords = this.heldRecords();
    for (const write of writes) {
      if (heldRecords.has(recordOf(write))) this.laterWrites.note(recordOf(write), write);
      this.tally.wrote(write.objectApiName, write.did);
    }
    batch.forEach((event, index) => {
      this.tally.event(event.objectApiName, partsOf(event.recordIds, results[index]));
      const lag = Math.max(0, processedAt - event.commitTimestamp);
      this.lagTotal += lag;
      this.lagCount++;
      this.currentLag = lag;
      positions.set(event.channel, Math.max(positions.get(event.channel) ?? 0, event.replayId));
    });

    this.noteShown(batch, results, newlyHeld);
    this.deps.sink.events(batch.map((event, index) => feedEvent(event, results[index])));
    this.deps.replayStore.save(positions);
  }

  /** Remember which changes of a batch each of those held stands for: see {@link settleShown}. */
  private noteShown(
    batch: readonly ChangeEvent[],
    results: readonly EventResult[],
    newlyHeld: readonly HeldChange[],
  ): void {
    if (newlyHeld.length === 0) return;
    const shown = new Map(
      batch.map(({ objectApiName, replayId, recordIds }, index) => [
        `${objectApiName}:${replayId}`,
        { objectApiName, replayId, records: recordResultsOf(recordIds, results[index]) },
      ]),
    );
    for (const { conflictId, objectApiName, replayId, earlierReplayIds = [] } of newlyHeld) {
      const events = [...new Set([...earlierReplayIds, replayId])].flatMap(
        (id) => shown.get(`${objectApiName}:${id}`) ?? [],
      );
      this.shownHeld.set(conflictId, [...(this.shownHeld.get(conflictId) ?? []), ...events]);
    }
  }

  /**
   * Delete the records of several objects at once: each found first, then all
   * sent, so that one goes with the other it hangs from (`SessionDeletions`).
   */
  private async deleteTogether(parts: readonly PartToWrite[], settle: SettlePart): Promise<void> {
    const found: Array<PartToWrite & { deletions: FoundDeletions }> = [];
    for (const each of parts) {
      const { part, applier, events } = each;
      const find = applier.deletions?.bind(applier);
      if (!find) {
        await settle(part, applier, () => applier.apply(events));
        continue;
      }
      try {
        found.push({ ...each, deletions: await find(events) });
      } catch (err: unknown) {
        await settle(part, applier, () => Promise.reject(err));
      }
    }
    const carrier = found.find(({ applier }) => applier.carrier)?.applier.carrier;
    if (!carrier) return;
    const sent = await carrier.send(
      new Map(found.map(({ part, deletions }) => [part.objectApiName, deletions.ids])),
      new Map(found.flatMap(({ deletions }) => [...deletions.readAt])),
    );
    for (const { part, applier, deletions } of found) {
      await settle(part, applier, () => deletions.settle(sent));
    }
  }

  /**
   * The objects whose records the target deletes with one of `objectApiName`:
   * none when it does not say, the batch then written as its changes came.
   */
  private async takenAlong(objectApiName: string): Promise<ReadonlySet<string>> {
    try {
      return (await this.config.appliers.get(objectApiName)?.takenAlong?.()) ?? new Set();
    } catch (err: unknown) {
      this.deps.log(`[WARN] realtime batch: ${objectApiName}: ${extractErrorMessage(err)}`);
      return new Set();
    }
  }
}

/** The source record a change is about, as the session tells records apart. */
function recordOf(change: { objectApiName: string; recordId: string }): string {
  return `${change.objectApiName}:${change.recordId}`;
}

/** A change as the feed shows it. */
function feedEvent(event: ChangeEvent, result: EventResult): FeedEvent {
  const changedFields: Record<string, unknown> = {};
  for (const name of event.changedFieldNames) {
    if (name in event.values) changedFields[name] = event.values[name];
  }
  return {
    replayId: event.replayId,
    objectApiName: event.objectApiName,
    changeType: event.changeType,
    recordIds: event.recordIds,
    commitTimestamp: new Date(event.commitTimestamp).toISOString(),
    // A creation lists no changed field: everything it carries is new.
    changedFields: event.changedFieldNames.length > 0 ? changedFields : { ...event.values },
    commitUser: event.commitUser,
    transactionKey: event.transactionKey,
    ...shownResult(result),
  };
}

/** What a change came to, as the page is told it. */
function shownResult({ outcome, error, leftOut, parts }: EventResult): RealTimeEventResult {
  return {
    applied: outcome === 'applied',
    outcome,
    ...(error ? { error } : {}),
    ...(leftOut?.length ? { leftOut } : {}),
    ...(parts ? { parts } : {}),
  };
}
