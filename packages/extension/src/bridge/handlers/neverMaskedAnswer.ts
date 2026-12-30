/**
 * The answer to a request to mask, read or save rules on, what no masking
 * writes: the users who sign in, and what sets up the org (`neverMasked`).
 * Given before anything is read of the org, by its name or by a rule on it,
 * under the code its run is refused with.
 */

import { OBJECT_NEVER_MASKED, neverMaskedRefusal } from '@sandforge/shared';

import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { sendHandlerError } from './HandlerTypes.js';

/**
 * Refuse `msg` when one of `objects` is what no masking writes.
 *
 * @param context - The request, as the log names it.
 * @returns True once refused: the caller goes no further.
 */
export function refusesNeverMasked(
  deps: Pick<HandlerDeps, 'log' | 'broker' | 'nextId'>,
  context: string,
  msg: InboundRequest,
  objects: readonly string[],
): boolean {
  const why = neverMaskedRefusal(objects);
  if (why === undefined) return false;
  sendHandlerError(deps, context, 'dataops:error', msg, new Error(why), {
    code: OBJECT_NEVER_MASKED,
  });
  return true;
}
