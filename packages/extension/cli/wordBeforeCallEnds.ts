/**
 * Why `--accept-unread-call` is refused while the org may still be running the
 * call it settles (`callStillOut`), with the time to give it again.
 */
import { CALL_UNDERWAY, mayStillRunWords } from '../src/core/common/callStillRunning.js';
import { callStillOut, type CallOut } from '../src/modules/sync/callStillOut.js';
import type { ClockReading } from '../src/modules/sync/clockReadings.js';
import { ACCEPT_UNREAD_CALL, callWord } from '../src/modules/sync/inFlightCall.js';
import type { RunRefusal } from './runRefused.js';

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
  calls: readonly CallOut[];
  serverTime: () => Promise<string>;
  clock?: readonly ClockReading[] | undefined;
  now?: (() => Date) | undefined;
}): Promise<RunRefusal | undefined> {
  const out = await callStillOut(input);
  if (!out) return undefined;
  const { call, leftMs, retryAt } = out;
  return {
    code: CALL_UNDERWAY,
    message:
      `${ACCEPT_UNREAD_CALL}: the call of ${call.rows} ${call.objectApiName} row(s) ` +
      `${callWord(call)} is not to settle yet: ${mayStillRunWords(retryAt, leftMs)}. ` +
      'Nothing was deleted.',
    retryAt,
  };
}
