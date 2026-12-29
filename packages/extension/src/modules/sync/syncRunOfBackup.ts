/**
 * The Sync run whose backup is about to be restored, read as the org stands:
 * when it last wrote, which a record changed since is told by, and whether the
 * org may still be writing what the backup would give back.
 *
 * A run killed during a Bulk API job, or whose connection broke during a call,
 * leaves the org to go on with it. Its values restored from the DataOps tab
 * meanwhile were counted restored, then written over again by the run's call,
 * as the run's own removal gave them back in vain (`SyncRunRemoval`).
 */
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { SyncRunCreations, SyncRunKept } from './SyncRunCreations.js';
import { runCallsNow } from './unansweredCalls.js';

/** The code of a restore refused while the org may still run a call of the run it takes back. */
export const RESTORE_CALL_UNDERWAY = 'RESTORE_CALL_UNDERWAY';

/** What is known of the run: see {@link syncRunOfBackup}. */
export interface SyncRunOfBackup {
  /** The run, its last write that of its calls that have ended; absent once no longer kept here. */
  run?: SyncRunKept;
  /** Why the restore must wait, and until when, in words; absent when nothing holds it. */
  wait?: string;
}

/**
 * Read the run `runId` from those kept on this machine, and from the org what
 * it still runs of it.
 *
 * @param runs - The runs kept here; a run it cannot read is told to `log`, and
 *   taken for one no longer kept.
 */
export async function syncRunOfBackup(
  runs: Pick<SyncRunCreations, 'get'> | undefined,
  runId: string | undefined,
  org: Pick<RemovalOrg, 'serverTime' | 'ingestJobs'>,
  log: (line: string) => void,
): Promise<SyncRunOfBackup> {
  if (runId === undefined) return {};
  const kept = await runs?.get(runId).catch((err: unknown) => {
    log(`[WARN] Rollback: the Sync run ${runId} could not be read — ${extractErrorMessage(err)}`);
    return undefined;
  });
  if (!kept) return {};
  const { run, overwriting } = await runCallsNow(kept, org);
  if (overwriting.length === 0) return { run };
  const records = overwriting.map(
    ({ call, why }) => `${call.ids.length} ${call.objectApiName} record(s): ${why}`,
  );
  return {
    run,
    wait:
      `The Sync run ${runId} stopped as it was writing over records this backup holds, and the ` +
      'org may still be writing them, which would put its values back over the restored ones. ' +
      `Nothing was restored. ${records.join('. ')}`,
  };
}
