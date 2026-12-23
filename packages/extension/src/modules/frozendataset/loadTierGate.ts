/**
 * The entry guard of a load that needs nothing of its target: the kind of org
 * it is, judged before the load reads anything there.
 *
 * Judged with the other guards alone, a load asked of a production org read
 * what that org runs — its flows, triggers and rules — before it was refused.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { FrozenLoadProgressEvent } from './loadTypes.js';
import { assertLoadTier, type LoadGuardInput } from './LoadGuards.js';

/** The line that begins the entry guards. */
export const ENTRY_GUARDS_STARTED: FrozenLoadProgressEvent = {
  phase: 'guards',
  status: 'started',
  progress: 0,
  message: 'Running the safety checks',
};

/**
 * The line that ends a check the load makes before its first write — the
 * entry guards, the mapping of earlier loads, the pilot's root folder, what a
 * reload reuses, the catalog the target holds, the alignment of the schema,
 * the required fields — when it refuses the load or a read of it throws: what
 * the check could not say (`notDone`: `Schema not aligned`), and why. Nothing
 * is written by then, so nothing is kept back. Left at the step that began
 * it, a check that stopped the load read as one still going beside the error
 * the load ended on.
 */
export function endOfACheck(
  phase: FrozenLoadProgressEvent['phase'],
  progress: number,
  notDone: string,
  cause: unknown,
): FrozenLoadProgressEvent {
  return {
    phase,
    status: 'error',
    progress,
    message: `${notDone} — ${extractErrorMessage(cause)}`,
  };
}

/** The two lines of entry guards that refused the load before it began. */
export function sayGuardsRefused(
  onProgress: ((event: FrozenLoadProgressEvent) => void) | undefined,
  cause: unknown,
): void {
  onProgress?.(ENTRY_GUARDS_STARTED);
  onProgress?.(endOfACheck('guards', 2, 'Safety checks not passed', cause));
}

/**
 * Refuses a load for the kind of org its target is, on the lines the other
 * entry guards are said on.
 *
 * @throws {LoadGuardError} `non-sandbox`, as {@link assertLoadTier} throws it.
 */
export function gateLoadTier(
  input: Pick<LoadGuardInput, 'orgId' | 'orgName' | 'orgTier' | 'stagingReplay'>,
  onProgress?: (event: FrozenLoadProgressEvent) => void,
): void {
  try {
    assertLoadTier(input);
  } catch (err: unknown) {
    sayGuardsRefused(onProgress, err);
    throw err;
  }
}
