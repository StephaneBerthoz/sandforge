/**
 * What one piece of work sends an org — a command of the command line, a
 * masking of the page —, over every connection it reads and writes through,
 * and the most it may send.
 *
 * A masking in slices held to a number of requests counted its own calls
 * alone: the org loaded and checked, its describes, what it runs, each read
 * over a connection of its own, left before the count began. Asked for 40
 * requests at most, it sent 79 and said 35. A tally in force counts each
 * connection as it is handed over (`getJsforceConnection`), whoever asks for
 * it, and the checks of one before it is (`connectionChecks.ts`).
 *
 * Held to a bound, a call that would go past it is not sent, and fails
 * ({@link RequestBoundError}): the last guard of a work that looks for room
 * before each step it begins. What the work owes the org once it wrote, such
 * as a mute to give back, goes whatever is left ({@link RequestTally.owed}).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Connection } from 'jsforce';
import { countRequests, requestCost, transportCost } from '../precheck/orgKindLive.js';

/** A call not sent: the work had sent the requests it was given. */
export class RequestBoundError extends Error {
  constructor(most: number) {
    super(`not sent: it would go past the ${most} requests the run was given`);
    this.name = 'RequestBoundError';
  }
}

/** See the module's comment. */
export class RequestTally {
  private readonly counts: Array<() => number> = [];
  private readonly counted = new WeakSet<object>();
  /** What was sent beside the connections counted: by `sf`, or to check one. */
  private beside = 0;
  private most: number | undefined;
  /** The requests of the bound kept for what the work owes. */
  private kept: () => number = () => 0;
  /** How many works owed are under way: no call of theirs is held. */
  private owing = 0;
  private refused = false;

  /** Count what `conn` sends from now on: once, however often it is handed over. */
  count(conn: Connection): void {
    if (this.counted.has(conn)) return;
    if (typeof (conn as Partial<Connection>).request !== 'function') return;
    this.counted.add(conn);
    this.counts.push(countRequests(conn));
    const send = conn.request.bind(conn) as Connection['request'];
    conn.request = <R>(...args: Parameters<Connection['request']>) => {
      const past = this.pastWith(requestCost(conn, args[0]));
      if (past === undefined) return send<R>(...args);
      const unsent = Promise.reject(past);
      // Read as a stream alone, the promise is awaited by nobody.
      unsent.catch(() => undefined);
      const stream = (): never => {
        throw past;
      };
      return Object.assign(unsent, { stream }) as unknown as ReturnType<typeof send<R>>;
    };
    const transport: Connection['_transport'] | undefined = conn._transport;
    if (transport === undefined) return;
    const carry = transport.httpRequest.bind(transport);
    transport.httpRequest = (...args: Parameters<Connection['_transport']['httpRequest']>) => {
      const past = this.pastWith(transportCost(args[0].url));
      if (past !== undefined) throw past;
      return carry(...args);
    };
  }

  /** Count `requests` sent the org beside the connections counted. */
  add(requests: number): void {
    this.beside += Math.max(0, requests);
  }

  /** Whether what `conn` sends is counted here. */
  counting(conn: object): boolean {
    return this.counted.has(conn);
  }

  /** The requests sent so far, as the org counts them. */
  sent(): number {
    return this.counts.reduce((sum, count) => sum + count(), this.beside);
  }

  /**
   * Hold what is sent to `most` requests in all; to none when undefined.
   *
   * @param kept - The requests of them kept for what the work owes: no other call takes them.
   */
  holdTo(most: number | undefined, kept: () => number = () => 0): void {
    this.refused = false;
    this.most = most;
    this.kept = kept;
  }

  /** Run what the org is owed once it was written to, whatever is left of the bound. */
  async owed<T>(work: () => Promise<T>): Promise<T> {
    this.owing++;
    try {
      return await work();
    } finally {
      this.owing--;
    }
  }

  /** What it may still send, but for what it keeps for the work owed; undefined when held to none. */
  left(): number | undefined {
    return this.most === undefined ? undefined : this.most - this.sent() - this.kept();
  }

  /** Whether a call was not sent for the bound it is held to: what the work read is not whole. */
  get cut(): boolean {
    return this.refused;
  }

  /** Why a call of `cost` is not sent, or undefined. */
  private pastWith(cost: number): RequestBoundError | undefined {
    if (this.most === undefined || this.owing > 0 || cost === 0) return undefined;
    if (this.sent() + cost + this.kept() <= this.most) return undefined;
    this.refused = true;
    return new RequestBoundError(this.most);
  }
}

const inForce = new AsyncLocalStorage<RequestTally>();

/** Run `work`, what it sends counted in `tally`: over the connections it is handed, and to check them. */
export function tallied<T>(tally: RequestTally, work: () => T): T {
  return inForce.run(tally, work);
}

/** The tally of the work under way, if it is counted. */
export function tallyInForce(): RequestTally | undefined {
  return inForce.getStore();
}

/** What one piece of work sends its org. */
export interface RequestsSent {
  /** The requests sent so far. */
  sent(): number;
  /** Whether what `conn` sends is among them. */
  counting(conn: object): boolean;
}

/**
 * Run `work` counted from here on — in the tally of the command it is part
 * of, or in one of its own — and held to a bound of its own.
 *
 * @param bound.most - The most requests it sends.
 * @param bound.already - Those sent for it before it began, among them.
 * @param work - Given what is sent, those before it among it.
 */
export async function countingFor<T>(
  bound: { most: number; already?: number },
  work: (requests: RequestsSent) => Promise<T>,
): Promise<T> {
  const tally = tallyInForce() ?? new RequestTally();
  const from = tally.sent() - (bound.already ?? 0);
  tally.holdTo(from + bound.most);
  try {
    return await tallied(tally, () =>
      work({ sent: () => tally.sent() - from, counting: (conn) => tally.counting(conn) }),
    );
  } finally {
    tally.holdTo(undefined);
  }
}
