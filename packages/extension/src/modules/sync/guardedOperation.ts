/**
 * The one operation a sync is judged by, on what it is about to do in its
 * target: what Production Guard is asked of a run of the page, of a pipeline's
 * step, and of the command line in a sandbox marked Staging.
 *
 * The page's run and the pipeline's step were asked of as a delete when the
 * configuration carries the source's deletions; `sandforge sync --config-file`
 * read the same configuration and never asked, so it deleted in a full copy of
 * production where the page stops and asks.
 */

import type { SyncConfig, SyncOperation } from '@sandforge/shared';
import { syncDeletesInTarget } from '@sandforge/shared';

/** The heaviest wins: one object that deletes makes the whole run destructive in the guard's eyes. */
const SEVERITY: Record<SyncOperation, number> = { insert: 0, update: 1, upsert: 2, delete: 3 };

/** The heaviest operation of `config`: `delete` for a delta run that carries the source's deletions. */
export function guardedOperationOf(
  config: Pick<SyncConfig, 'mode' | 'propagateDeletes'> & {
    objects?: ReadonlyArray<{ operation: SyncOperation }>;
  },
): SyncOperation {
  if (syncDeletesInTarget(config)) return 'delete';
  return (config.objects ?? []).reduce<SyncOperation>(
    (heaviest, { operation }) => (SEVERITY[operation] > SEVERITY[heaviest] ? operation : heaviest),
    'insert',
  );
}
