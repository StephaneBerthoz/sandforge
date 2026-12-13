/**
 * The REST call a run of `sandforge seed` or `sandforge sync` had under way
 * when it stopped, as their removals say it and settle it: the mechanism is
 * the Sync module's (`src/modules/sync/inFlightCall.ts`), which the Sync
 * page's removal settles a call by too; the lines these commands print name
 * the options of this script's own removal (`sweepOptionWords`), as a relay
 * that does not take them reads them.
 */

import {
  settleCoveredCall as settleCoveredCallOf,
  callAfterSweep as callAfterSweepOf,
  inFlightCallLine as inFlightCallLineOf,
  type InFlightCall,
} from '../src/modules/sync/inFlightCall.js';
import { sweepOptionWords } from './removal/sweepCli.js';

export * from '../src/modules/sync/inFlightCall.js';

/** {@link settleCoveredCallOf}, the options named as this script's removal takes them. */
export function settleCoveredCall(
  input: Parameters<typeof settleCoveredCallOf>[0],
): ReturnType<typeof settleCoveredCallOf> {
  return settleCoveredCallOf({ optionWords: sweepOptionWords, ...input });
}

/** {@link callAfterSweepOf}, the options named as this script's removal takes them. */
export function callAfterSweep(
  input: Parameters<typeof callAfterSweepOf>[0],
): ReturnType<typeof callAfterSweepOf> {
  return callAfterSweepOf({ optionWords: sweepOptionWords, ...input });
}

/**
 * {@link inFlightCallLineOf}, the listing named as this script's removal
 * names it unless given.
 */
export function inFlightCallLine(
  call: InFlightCall,
  target: string,
  listingWords: string = sweepOptionWords('--sweep-list'),
): string {
  return inFlightCallLineOf(call, target, listingWords);
}
