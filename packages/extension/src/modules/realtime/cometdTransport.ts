/**
 * The CometD connection change events arrive on.
 *
 * jsforce ships a Streaming API client (Faye, already inside the bundled
 * jsforce), so this needs no dependency of its own. Its replay extension
 * handles one channel; a session watches several, so the replay ids travel
 * through the small extension below instead, one per channel.
 */

/** A Bayeux message as the Faye extension hooks see it. */
export interface BayeuxMessage {
  channel: string;
  subscription?: string;
  successful?: boolean;
  error?: string;
  advice?: { reconnect?: string };
  ext?: Record<string, unknown>;
  data?: { event?: { replayId?: unknown } };
  [key: string]: unknown;
}

/** What Faye hands an extension as it is added: the client, which it can set. */
export interface FayeClientSettings {
  /** Faye's `Client#disable`: a transport, by its connection type, never tried. */
  disable(feature: string): void;
}

/** A Faye client extension: sees every message in and out, and drops one it hands on as `null`. */
export interface BayeuxExtension {
  incoming(message: BayeuxMessage, callback: (message: BayeuxMessage | null) => void): void;
  outgoing(message: BayeuxMessage, callback: (message: BayeuxMessage | null) => void): void;
  /**
   * Called by Faye with the client as the extension is added to it — by
   * jsforce, before it chooses the client's transport.
   */
  added?(client: FayeClientSettings): void;
}

/** What a Faye subscription exposes: settles once the server answers the subscribe. */
interface FayeSubscriptionLike {
  then(onAccepted: () => void, onRefused: (error: unknown) => void): unknown;
}

/** The part of a Faye client a session uses. */
export interface FayeClientLike {
  subscribe(channel: string, onMessage: (message: unknown) => void): FayeSubscriptionLike;
  /**
   * Faye's own word on the network: `transport:down` as a message meets no
   * answer, `transport:up` as one is answered again, or for the first time.
   */
  on(event: 'transport:down' | 'transport:up', listener: () => void): unknown;
  removeListener(event: 'transport:down' | 'transport:up', listener: () => void): unknown;
  disconnect(): void;
}

/** What `conn.streaming` offers: a Faye client, authenticated, with extensions. */
export interface StreamingClientFactory {
  createClient(extensions: BayeuxExtension[]): FayeClientLike;
}

/**
 * Where a subscription starts: `-1` from the next event, `-2` from the oldest
 * event the org still holds (three days), or a replay id to resume after.
 */
export const REPLAY_NEW_EVENTS = -1;
export const REPLAY_ALL_RETAINED = -2;

/** A subscription the org refused, with its answer as it gave it. */
export class SubscriptionRefused extends Error {
  /**
   * @param channel - The channel refused.
   * @param answer - The org's answer, e.g. `403::User not allowed to subscribe CDC without required permissions`.
   */
  constructor(
    readonly channel: string,
    readonly answer: string,
  ) {
    super(`${channel}: ${answer}`);
    this.name = 'SubscriptionRefused';
  }

  /** Whether the org refused the replay id rather than the channel. */
  get replayIdRefused(): boolean {
    return /replay ?id/i.test(this.answer);
  }
}

/** The CometD connection of a session, as the subscription uses it. */
export interface CometdTransport {
  /**
   * Subscribe to `channel` from `replayFrom`. Resolves once the org accepts;
   * rejects with a {@link SubscriptionRefused} carrying its answer.
   */
  subscribe(
    channel: string,
    replayFrom: number,
    onMessage: (message: unknown) => void,
  ): Promise<void>;
  /**
   * Be told when the connection is lost for good: the org refused the
   * credentials, or said not to reconnect.
   */
  onDown(listener: (reason: string) => void): void;
  /**
   * Be told when the org no longer answers (`false`), which the client goes on
   * asking, and when it answers again (`true`): what it sent in between went to
   * a connection nobody read. An org that forgot the connection meanwhile is
   * told as answering again, though it had never been silent.
   *
   * A connection the network closes is told at once. One that only falls silent
   * is told once an answer is late: the org leaves a request open for close to
   * two minutes when nothing changes.
   */
  onNetwork(listener: (answers: boolean) => void): void;
  /** When the org last answered anything, epoch milliseconds; `undefined` when it never did. */
  heardAt(): number | undefined;
  /** Close the connection and every subscription on it. */
  disconnect(): void;
}

