/**
 * The calls a run sends its target again, and why.
 *
 * A gate prices a run before its first write, each row in one call. What the
 * target refuses then goes again — a row without the field a validation rule
 * refused, one it could not lock, one a duplicate rule refused, a call its
 * automation had too much of —, and no price made before tells of it. The end
 * of the run says how much more it sent, and for what: a clone priced at 131
 * requests sent 134, and nothing said why.
 */

/** Why a call went again. */
export type SentAgainFor =
  /** The target refused some of its rows on fields: they go without them. */
  | 'fields'
  /** A duplicate rule refused a row: it goes on its own, to learn what it matched. */
  | 'duplicateRule'
  /** The target could not lock a record of it. */
  | 'lock'
  /** A limit of the target's automation refused it: its rows go in smaller calls. */
  | 'limit'
  /** It refused a call whole for one row of it, a relation of an address its email does not hold: they go in two calls. */
  | 'address'
  /** It never reached the target. */
  | 'unreached'
  /** Its answer was lost, and it comes to the same sent twice: an update. */
  | 'answerLost';

/** The calls sent again for one reason. */
export interface CallsSentAgainFor {
  readonly why: SentAgainFor;
  readonly calls: number;
}

/** The calls a run sends again, counted as they go. */
export class CallsSentAgain {
  private readonly calls = new Map<SentAgainFor, number>();
  /** Why the calls that go now go again; undefined for those that go for the first time. */
  private why: SentAgainFor | undefined;

  /**
   * Whatever `send` sends goes again for `why`. Of one inside another, the
   * inner reason counts: a row sent without its field that meets a lock goes
   * again for the lock.
   */
  async during<T>(why: SentAgainFor, send: () => Promise<T>): Promise<T> {
    const outer = this.why;
    this.why = why;
    try {
      return await send();
    } finally {
      this.why = outer;
    }
  }

  /** `calls` go: counted when they go again. */
  went(calls = 1): void {
    if (this.why !== undefined) this.count(this.why, calls);
  }

  /** Counts `calls` sent again for `why`. */
  count(why: SentAgainFor, calls = 1): void {
    if (calls > 0) this.calls.set(why, (this.calls.get(why) ?? 0) + calls);
  }

  /** What was counted, the most first, and `more` calls a limit made smaller, which their sizes count. */
  list(more = 0): CallsSentAgainFor[] {
    const calls = new Map(this.calls);
    if (more > 0) calls.set('limit', (calls.get('limit') ?? 0) + more);
    return [...calls]
      .map(([why, sent]) => ({ why, calls: sent }))
      .sort((a, b) => b.calls - a.calls || a.why.localeCompare(b.why));
  }
}
