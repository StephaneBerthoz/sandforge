/**
 * An org's clock, asked once and followed from there by the time that passes
 * on this machine, never by this machine's own clock, which may be wrong, or
 * set right while a run goes on.
 *
 * What it says is never later than the org's clock: the org read its own
 * before its answer came. So a date before what it says is past on the org.
 */

import { monotonicNow, pause } from './monotonic.js';

/** The grain the org dates a write to: its second, truncated. */
export const ORG_SECOND_MS = 1_000;

/**
 * The longest wait for a second of the org's clock to be over. A date further
 * ahead than that is none the org gave a moment ago: this machine slept, and
 * its measure of time stood still, or the two do not agree.
 */
const LONGEST_WAIT_MS = 2 * ORG_SECOND_MS;

/** The start of the second `at` falls in, as the org dates a write made then. */
export function secondOf(at: number): number {
  return Math.floor(at / ORG_SECOND_MS) * ORG_SECOND_MS;
}

/** An org as it tells its clock, over the SOAP API: one request. One that cannot tells none. */
export interface TellsTime {
  serverTime?(): Promise<string>;
}

/** What the org said of its clock, and when its answer came, by {@link monotonicNow}. */
interface Reading {
  org: number;
  at: number;
  /** How far the org's clock is ahead of this machine's. */
  aheadMs: number;
}

/** See the module's comment. */
export class OrgClock {
  private reading: Promise<Reading | undefined> | undefined;
  private waited: Promise<void> | undefined;

  constructor(private readonly org: TellsTime) {}

  /** The org's clock at `moment`, by {@link monotonicNow}, or a little before; undefined when it does not say. */
  async at(moment: number): Promise<number | undefined> {
    const read = await this.read();
    return read && read.org + (moment - read.at);
  }

  /** The org's clock now, or a little before; undefined when it does not say. */
  async now(): Promise<number | undefined> {
    await this.read();
    return this.at(monotonicNow());
  }

  /** How far the org's clock is ahead of this machine's, in milliseconds; 0 when it does not say. */
  async aheadMs(): Promise<number> {
    return (await this.read())?.aheadMs ?? 0;
  }

  /**
   * Wait until the second `date` falls in is over on the org's clock: what is
   * written there from then on is dated later. A second or so, at most.
   *
   * @returns Whether it is over: not when the org does not tell its clock,
   *   says `date` is still far ahead, or `signal` aborted the wait.
   */
  async past(date: number, signal?: AbortSignal): Promise<boolean> {
    const over = secondOf(date) + ORG_SECOND_MS;
    let now = await this.now();
    if (now !== undefined && over - now > LONGEST_WAIT_MS) {
      this.reading = undefined;
      now = await this.now();
    }
    while (now !== undefined && now < over) {
      if (over - now > LONGEST_WAIT_MS || signal?.aborted) return false;
      await pause(Math.ceil(over - now), signal);
      now = await this.now();
    }
    return now !== undefined;
  }

  /**
   * Wait until the second now under way is over there, a second at most: what
   * was written before is then dated earlier than any change made after it is
   * read, which one read tells apart.
   */
  async pastNow(signal?: AbortSignal): Promise<void> {
    const now = await this.now();
    if (now !== undefined) await this.past(now, signal);
  }

  /**
   * {@link pastNow}, the first time it is asked: of what a run reads a page at
   * a time, the second page was written long before.
   */
  pastNowOnce(signal?: AbortSignal): Promise<void> {
    this.waited ??= this.pastNow(signal);
    return this.waited;
  }

  private read(): Promise<Reading | undefined> {
    this.reading ??= this.ask();
    return this.reading;
  }

  private async ask(): Promise<Reading | undefined> {
    if (!this.org.serverTime) return undefined;
    const before = Date.now();
    try {
      const org = Date.parse(await this.org.serverTime());
      if (!Number.isFinite(org)) return undefined;
      // This machine's time halfway through the call: the org read its clock in it.
      return { org, at: monotonicNow(), aheadMs: org - (before + Date.now()) / 2 };
    } catch {
      return undefined;
    }
  }
}