/** The text of whatever a Faye errback hands over. */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/**
 * A {@link CometdTransport} over jsforce's Streaming API client.
 *
 * @param streaming - `conn.streaming` of a connection to the source org.
 * @param now - The clock its answers are dated by.
 */
export function fayeTransport(
  streaming: StreamingClientFactory,
  now: () => number = Date.now,
): CometdTransport {
  const replayFrom = new Map<string, number>();
  const refusals = new Map<string, string>();
  const downListeners: Array<(reason: string) => void> = [];
  const networkListeners: Array<(answers: boolean) => void> = [];
  let down = false;
  let closed = false;
  let silent = false;
  let heard: number | undefined;
  const tellNetwork = (answers: boolean): void => {
    silent = !answers;
    if (closed) return;
    for (const listener of networkListeners) listener(answers);
  };

  const extension: BayeuxExtension = {
    /*
     * The Streaming API answers over long-polling, which jsforce chooses for
     * the client. Faye tries a WebSocket all the same each time it chooses a
     * transport, and the org refuses it: each try left a promise rejected
     * with nobody to handle it, three at every start of a session on a real
     * org, which a process that stops on an unhandled rejection does. Faye
     * never tries a transport disabled before its first choice: jsforce adds
     * the extensions to the client just before it, which Faye tells the
     * extension of.
     */
    added(client) {
      client.disable('websocket');
    },
    outgoing(message, callback) {
      // Faye ignores a disconnect while it shakes hands: closed then, it went
      // on to connect and subscribe again, a stream nobody had asked for.
      if (closed && message.channel !== '/meta/disconnect') {
        callback(null);
        return;
      }
      if (message.channel === '/meta/subscribe' && message.subscription) {
        const from = replayFrom.get(message.subscription);
        if (from !== undefined) {
          message.ext = { ...(message.ext ?? {}), replay: { [message.subscription]: from } };
        }
      }
      callback(message);
    },
    incoming(message, callback) {
      heard = now();
      if (closed && !message.channel.startsWith('/meta/')) {
        // Read by the connection opened since, which asks for it again.
        callback(null);
        return;
      }
      if (message.channel === '/meta/subscribe' && message.successful === false) {
        // Faye trims the answer to its last part; the org's own words, code
        // included, are what the page shows.
        refusals.set(message.subscription ?? '', message.error ?? 'refused without a reason');
      } else if (
        (message.channel === '/meta/handshake' || message.channel === '/meta/connect') &&
        message.successful === false &&
        message.advice?.reconnect === 'none'
      ) {
        if (!down) {
          down = true;
          const reason = message.error ?? `${message.channel} refused`;
          for (const listener of downListeners) listener(reason);
        }
      } else if (
        message.channel === '/meta/connect' &&
        message.successful === false &&
        message.advice?.reconnect === 'handshake'
      ) {
        // The org forgot the connection. Left to it, Faye shakes hands and
        // subscribes again by itself, a channel with no change yet from the
        // next one: what was made since was lost, and a refusal said nowhere.
        tellNetwork(true);
      } else if (!message.channel.startsWith('/meta/')) {
        // A re-handshake re-subscribes on its own: it must resume after the
        // last event received, not from where the session started.
        const replayId = message.data?.event?.replayId;
        if (typeof replayId === 'number' && replayFrom.has(message.channel)) {
          replayFrom.set(message.channel, replayId);
        }
      }
      callback(message);
    },
  };

  const client = streaming.createClient([extension]);
  const unanswered = (): void => tellNetwork(false);
  client.on('transport:down', unanswered);
  client.on('transport:up', () => {
    // Told of the first answer too, which nothing went before.
    if (silent) tellNetwork(true);
    // Closed while it shook hands, the disconnect was ignored: said now.
    if (closed) client.disconnect();
  });

  return {
    subscribe(channel, from, onMessage) {
      replayFrom.set(channel, from);
      refusals.delete(channel);
      return new Promise<void>((resolve, reject) => {
        client.subscribe(channel, onMessage).then(
          () => resolve(),
          (error: unknown) => {
            replayFrom.delete(channel);
            reject(new SubscriptionRefused(channel, refusals.get(channel) ?? errorText(error)));
          },
        );
      });
    },
    onDown(listener) {
      downListeners.push(listener);
    },
    onNetwork(listener) {
      networkListeners.push(listener);
    },
    heardAt: () => heard,
    disconnect() {
      down = true;
      closed = true;
      client.removeListener('transport:down', unanswered);
      client.disconnect();
    },
  };
}
