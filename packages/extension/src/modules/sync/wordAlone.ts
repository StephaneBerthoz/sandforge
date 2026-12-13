/**
 * Where a removal is refused — a production org, which no command removes
 * from —, the word that settles a call no sweep can check
 * (`--accept-unread-call`) still goes alone: it writes a mark in the run's
 * file, behind its own guard, and nothing in the org. What tells whether it
 * goes, of the run itself, is here, for the command lines that take the word
 * and for the Sync page, which names it on its card: told it went where the
 * command line refused it, the card named a word that ended on exit 1.
 */

import type { SyncRunKept } from './SyncRunCreations.js';

/**
 * Whether the run lets the word go alone: no Bulk API job of it that no line
 * of its file answers, whose read back may name records of the run that only
 * a removal takes. What the run wrote over or deleted does not keep it: the
 * word gives none of it back, and says so (`wordAloneEnd`).
 */
export function wordGoesAlone(run: Pick<SyncRunKept, 'jobs'>): boolean {
  return (run.jobs ?? []).length === 0;
}
