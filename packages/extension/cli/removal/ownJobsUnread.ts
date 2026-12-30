/**
 * The Bulk API jobs a removal, or the undo of an emptying, waits for where
 * the org cannot be asked about them — a job someone else sent, or one every
 * read of fails —: the line that names what settles them, and the settling.
 *
 * Such a job held what the run deleted or wrote over for the seven days the
 * org keeps it: the removal named the job and no way past it, though a person
 * reads in the org's Setup that it has ended.
 */

import type { Connection } from 'jsforce';
import { jsforceBulk } from '../../src/core/engine/jsforceBulk.js';
import {
  ACCEPT_UNREAD_JOB,
  endedJobsWords,
  settleUnreadJobs,
  unreadJobFlags,
} from '../../src/modules/sync/settledJobs.js';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { ownJobsOpen } from '../../src/modules/sync/unansweredCalls.js';
import { ownOptionWords } from '../relayWords.js';

/** What settles the jobs `act` waits for, said on a line of its own; none when it waits for none. */
export function unreadJobsLines(
  { unreadJobs = [] }: { readonly unreadJobs?: readonly string[] },
  act: 'removal' | 'undo' = 'removal',
): string[] {
  if (unreadJobs.length === 0) return [];
  const flags = ownOptionWords(ACCEPT_UNREAD_JOB, act).replace(ACCEPT_UNREAD_JOB, () =>
    unreadJobFlags(unreadJobs),
  );
  return [endedJobsWords(unreadJobs, flags)];
}

/**
 * Take the person's word for the jobs of the run that deleted records or
 * wrote them over, before anything of the run is read: one that created
 * records is settled in the run's file (`readJobs`).
 */
export async function settleOwnJobs(
  run: Pick<SyncRunKept, 'deletesOpen' | 'overwritesOpen' | 'updatesOpen'>,
  accepted: readonly string[] | undefined,
  conn: Connection,
): Promise<void> {
  const own = new Set(ownJobsOpen(run));
  await settleUnreadJobs(
    accepted?.filter((job) => own.has(job)),
    jsforceBulk(conn),
  );
}
