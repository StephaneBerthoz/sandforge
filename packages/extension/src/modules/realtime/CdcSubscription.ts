import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import { changeEventChannel, parseChangeEvent, type ChangeEvent } from './changeEvent.js';
import {
  REPLAY_ALL_RETAINED,
  REPLAY_NEW_EVENTS,
  SubscriptionRefused,
  type CometdTransport,
} from './cometdTransport.js';
import type { ReplayStore } from './ReplayStore.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** What opening the subscriptions of a session came to. */
export interface SubscribeOutcome {
  /** Objects whose change events now arrive. */
  subscribed: string[];
  /** Objects the org refused, with its answer. */
  refused: Array<{ objectApiName: string; reason: string }>;
  /** What the subscription had to settle for. */
  notes: string[];
}

/** What a subscription closed before it opened came to. */
export function nothingSubscribed(): SubscribeOutcome {
  return { subscribed: [], refused: [], notes: [] };
}

/** Dependencies of a {@link CdcSubscription}. */
export interface CdcSubscriptionDeps {
  /** The CometD connection to the source org. */
  transport: CometdTransport;
  /** Where each channel was last read to, and until when a quiet one was listened to. */
  replayStore: Pick<ReplayStore, 'get'> &
    Partial<Pick<ReplayStore, 'since' | 'markSince' | 'quietUntil' | 'save'>>;
  /** Receives every change event, in the order the org sends them. */
  onEvent: (event: ChangeEvent) => void;
  /** Receives a message on a watched channel that is not a change event. */
  onUnreadable: (channel: string, reason: string) => void;
  /** The clock a quiet channel's first listening is noted by. */
  now?: () => number;
  /** The language its notes are said in; English when absent. */
  say?: Say;
}

/** How long the org keeps change events. */
const RETENTION_MS = 3 * 24 * 60 * 60_000;

/**
 * How much earlier than a quiet channel was first listened to a change it
 * replays may be committed and still be kept: the org dates its changes by
 * its own clock, which may run behind this machine's.
 */
const CLOCK_MARGIN_MS = 10 * 60_000;

/** How long the org takes at most to send what it holds of a channel replayed from it. */
const REPLAYED_WITHIN_MS = 10 * 60_000;

/**
 * The change event channels of one session, one per watched object.
 *
 * Each channel starts where the last session on the same org stopped reading
 * it, or from the next event the first time. An object the org does not
 * publish is refused by the org itself — on a sandbox with Account unselected,
 * `403::User not allowed to subscribe CDC without required permissions` — and
 * that answer is kept, word for word, for the page to show.
 */
export class CdcSubscription {
  /**
   * Per quiet channel replayed from what the org holds, the latest change
   * left out for being older than its first listening, while none was handed
   * on: stored as its point, so the next start does not ask the org for all
   * of them again.
   */
  private readonly passed = new Map<string, number>();
  /**
   * Per channel listened to, from when on its silence says it had no change
   * more, one replayed being sent what the org holds a moment after it is
   * accepted; and the last change of it handed on.
   */
  private readonly listened = new Map<string, { from: number; last?: number }>();
  private closed = false;

  /** @param deps - Transport, resume points and event sinks. */
  constructor(private readonly deps: CdcSubscriptionDeps) {}

  /** Whether the org accepted a channel yet: what it sends may then be missed. */
  get listening(): boolean {
    return this.listened.size > 0;
  }

