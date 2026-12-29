/**
 * Why `--accept-unread-call` is refused while the org may still be running the
 * call it settles: a run killed during a call, its call accepted at once, was
 * named no more, and the org wrote its rows a moment later, which the next
 * run copied a second time. The person's word says what they found in the org,
 * and nothing is to be found there before the call ends.
 */
import {
  CALL_UNDERWAY,
  LONGEST_CALL_MS,
  callLeftMs,
  endsAt,
  mayStillRunWords,
} from '../src/core/common/callStillRunning.js';
import { aheadAt, type ClockReading } from '../src/modules/sync/clockReadings.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  type InFlightCall,
} from '../src/modules/sync/inFlightCall.js';
import type { RunRefusal } from './runRefused.js';

/**
 * How long after the last call the word is heard without the org's clock: far
 * past any call, by more than the clocks of two machines are found apart. An
 * org that gives everything but its time left such a call no way out.
 */
const WITHOUT_THE_ORGS_CLOCK_MS = 6 * LONGEST_CALL_MS;

/**
 * The refusal of a word given before the last of `calls` can have ended, with
 * the time to give it again (`retryAt`); undefined once none can be running.
 * Throws when the org did not say its time, less than an hour after the last
 * of them by this machine's clock: the caller refuses the word for it.
 *
 * @param clock - How far the org's clock stood ahead of this machine's as the
 *   calls went, when the run's file says: read now otherwise.
 */
export async function wordBeforeCallEnds(input: {
  calls: ReadonlyArray<Pick<InFlightCall, 'objectApiName' | 'rows' | 'at'>>;
  serverTime: () => Promise<string>;
  clock?: readonly ClockReading[] | undefined;
  now?: (() => Date) | undefined;
}): Promise<RunRefusal | undefined> {
  if (input.calls.length === 0) return undefined;
  const now = (): number => (input.now?.() ?? new Date()).getTime();
  const before = now();
  let orgNow: number;
  try {
    orgNow = Date.parse(await input.serverTime());
    if (!Number.isFinite(orgNow)) throw new Error('the org did not say its time');
  } catch (err: unknown) {
    const lastAt = Math.max(...input.calls.map((call) => Date.parse(call.at)));
    if (before - lastAt > WITHOUT_THE_ORGS_CLOCK_MS) return undefined;
    throw err;
  }
  const after = now();
  const aheadNow = orgNow - (before + after) / 2;
  const [last] = input.calls
    .map((call) => {
      const ahead = aheadAt(input.clock, call.at) ?? aheadNow;
      return { call, leftMs: callLeftMs(Date.parse(call.at) + ahead, orgNow) };
    })
    .sort((a, b) => b.leftMs - a.leftMs);
  if (!last || last.leftMs === 0) return undefined;
  const retryAt = endsAt(last.leftMs, after);
  return {
    code: CALL_UNDERWAY,
    message:
      `${ACCEPT_UNREAD_CALL}: the call of ${last.call.rows} ${last.call.objectApiName} row(s) ` +
      `${callWord(last.call)} is not to settle yet: ${mayStillRunWords(retryAt, last.leftMs)}. ` +
      'Nothing was deleted.',
    retryAt,
  };
}
