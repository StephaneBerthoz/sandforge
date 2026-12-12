/**
 * Whether a removal of a `sandforge sync` run leaves the run open: a REST
 * call it stopped during that no sweep settled, whose records the org gave no
 * id of and may hold still, or a Bulk API job of it no line answers, which
 * the next removal reads back. Such a removal ends on 3, as one that left
 * records of the run does: it ended on 0, and a pipeline that removed a run
 * killed during a call went on as if nothing of it were left, though what
 * the call wrote was named nowhere but on a line.
 */

import type { SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import type { InFlightCall } from './inFlightCall.js';

/**
 * @param call - The REST call the run stopped during, as the removal leaves it:
 *   `settled` once its sweep, or its listing, settled it.
 * @param run - The run as its file reads after the removal read its jobs back.
 * @param fromFile - Whether the run was read from its file: a summary names no job.
 */
export function removalLeavesRunOpen(
  call: InFlightCall | undefined,
  run: Pick<SyncRunKept, 'jobs'>,
  fromFile: boolean,
): boolean {
  if (call !== undefined && call.settled !== true) return true;
  return fromFile && (run.jobs ?? []).length > 0;
}
