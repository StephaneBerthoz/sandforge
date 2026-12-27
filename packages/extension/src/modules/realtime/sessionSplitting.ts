/**
 * The smaller calls a Real-Time session sends when the target's automation
 * refuses one of its calls for a Salesforce limit, and the size each object
 * and operation goes at, shared by every write of the session.
 *
 * A session's writer is made again for each write. Built without this, it
 * left refused every change of a burst that passed a limit, a trigger that
 * runs a query per record taking a hundred of them at most, where a Sync run
 * of the same records sends them again smaller. Built with sizes of its own,
 * each write would pay for the refused call, the record sent on its own and
 * the halves again: the session holds them, so the first write alone learns.
 *
 * A size found is kept; that none is to be found is not. Two records refused
 * on their own leave their object whole to the end of a run. Over a session,
 * two heavy records changed together would have every burst after them refused
 * whole: each write finds out again (`CallSizes.probeAgain`), for the two
 * records it sends on their own at most.
 *
 * No gate prices a session: how many changes come is not known. Its smaller
 * calls are bounded as a run's are, by half of what the target's daily API
 * requests leave as its first write reads them, 2 000 at most
 * (`splitAllowanceOf`). Those requests are counted over a day, and a session
 * runs for days: a day after, they are read again, and the session allows
 * itself as much once more. One allowance for its whole life would have every
 * later burst refused.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  RUN_SPLIT_CALLS,
  limitSplitting,
  splitAllowanceOf,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';

/** How long what a session was allowed holds: the target counts its requests over a day. */
export const SPLITTING_RENEWED_MS = 24 * 60 * 60 * 1000;

/** What a session's splitting is held over. */
export interface SessionSplittingDeps {
  /** The API requests the target has left today; a refusal bounds nothing. */
  requestsLeft: () => Promise<number>;
  log: (message: string) => void;
  now?: () => number;
}

/**
 * The splitting of one session: the sizes and the allowance its next write
 * shares with those before it.
 *
 * @param deps - Where the target's requests are read, the clock and the log.
 */
export function sessionSplitting(deps: SessionSplittingDeps): () => Promise<LimitSplitting> {
  const now = deps.now ?? Date.now;
  let held: { since: number; splitting: Promise<LimitSplitting> } | undefined;
  const open = async (): Promise<LimitSplitting> => {
    const splitting = limitSplitting(RUN_SPLIT_CALLS, 'session');
    try {
      splitting.allowance.limitTo(splitAllowanceOf(await deps.requestsLeft(), 0));
    } catch (err: unknown) {
      // As a run whose gate could not read them: its own most stands.
      deps.log(
        `[WARN] realtime: the target's API requests left today could not be read: ` +
          extractErrorMessage(err),
      );
    }
    return splitting;
  };
  return async () => {
    if (!held || now() - held.since >= SPLITTING_RENEWED_MS) {
      held = { since: now(), splitting: open() };
    }
    const splitting = await held.splitting;
    splitting.sizes.probeAgain();
    return splitting;
  };
}
