/**
 * Where a removal is refused — a production org, which no command removes
 * from —, the word that settles a call no sweep can check
 * (`--accept-unread-call`), or a Bulk API job the org can no longer read
 * (`--accept-unread-job`), still goes alone: it writes a mark in the run's
 * file, behind its own guard, and nothing in the org. What tells whether it
 * goes, of the run itself, is here, for the command lines that take the word
 * and for the Sync and Seed pages, which name it on their cards: told it went
 * where the command line refused it, the card named a word that ended on exit 1.
 */

import type { SyncRunKept } from './SyncRunCreations.js';

/**
 * Whether the run lets the word go alone: no Bulk API job of it that no line
 * of its file answers, whose read back may name records of the run that only
 * a removal takes, but those the same line settles at the person's word. What
 * the run wrote over or deleted does not keep it: the word gives none of it
 * back, and says so (`wordAloneEnd`).
 *
 * @param accepted - The jobs the line settles (`--accept-unread-job`), by id.
 */
export function wordGoesAlone(
  run: Pick<SyncRunKept, 'jobs'>,
  accepted: readonly string[] = [],
): boolean {
  return (run.jobs ?? []).every(({ job }) => job !== undefined && accepted.includes(job));
}

/**
 * Whether no sweep or list can tell the user a run wrote as: kept nowhere,
 * and told by nothing it created or wrote over (`USER_UNTOLD_REFUSAL`).
 * Offered the list for its call, a run into a production org was sent to a
 * listing that refuses, and to a word the card never named.
 */
export function userUntold(
  run: Pick<SyncRunKept, 'runUserId' | 'created' | 'overwritten'>,
): boolean {
  const none = (objects: ReadonlyArray<{ ids: readonly string[] }>): boolean =>
    objects.every(({ ids }) => ids.length === 0);
  return run.runUserId === undefined && none(run.created) && none(run.overwritten ?? []);
}
