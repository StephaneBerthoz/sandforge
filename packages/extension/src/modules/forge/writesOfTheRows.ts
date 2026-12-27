/**
 * The writes a Forge run makes, per object, once its rows are read: what its
 * mute is planned again from at its gate, and what the checkpoint it takes
 * first holds the creations of.
 *
 * Before a row is read, the run plans its mute and asks its question from the
 * graph: every object of it may be written. At its gate the rows are known,
 * and an object of the graph the run holds no row of writes nothing. Planned
 * from the graph, a clone of an account, its contact and their relation into a
 * client's sandbox assigned a permission set for a flow of an object it wrote
 * no record of, and that set lifted some twenty validation rules of the
 * account and the contact it wrote; its checkpoint took eleven objects and
 * 8 725 records — tasks, assets, events, contracts — for the automation of
 * cases, invoices and opportunities it wrote none of.
 */

import type { ForgeAutomationWrite } from '@sandforge/shared';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import type { WritePlan } from './ForgeRunGate.js';

/** The writes a run makes, per object: what a mute plans for and what still runs counts. */
export type RunWrites = (objectApiName: string, write: ForgeAutomationWrite) => boolean;

/** A name as two names of one object are compared: the org reads API names without case. */
function keyOf(name: string): string {
  return name.toLowerCase();
}

/**
 * The writes of `writes` — what the graph says the run makes, before a row is
 * read — that the rows the gate is handed make:
 *
 * - an insert, of an object the plan holds rows of (`WritePlan.objects`), or
 *   whose rows the platform writes with the run's records (`byThePlatform`:
 *   their automation fires all the same), or that the run sends to be
 *   refused naming the target's own record (`linkedByValue`: what runs
 *   before the save runs), or that the write of its rows may copy a missing
 *   parent of, past the gate (`mayFetch`);
 * - an update — the statuses, the lookups of the second pass — of such an
 *   object, or of one whose records a run it retries or takes up wrote
 *   (`writtenBefore`), whose lookups the second pass fills in.
 *
 * An object the gate is not handed, or handed with nothing of these, writes
 * nothing: the executor writes no other object.
 *
 * @param objects - What the gate is handed (`ForgeWriteBoundary.objects`).
 * @param plan - The rows counted of them (`writePlanOf`, `wholeOrgWritePlanOf`).
 * @param writes - What the graph says the run writes.
 */
export function writesOfTheRows(
  objects: ForgeWriteBoundary['objects'],
  plan: Pick<WritePlan, 'objects'>,
  writes: RunWrites,
): RunWrites {
  const inserted = new Set(
    plan.objects.filter(({ rows }) => rows > 0).map(({ objectApiName }) => keyOf(objectApiName)),
  );
  const updated = new Set<string>();
  for (const { objectApiName, leftOut, mayFetch } of objects) {
    mayFetch?.forEach((parent) => inserted.add(keyOf(parent)));
    if ((leftOut?.byThePlatform ?? 0) > 0 || (leftOut?.linkedByValue?.rows ?? 0) > 0) {
      inserted.add(keyOf(objectApiName));
    }
    if ((leftOut?.writtenBefore ?? 0) > 0) updated.add(keyOf(objectApiName));
  }
  return (objectApiName, write) => {
    if (!writes(objectApiName, write)) return false;
    const key = keyOf(objectApiName);
    return inserted.has(key) || (write === 'update' && updated.has(key));
  };
}
