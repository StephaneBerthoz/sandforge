/**
 * What a command of the command line sends its orgs, counted from the moment
 * it loads one, whichever connection a request leaves by.
 *
 * Each command counted the calls of its main work: the org loaded through
 * `sf`, its session and its record checked, and what another part of the
 * command read over a connection of its own were left out. A masking said 35
 * requests where the org counted 79, a checkpoint 22 where it counted 27.
 */

import { readingOnce } from '../src/core/connection/readOnce.js';
import { RequestTally, tallied, tallyInForce } from '../src/core/connection/requestTally.js';

/** Run a line of a command, what it sends counted. */
export function countedCommand<T>(command: () => T): T {
  return tallied(new RequestTally(), command);
}

/**
 * Run a line of a command, what it sends counted and each of its reads that
 * nothing it does can change asked once. Not for a command that writes, then
 * reads what it wrote.
 */
export function countedCommandReadingOnce<T>(command: () => T): T {
  return readingOnce(() => countedCommand(command));
}

/** What the line under way sent so far, and may still send. */
export function commandRequests(): RequestTally {
  return tallyInForce() ?? new RequestTally();
}
