/**
 * When a run was writing to its target, and the pauses between, read from the
 * lines of its file.
 *
 * A Real-Time session lasts for hours and writes for a few seconds of them.
 * What the target dates within one of its calls is its doing: a record it
 * wrote, or one a roll-up or a flow dated anew for it. What the user it
 * writes as changed between two of its calls, a person signed in as that user
 * changed by hand. Read against its first write and its last alone, either
 * the records it wrote again were kept as changed since, or the change made
 * by hand went with them.
 */

/** A stretch of time, in milliseconds since the epoch. */
export interface Stretch {
  from: number;
  to: number;
}

/** A stretch of time a run wrote nothing in, on this machine's clock. */
export interface WritingPause {
  from: string;
  to: string;
}

/**
 * The shortest pause told, in milliseconds: a removal reads the dates of the
 * target with a leeway of ten seconds (`CLOCK_LEEWAY_MS`) at each end, which
 * leaves nothing of a shorter one.
 */
export const SHORTEST_PAUSE_MS = 20_000;

/**
 * How long, in milliseconds, a call may go unanswered in the file before the
 * next line of its kind is taken for another call: longer than a call and the
 * waits between its tries take. A call that broke once out leaves none.
 */
export const UNANSWERED_CALL_MS = 10 * 60_000;

/** The calls of one run, as its file's lines date them. */
export class WritingTimes {
  private readonly written: Stretch[] = [];
  /** Per call, when it went and was last tried, until its answer. */
  private readonly open = new Map<string, { went: number; tried: number }>();

  /** The call `call` went at `at`, or was tried again. */
  went(call: string, at: string): void {
    const time = Date.parse(at);
    if (!Number.isFinite(time)) return;
    this.written.push({ from: time, to: time });
    const open = this.open.get(call);
    if (open && time - open.tried <= UNANSWERED_CALL_MS) open.tried = time;
    else this.open.set(call, { went: time, tried: time });
  }

  /** The call `call` answered at `at`: the run was writing since it went. */
  answered(call: string, at: string | undefined): void {
    const time = Date.parse(at ?? '');
    if (!Number.isFinite(time)) return;
    this.written.push({ from: Math.min(this.open.get(call)?.went ?? time, time), to: time });
    this.open.delete(call);
  }

  /** The run wrote at `at`, or from `since` to `at`. */
  wrote(at: string | undefined, since = at): void {
    const to = Date.parse(at ?? '');
    const from = Date.parse(since ?? '');
    if (Number.isFinite(to)) this.written.push({ from: from <= to ? from : to, to });
  }

  /**
   * The pauses between its first write and its last, in order, but for those
   * shorter than {@link SHORTEST_PAUSE_MS}: from `after` on, when given.
   */
  pauses(after?: string): WritingPause[] {
    const since = Date.parse(after ?? '');
    const pauses: WritingPause[] = [];
    let until: number | undefined;
    for (const { from, to } of [...this.written].sort((a, b) => a.from - b.from)) {
      if (until !== undefined && from - until > SHORTEST_PAUSE_MS && !(until < since)) {
        pauses.push({ from: new Date(until).toISOString(), to: new Date(from).toISOString() });
      }
      until = Math.max(until ?? to, to);
    }
    return pauses;
  }
}

/**
 * `pauses` on the target's clock, each cut by `leeway` at both ends: the two
 * clocks agree no better than that.
 *
 * @param aheadAt - How far the target's clock stood ahead of this machine's
 *   at a date of this machine's, in milliseconds.
 */
export function pausesOnOrgClock(
  pauses: readonly WritingPause[],
  aheadAt: (at: number) => number,
  leeway: number,
): Stretch[] {
  return pauses.flatMap((pause) => {
    const [from, to] = [Date.parse(pause.from), Date.parse(pause.to)];
    const cut = { from: from + aheadAt(from) + leeway, to: to + aheadAt(to) - leeway };
    return cut.from < cut.to ? [cut] : [];
  });
}

/** Whether `at` falls within one of `pauses`, in order. */
export function withinAPause(pauses: readonly Stretch[] | undefined, at: number): boolean {
  if (!pauses || pauses.length === 0) return false;
  let low = 0;
  let high = pauses.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const { from, to } = pauses[middle];
    if (at < from) high = middle - 1;
    else if (at > to) low = middle + 1;
    else return true;
  }
  return false;
}
