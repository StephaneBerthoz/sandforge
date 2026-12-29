/**
 * The parents a run copied from outside it, one by one, for the rows that
 * cannot be written without them ("Auto-fetch parents", `--expand-orphans`):
 * counted with the records it created, and named apart.
 *
 * Run for real, a contact brought along for a relation was written with a
 * person's name and email in it, and the run said one record created, the
 * account it was asked for.
 */

import type { ExecutionSummary } from '../ForgeExecutor.js';

/** What of a run's state the count is kept in. */
export interface OrphanParentsTally extends Pick<
  ExecutionSummary,
  'successCount' | 'wouldInsertCount'
> {
  /** How many, by object, in the order first met. */
  readonly orphanParentsCopied: Map<string, number>;
  /** Set on a simulation, which creates none and would. */
  readonly simulated: unknown;
}

/** Count a parent the run just created, or that a simulation would. */
export function countOrphanParentCopied(state: OrphanParentsTally, objectApiName: string): void {
  state.orphanParentsCopied.set(
    objectApiName,
    (state.orphanParentsCopied.get(objectApiName) ?? 0) + 1,
  );
  if (state.simulated) state.wouldInsertCount++;
  else state.successCount++;
}

/** The summary's `orphanParentsCopied`; nothing when the run brought none along. */
export function orphanParentsCopiedOf(
  state: Pick<OrphanParentsTally, 'orphanParentsCopied'>,
): Pick<ExecutionSummary, 'orphanParentsCopied'> {
  if (state.orphanParentsCopied.size === 0) return {};
  return {
    orphanParentsCopied: [...state.orphanParentsCopied].map(([objectApiName, rows]) => ({
      objectApiName,
      rows,
    })),
  };
}
