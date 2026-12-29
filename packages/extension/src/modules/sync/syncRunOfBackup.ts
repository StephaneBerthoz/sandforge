/**
 * The Sync run whose backup is about to be restored, read as the org stands:
 * when it last wrote, which a record changed since is told by, whose the
 * changes made before that are, and whether the org may still be writing what
 * the backup would give back.
 *
 * A run killed during a Bulk API job, or whose connection broke during a call,
 * leaves the org to go on with it. Its values restored from the DataOps tab
 * meanwhile were counted restored, then written over again by the run's call,
 * as the run's own removal gave them back in vain (`SyncRunRemoval`). Once
 * such a call is over, what it wrote after the run is the run's own doing.
 */
import type { Connection } from 'jsforce';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import type { ClockedConnection } from './clockReadings.js';
import type { SyncRunCreations, SyncRunKept } from './SyncRunCreations.js';
import { landedLate, type LandedLate } from './landedLate.js';
import { whoChanged, writtenUntil } from './SyncRunRemoval.js';
import { runCallsNow } from './unansweredCalls.js';
import type { WrittenOverChanges } from './writtenOverChanges.js';

/** The code of a restore refused while the org may still run a call of the run it takes back. */
export const RESTORE_CALL_UNDERWAY = 'RESTORE_CALL_UNDERWAY';

/** What is known of the run: see {@link syncRunOfBackup}. */
export interface SyncRunOfBackup {
  /** The run, its last write that of its calls that have ended; absent once no longer kept here. */
  run?: SyncRunKept;
  /** What an update of the run that got no answer wrote after it; absent when there is none. */
  late?: LandedLate;
  /** Tells whose the changes made while it was still writing are; absent for a run that wrote over nothing. */
  wroteOver?: WrittenOverChanges;
  /** Why the restore must wait, and until when, in words; absent when nothing holds it. */
  wait?: string;
}

/**
 * Read the Sync run of `backup` from those kept on this machine, and from the
 * org what it still runs of it: before anything is asked of the user, or of
 * the org. Nothing is known of a backup no Sync took.
 *
 * @param runs - The runs kept here; a run it cannot read is told to `log`, and
 *   taken for one no longer kept.
 * @param conn - The org the backup is restored to.
 */
export async function syncRunOfBackup(
  runs: Pick<SyncRunCreations, 'get'> | undefined,
  { origin, runId }: { origin?: string; runId?: string },
  conn: ClockedConnection & Pick<Connection, 'bulk2' | 'query'>,
  log: (line: string) => void,
): Promise<SyncRunOfBackup> {
  if (origin !== 'sync' || runId === undefined) return {};
  const kept = await runs?.get(runId).catch((err: unknown) => {
    log(`[WARN] Rollback: the Sync run ${runId} could not be read — ${extractErrorMessage(err)}`);
    return undefined;
  });
  if (!kept) return {};
  const serverTime = async (): Promise<string> => (await conn.soap.getServerTimestamp()).timestamp;
  const { run, overwriting, overwrote } = await runCallsNow(kept, {
    serverTime,
    ingestJobs: jsforceBulk(conn),
  });
  if (overwriting.length === 0) {
    const org = { serverTime, query: async (soql: string) => conn.query(soql) };
    const late = await landedLate(org, run, overwrote, {
      lastWriteAt: writtenUntil(run),
      runUserId: run.runUserId,
    });
    const { wroteOver } = whoChanged(run, org);
    return {
      run,
      ...(late.notes.length > 0 ? { late } : {}),
      ...(wroteOver ? { wroteOver } : {}),
    };
  }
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
