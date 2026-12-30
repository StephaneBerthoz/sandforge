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
import type { OrphanExpander } from './OrphanExpander.js';
import type { ParentsBroughtAlong, RecordsOfARun } from './ParentsBroughtAlong.js';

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

/** Count a parent the run just created, or that a simulation would, as read from the source. */
export function countOrphanParentCopied(
  state: OrphanParentsTally & { readonly notWritten: { readonly brought: ParentsBroughtAlong } },
  objectApiName: string,
  source: Readonly<Record<string, unknown>>,
): void {
  state.notWritten.brought.copiedOne(objectApiName, source);
  state.orphanParentsCopied.set(
    objectApiName,
    (state.orphanParentsCopied.get(objectApiName) ?? 0) + 1,
  );
  if (state.simulated) state.wouldInsertCount++;
  else state.successCount++;
}

/**
 * What the summary says of the parents the run brought along: those past the
 * most it copies (`orphanParentsCapped`), those it copied, and those that
 * ended alone in the target, copied or read by id (`parentsLeftAlone`). Each
 * absent when there are none.
 */
export function parentsBroughtOf(
  state: Pick<OrphanParentsTally, 'orphanParentsCopied' | 'simulated'> & {
    readonly orphanExpander: Pick<OrphanExpander, 'capReport'>;
    readonly notWritten: { readonly brought: Pick<ParentsBroughtAlong, 'alone'> };
    readonly remapper: RecordsOfARun;
  },
): Pick<ExecutionSummary, 'orphanParentsCapped' | 'orphanParentsCopied' | 'parentsLeftAlone'> {
  const capped = state.orphanExpander.capReport();
  const alone = state.notWritten.brought.alone(state.remapper, Boolean(state.simulated));
  const copied = [...state.orphanParentsCopied].map(([objectApiName, rows]) => ({
    objectApiName,
    rows,
  }));
  return {
    ...(capped ? { orphanParentsCapped: capped } : {}),
    ...(copied.length > 0 ? { orphanParentsCopied: copied } : {}),
    ...(alone.length > 0 ? { parentsLeftAlone: alone } : {}),
  };
}
