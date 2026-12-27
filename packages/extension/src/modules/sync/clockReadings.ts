/**
 * How far the target's clock stood ahead of this machine's as a run wrote,
 * kept in the run's file: read once as the file begins and once more as the
 * run ends (`SyncRunCreations.recorder`, `orgClock`).
 *
 * The dates a run's file gives its writes are this machine's. What reads them
 * on the org's clock — the sweep of the run's removal, the call it stopped
 * during — measured the gap as it ran, hours or days after: a machine whose
 * clock had been set right since, or another machine, moved the run's window
 * by the wrong gap, and the sweep missed what the target's automation had
 * made, or looked in minutes the run did not write in. A file kept before
 * says none, and is read by the gap now, as it was.
 */

import { TimeoutManager } from '../../core/engine/TimeoutManager.js';

/** One reading of the target's clock against this machine's. */
export interface ClockReading {
  /** When it was read, on this machine's clock. */
  at: string;
  /** How far the target's clock then stood ahead of this machine's, in milliseconds. */
  ahead: number;
}

/**
 * How long, in milliseconds, a target is given to say its time: the end of a
 * run waits for its last reading, and a target that does not answer lengthens
 * it by no more.
 */
export const CLOCK_READING_TIMEOUT_MS = 5_000;

/** What reads a target's clock once: undefined when it could not be read. Never rejects. */
export type ReadClock = () => Promise<ClockReading | undefined>;

/**
 * Read the target's clock against this machine's, halfway through the call.
 * Undefined when the target did not answer within
 * {@link CLOCK_READING_TIMEOUT_MS}, refused, or answered no date.
 *
 * @param serverTime - The target's time, as SOAP `getServerTimestamp` says it.
 * @param context - What a timeout names, in the logs of whoever reads it.
 */
export async function readClock(
  serverTime: () => Promise<string>,
  context: string,
  now: () => number = () => Date.now(),
): Promise<ClockReading | undefined> {
  try {
    const before = now();
    const said = Date.parse(
      await new TimeoutManager(CLOCK_READING_TIMEOUT_MS).withTimeout(
        `${context} target clock`,
        async () => serverTime(),
      ),
    );
    const middle = Math.round((before + now()) / 2);
    if (!Number.isFinite(said)) return undefined;
    return { at: new Date(middle).toISOString(), ahead: said - middle };
  } catch {
    return undefined;
  }
}

/** The part of a connection its org's time is read through. */
export interface ClockedConnection {
  soap: { getServerTimestamp(): Promise<{ timestamp: string }> };
}

/**
 * Tell a run's recorder how its target's clock is read: it reads it once its
 * file begins and once more as the run ends, and a run that writes nothing
 * asks nothing. A recorder that keeps no reading reads none.
 */
export function keepOrgClock(
  recorder: { orgClock?(read: ReadClock): void } | undefined,
  connection: () => ClockedConnection | Promise<ClockedConnection>,
  context: string,
): void {
  recorder?.orgClock?.(() =>
    readClock(
      async () => (await (await connection()).soap.getServerTimestamp()).timestamp,
      context,
    ),
  );
}

/**
 * How far the target's clock stood ahead of this machine's at `at`, a date of
 * this machine's: the reading taken nearest to it. Undefined when the run's
 * file says none, or `at` is no date.
 */
export function aheadAt(
  readings: readonly ClockReading[] | undefined,
  at: string | number,
): number | undefined {
  const date = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(date)) return undefined;
  let nearest: ClockReading | undefined;
  for (const reading of readings ?? []) {
    const off = Math.abs(Date.parse(reading.at) - date);
    if (!Number.isFinite(off)) continue;
    if (nearest === undefined || off < Math.abs(Date.parse(nearest.at) - date)) nearest = reading;
  }
  return nearest?.ahead;
}
