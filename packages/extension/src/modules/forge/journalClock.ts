/**
 * How far the target's clock stood ahead of this machine's as a clone wrote,
 * kept in its journal: read as each part of it begins, again as it goes on,
 * and as it ends.
 *
 * The times of a journal are this machine's. What reads them on the org's
 * clock — the window a sweep looks in, the end of a part taken back, the call
 * a killed run is looked for in the target by — measured the gap as it ran,
 * hours or days after: a machine whose clock had been set right since, or
 * another machine, moved the run by the wrong gap. A run dated late so takes
 * what a colleague changed after it, and one dated early keeps everything. A
 * journal kept before says no reading, and is read by the gap now, as it was.
 *
 * Read beside the first call, the answer was lost with that call's own when
 * the network went: the one record it had made could not be placed by a clock
 * the run had kept, and the resume left it for someone's (`callRowsProven`).
 */
import { readClock } from '../sync/clockReadings.js';
import type { ClockReading, ReadClock } from '../sync/clockReadings.js';

/** The tag of the line that keeps one reading of the target's clock. */
export const CLOCK_TAG = 'q';

/**
 * How long, in milliseconds, a reading stands for the writes after it: past
 * it, the next write asks again. A clone of a whole org writes for hours, and
 * one killed as it wrote keeps no reading of its end.
 */
export const READ_AGAIN_AFTER_MS = 10 * 60_000;

/** The line of the journal that keeps `reading`. It names no time as the others do: no write of the run is dated by it. */
export function clockLine({ at, ahead }: ClockReading): string {
  return JSON.stringify([CLOCK_TAG, at, ahead]);
}

/** The reading a line of a journal keeps; nothing for any other line, or one cut as it was written. */
export function clockOf(line: string): ClockReading | undefined {
  if (!line.startsWith(`["${CLOCK_TAG}"`)) return undefined;
  try {
    const [, at, ahead] = JSON.parse(line) as unknown[];
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return undefined;
    return typeof ahead === 'number' && Number.isFinite(ahead) ? { at, ahead } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What reads the clock of `orgId`, which `orgTime` asks its time. Undefined
 * where nothing can. A target that takes nothing more (`gone`) is asked
 * nothing: a run that ends for it would wait `CLOCK_READING_TIMEOUT_MS`.
 */
export function targetClock(
  orgTime: ((orgId: string) => Promise<string>) | undefined,
  orgId: string,
  gone: () => boolean,
): ReadClock | undefined {
  if (!orgTime) return undefined;
  return async () => (gone() ? undefined : readClock(async () => orgTime(orgId), 'clone'));
}

/** Keeps the readings of the part under way. No write of the run waits for one; its end does. */
export class JournalClock {
  private readings: Promise<void> | undefined;
  private first: Promise<ClockReading | undefined> | undefined;
  private askedAt = Number.NEGATIVE_INFINITY;
  private written = false;
  /** The part's first question got no answer: asked once more as it first writes. */
  private unsaid = false;

  /** @param keep - Adds a line to the journal. */
  constructor(
    private readonly read: ReadClock,
    private readonly keep: (line: string) => void,
  ) {}

  /** The part begins: ask the target its time, for its first call to find it kept. */
  began(): void {
    this.note();
  }

  /** The part writes: ask the target its time, unless it said it a moment ago. */
  wrote(): void {
    const again = !this.written && this.unsaid;
    this.written = true;
    if (!again && Date.now() - this.askedAt < READ_AGAIN_AFTER_MS) return;
    this.note();
  }

  /** The part ended: ask a last time, unless it wrote nothing, and wait for every reading. */
  async ended(): Promise<void> {
    if (this.written) this.note();
    await this.readings;
  }

  /** How far the target's clock stood ahead as the part began, or first wrote; undefined where it was not read. */
  async aheadAtFirst(): Promise<number | undefined> {
    return (await this.first?.catch(() => undefined))?.ahead;
  }

  private note(): void {
    this.askedAt = Date.now();
    const asked = this.read();
    this.first = this.first?.then(async (read) => read ?? asked) ?? asked;
    const reading = asked.then((read) => {
      this.unsaid = read === undefined;
      if (read) this.keep(clockLine(read));
    });
    this.readings = Promise.all([this.readings, reading]).then(() => undefined);
    // A line the disk refuses is told where the part waits for them: here, it would end the process.
    this.readings.catch(() => undefined);
  }
}
