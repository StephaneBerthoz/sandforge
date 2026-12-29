/**
 * How `sandforge sync` refuses a run whose records could not be counted
 * before its first write, and how its dry run names that refusal.
 */

import { SyncRunRefused, SyncRunUncounted } from '../src/modules/sync/SyncRunFailure.js';
import { SYNC_COUNT_UNREAD, uncountedWords } from '../src/modules/sync/syncUncounted.js';
import { notReachedRefusal } from './jsonFailure.js';
import type { RunRefusal } from './runRefused.js';

/**
 * The refusal of a run whose records could not be counted: under the code of
 * a call that reached no org when that is why, which a job tries again on.
 *
 * @param unread - Why, as a run or a simulation says it.
 */
export function countRefusal(unread: string): RunRefusal {
  const message = uncountedWords(unread);
  return notReachedRefusal(message) ?? { code: SYNC_COUNT_UNREAD, message };
}

/**
 * The error a run ended on, a refusal when its records could not be counted:
 * nothing was written, and `--json` answered it `FAILED`, as a run that had
 * stopped part way.
 */
export function asCountRefusal(err: unknown): unknown {
  if (!(err instanceof SyncRunUncounted)) return err;
  const { code, message } = countRefusal(err.unread);
  return new SyncRunRefused(message, err.result, code);
}
