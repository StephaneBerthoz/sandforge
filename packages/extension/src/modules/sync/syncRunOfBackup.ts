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
import { aheadAt, type ClockedConnection } from './clockReadings.js';
import type { SyncRunCreations, SyncRunKept } from './SyncRunCreations.js';
import { landedLate, type LandedLate } from './landedLate.js';
import { whoChanged, writtenUntil } from './SyncRunRemoval.js';
import { runCallsNow, unreadJobsOf } from './unansweredCalls.js';
import { runEndOnOrgClock } from './SyncRunRestore.js';
import type { WrittenOverChanges } from './writtenOverChanges.js';

/** The code of a restore refused while the org may still run a call of the run it takes back. */
export const RESTORE_CALL_UNDERWAY = 'RESTORE_CALL_UNDERWAY';

/** The code of a restore refused while a file of the run it takes back does not read. */
export const RESTORE_RUN_UNREAD = 'RUN_UNREAD';

/** Why a restore must wait, and until when, in words. */
export interface RestoreWait {
  message: string;
  /** Of what it waits for, the Bulk API jobs the org cannot be asked about: a person's word settles them. */
  unreadJobs?: string[];
}

/** What is known of the run: see {@link syncRunOfBackup}. */
export interface SyncRunOfBackup {
  /** The run, its last write that of its calls that have ended; absent once no longer kept here. */
  run?: SyncRunKept;
  /** What an update of the run that got no answer wrote after it; absent when there is none. */
  late?: LandedLate;
  /** Tells whose the changes made while it was still writing are; absent for a run that wrote over nothing. */
  wroteOver?: WrittenOverChanges;
  /** Why the restore must wait; absent when nothing holds it. */
  wait?: RestoreWait;
  /**
   * Why nothing is restored, of a run kept here whose file, or the one that
   * says what its removals did, does not read: that file, and the way out.
   */
  unread?: string;
}

/**
 * Read the Sync run of `backup` from those kept on this machine, and from the
 * org what it still runs of it: before anything is asked of the user, or of
 * the org. Nothing is known of a backup no Sync took.
 *
 * A run kept here that does not read is `unread`, never taken for one no
 * longer kept: every record then read as changed since, was left, and the
 * reason given was that nothing of the run was on this machine.
 *
 * @param runs - The runs kept here.
 * @param conn - The org the backup is restored to.
 */
export async function syncRunOfBackup(
  runs: Pick<SyncRunCreations, 'get'> | undefined,
  { origin, runId }: { origin?: string; runId?: string },
  conn: ClockedConnection & Pick<Connection, 'bulk2' | 'query'>,
): Promise<SyncRunOfBackup> {
  if (origin !== 'sync' || runId === undefined) return {};
  let kept: SyncRunKept | undefined;
  try {
    kept = await runs?.get(runId);
  } catch (err: unknown) {
    const why = extractErrorMessage(err).replace(/\.$/, '');
    // The disk's own words say nothing of what was being read.
    const refused = (err as NodeJS.ErrnoException | undefined)?.code !== undefined;
    return {
      unread:
        `The restore needs what this machine keeps of the Sync run ${runId}, to tell the records ` +
        `changed since from those it wrote. ${refused ? 'It could not be read: ' : ''}${why}. ` +
        'Nothing was restored.',
    };
  }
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
    wait: {
      message:
        `The Sync run ${runId} stopped as it was writing over records this backup holds, and the ` +
        'org may still be writing them, which would put its values back over the restored ones. ' +
        `Nothing was restored. ${records.join('. ')}`,
      ...unreadJobsOf(overwriting),
    },
  };
}

/** What tells the records of a Sync run's backup changed since the run: see {@link changesSince}. */
export interface ChangesSince {
  /** When the run last wrote, by the org's clock, in epoch milliseconds: what is modified after it changed since. */
  runEnd: number;
  /** Set when the run is no longer kept here: every record reads as changed since. */
  runNotKept: boolean;
  /** What tells the run's own writes from someone's changes. */
  of: { late?: LandedLate['stamps']; wroteOver?: WrittenOverChanges };
  /** Of each object, the records an update of the run wrote after it; empty when none did. */
  landedLate: LandedLate['counts'];
  /** Of each object, those kept for a job of the run not read back; empty when there is none. */
  keptLate: LandedLate['kept'];
  /** What is said of them. */
  notes: readonly string[];
}

/**
 * What a restore holds each record of a Sync run's backup to, unless it is
 * asked to include the changed ones. Restored whole, the backup wrote the
 * values from before the run over a record someone changed since, which
 * removing the run leaves as it is: the same check holds here, against when
 * the run last wrote, and whose a change made before that is.
 */
export async function changesSince(
  { run, late, wroteOver }: SyncRunOfBackup,
  conn: ClockedConnection,
): Promise<ChangesSince> {
  const lastWriteAt = run ? writtenUntil(run) : undefined;
  return {
    runEnd: await runEndOnOrgClock(
      { serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp },
      lastWriteAt,
      aheadAt(run?.clock, lastWriteAt ?? ''),
    ),
    runNotKept: lastWriteAt === undefined,
    of: { ...(late ? { late: late.stamps } : {}), ...(wroteOver ? { wroteOver } : {}) },
    landedLate: late?.counts ?? [],
    keptLate: late?.kept ?? [],
    notes: late?.notes ?? [],
  };
}
