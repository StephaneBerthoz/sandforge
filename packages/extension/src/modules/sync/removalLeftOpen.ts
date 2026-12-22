/**
 * Whether the removal of a Seed or a Sync run leaves the run open, and the
 * status it ends on then: one rule for the Seed and Sync pages and for
 * `sandforge seed --remove` and `sandforge sync --remove`.
 *
 * A REST call the run stopped during that no sweep settled may have left
 * records the org gave no id of, and a Bulk API job of the run that no line
 * answers may have written records no file names: a removal that took every
 * record the file names says `partial` while either stays, in its answer and
 * in the audit trail, as one whose sweep was refused does
 * (`removalStatusWithSweep`). Written once per caller, the rule was fixed on
 * the Sync page and not on the Seed page, which said `success` with a call
 * still open.
 */

import type { ForgeUndoStatus } from '@sandforge/shared';

/** A call as the removal leaves it: `settled` once its sweep, or its listing, settled it. */
export type CallLeft = { objectApiName: string; settled?: boolean } | undefined;

/**
 * Whether the removal leaves the run open.
 *
 * @param call - The REST call the run stopped during, as the removal leaves it.
 * @param jobs - The Bulk API jobs of the run no line answers, once the removal
 *   read them back.
 */
export function removalLeavesRunOpen(call: CallLeft, jobs: number): boolean {
  return (call !== undefined && call.settled !== true) || jobs > 0;
}

/**
 * The status of a removal that ended on `status`: `partial` for one that
 * otherwise succeeded while it leaves the run open ({@link removalLeavesRunOpen}),
 * any other status as it is.
 */
export function statusLeavingRunOpen(
  status: ForgeUndoStatus,
  call: CallLeft,
  jobs: number,
): ForgeUndoStatus {
  return status === 'success' && removalLeavesRunOpen(call, jobs) ? 'partial' : status;
}
