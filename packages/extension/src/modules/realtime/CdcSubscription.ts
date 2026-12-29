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
  /** Where each channel was last read to, and when a quiet one was first listened to. */
  replayStore: Pick<ReplayStore, 'get'> &
    Partial<Pick<ReplayStore, 'since' | 'markSince' | 'save'>>;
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
  private closed = false;

  /** @param deps - Transport, resume points and event sinks. */
  constructor(private readonly deps: CdcSubscriptionDeps) {}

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
    const now = (this.deps.now ?? Date.now)();
    const say = this.deps.say ?? inEnglish;
    for (const objectApiName of objects) {
      const channel = changeEventChannel(objectApiName);
      const stored = this.deps.replayStore.get(channel);
      // A channel listened to before with no change since stored no position:
      // what the org holds from then is replayed, what came before left out.
      // Started at new events again, what changed while nothing listened was
      // never received.
      const since = stored === undefined ? this.deps.replayStore.since?.(channel) : undefined;
      let handedOn = false;
      const onMessage = (message: unknown): void => {
        let event: ChangeEvent;
        try {
          event = parseChangeEvent(channel, message);
        } catch (err: unknown) {
          this.deps.onUnreadable(channel, extractErrorMessage(err));
          return;
        }
        if (since !== undefined && event.commitTimestamp < since - CLOCK_MARGIN_MS) {
          if (!handedOn) {
            this.passed.set(channel, Math.max(this.passed.get(channel) ?? 0, event.replayId));
          }
          return;
        }
        // Stored before the change is handed on, below its replay id: the
        // session stores the change's own once it is done with it.
        if (!handedOn) this.storePassed(channel);
        handedOn = true;
        this.deps.onEvent(event);
      };

      const from = stored ?? (since !== undefined ? REPLAY_ALL_RETAINED : REPLAY_NEW_EVENTS);
      try {
        await this.deps.transport.subscribe(channel, from, onMessage);
        if (this.closed) break;
        outcome.subscribed.push(objectApiName);
        if (from === REPLAY_NEW_EVENTS) this.deps.replayStore.markSince?.(channel, now);
        if (since !== undefined && now - since > RETENTION_MS) {
          outcome.notes.push(say(SESSION_TEXTS.replayedSinceListened, { object: objectApiName }));
        }
      } catch (err: unknown) {
        if (this.closed) break;
        if (stored !== undefined && err instanceof SubscriptionRefused && err.replayIdRefused) {
          // The org no longer holds the point to resume from: it keeps three
          // days of events, and a sandbox refresh starts the count again.
          // Replaying what it still holds loses the least.
          try {
            await this.deps.transport.subscribe(channel, REPLAY_ALL_RETAINED, onMessage);
            if (this.closed) break;
            outcome.subscribed.push(objectApiName);
            outcome.notes.push(
              say(SESSION_TEXTS.replayedAllHeld, { object: objectApiName, replayId: stored }),
            );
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

  /** Close every subscription and the connection under them. */
  close(): void {
    this.closed = true;
    for (const channel of [...this.passed.keys()]) this.storePassed(channel);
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