  /**
   * Subscribe to the change events of every object in `objects`.
   *
   * Closed meanwhile, it asks for nothing more and closes the connection
   * again once what it had asked is answered: the CometD client ignores a
   * disconnect while it connects, and the stream it then opened was read by
   * nobody.
   *
   * @param objects - API names of the watched objects.
   * @returns Which objects were subscribed, which were refused and why;
   *   nothing of either when it was closed meanwhile.
   */
  async open(objects: readonly string[]): Promise<SubscribeOutcome> {
    const outcome = nothingSubscribed();
    const clock = this.deps.now ?? Date.now;
    const now = clock();
    const say = this.deps.say ?? inEnglish;
    for (const objectApiName of objects) {
      const channel = changeEventChannel(objectApiName);
      const stored = this.deps.replayStore.get(channel);
      // A channel listened to before with no change since stored no position:
      // what the org holds from then is replayed, what came before left out.
      // Started at new events again, what changed while nothing listened was
      // never received.
      const since = this.deps.replayStore.since?.(channel);
      /** Before when a change replayed was received already, or came before all listening. */
      let known = stored === undefined ? since : undefined;
      let last: number | undefined;
      const onMessage = (message: unknown): void => {
        let event: ChangeEvent;
        try {
          event = parseChangeEvent(channel, message);
        } catch (err: unknown) {
          this.deps.onUnreadable(channel, extractErrorMessage(err));
          return;
        }
        if (known !== undefined && event.commitTimestamp < known - CLOCK_MARGIN_MS) {
          if (last === undefined) {
            this.passed.set(channel, Math.max(this.passed.get(channel) ?? 0, event.replayId));
          }
          return;
        }
        // Stored before the change is handed on, below its replay id: the
        // session stores the change's own once it is done with it.
        if (last === undefined) this.storePassed(channel);
        last = event.replayId;
        const listened = this.listened.get(channel);
        if (listened) listened.last = last;
        this.deps.onEvent(event);
      };

      const from = stored ?? (since !== undefined ? REPLAY_ALL_RETAINED : REPLAY_NEW_EVENTS);
      const accepted = (): void => {
        const replayed = from === REPLAY_NEW_EVENTS ? 0 : REPLAYED_WITHIN_MS;
        this.listened.set(channel, { from: clock() + replayed, last });
        outcome.subscribed.push(objectApiName);
      };
      try {
        await this.deps.transport.subscribe(channel, from, onMessage);
        if (this.closed) break;
        accepted();
        if (from === REPLAY_NEW_EVENTS) this.deps.replayStore.markSince?.(channel, now);
        if (known !== undefined && now - known > RETENTION_MS) {
          outcome.notes.push(say(SESSION_TEXTS.replayedSinceListened, { object: objectApiName }));
        }
      } catch (err: unknown) {
        if (this.closed) break;
        if (stored !== undefined && err instanceof SubscriptionRefused && err.replayIdRefused) {
          // The org no longer holds the point to resume from: it keeps three
          // days of events, and a sandbox refresh starts the count again.
          // Replaying what it still holds loses the least, and nothing of a
          // channel listened to since: its last change is only that old.
          known = since;
          try {
            await this.deps.transport.subscribe(channel, REPLAY_ALL_RETAINED, onMessage);
            if (this.closed) break;
            accepted();
            if (since === undefined || now - since > RETENTION_MS) {
              outcome.notes.push(
                say(SESSION_TEXTS.replayedAllHeld, {
                  object: objectApiName,
                  // A position, not a count: written as the org gives it.
                  replayId: String(stored),
                }),
              );
            }
          } catch (retryErr: unknown) {
            if (this.closed) break;
            outcome.refused.push({ objectApiName, reason: refusalText(retryErr) });
          }
        } else {
          outcome.refused.push({ objectApiName, reason: refusalText(err) });
        }
      }
    }
    if (!this.closed) return outcome;
    this.deps.transport.disconnect();
    return nothingSubscribed();
  }

  /**
   * Close every subscription and the connection under them. A channel whose
   * last change was stored as done with, or that had none, is known to have
   * had no other up to the org's last answer, no later.
   */
  close(): void {
    this.closed = true;
    for (const channel of [...this.passed.keys()]) this.storePassed(channel);
    const heardAt = this.deps.transport.heardAt() ?? 0;
    for (const [channel, { from, last }] of this.listened) {
      const done = last === undefined || (this.deps.replayStore.get(channel) ?? 0) >= last;
      if (done && heardAt >= from) this.deps.replayStore.quietUntil?.(channel, heardAt);
    }
    this.listened.clear();
    this.deps.transport.disconnect();
  }

  /** Store as `channel`'s point the latest change left out on it, once. */
  private storePassed(channel: string): void {
    const replayId = this.passed.get(channel);
    if (replayId === undefined) return;
    this.passed.delete(channel);
    this.deps.replayStore.save?.(new Map([[channel, replayId]]));
  }
}

/** The org's own answer when it refused, the error text otherwise. */
function refusalText(err: unknown): string {
  return err instanceof SubscriptionRefused ? err.answer : extractErrorMessage(err);
}
