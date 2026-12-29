/**
 * The insert an org's last rewind stopped during, before the next one writes,
 * and with it the calls of the other runs of the org (`runsUnderway`).
 *
 * A rewind makes again, under new Ids, the records the recycle bin no longer
 * gives back, and names each insert in its journal before it goes. Killed
 * during one, or its answer lost, the org may write those records after it
 * was read again: the rewind that took over found none of them, made them
 * itself, and each was there twice. So no rewind writes on a read of the org
 * made within ten minutes of that insert (`callStillRunning`); past them, the
 * read holds what the insert left, which the rewind deletes as any record
 * made since the checkpoint.
 */

import type { CheckpointRefusal, OrgCheckpoint } from '@sandforge/shared';
import { callEndsWords, callLeftMs, endsAt } from '../../core/common/callStillRunning.js';
import {
  CheckpointStoreError,
  latestRewindOf,
  type CheckpointRead,
  type OrgCheckpointStore,
} from './OrgCheckpointStore.js';
import { lastInsertOf } from './rewindCalls.js';
import { unansweredCallsOf } from './rewindJournal.js';
import { runsUnderway, type RunsUnderwayInput } from './runsUnderway.js';

/** What the guard reads. */
export interface RemakingInput extends Omit<RunsUnderwayInput, 'notOf'> {
  /** When the read the rewind acts on began, on the org's clock. */
  readAt: string;
  /** The checkpoints of the org, whose last rewind may be another one's. */
  store: Pick<OrgCheckpointStore, 'checkpointsOf'>;
  takes: RunsUnderwayInput['takes'] & { checkpoint: Pick<OrgCheckpoint, 'checkpointId'> };
}

/** The org's last rewind, when it never went through. */
interface StoppedRewind {
  read: CheckpointRead;
  rewindId: string;
}

/** The folder of the org's last rewind, when it never went through. */
function stoppedRewindOf(reads: readonly CheckpointRead[]): StoppedRewind | undefined {
  const last = latestRewindOf(reads);
  const read = reads.find(({ folder }) => folder.checkpointId === last?.checkpointId);
  if (!last || !read || read.checkpoint?.lastRewind?.endedAt !== undefined) return undefined;
  return { read, rewindId: last.rewindId };
}

/**
 * The refusals of a rewind of the org while an insert of its last one, or a
 * call of another run ({@link runsUnderway}), may have come after the read it
 * acts on, with when to rewind again; none, an empty list, once neither can.
 *
 * The rewind this one takes up holds it for its insert alone: sent again, its
 * other calls write what the checkpoint holds, as this one does.
 */
export async function remakingUnderway(input: RemakingInput): Promise<CheckpointRefusal[]> {
  const stopped = stoppedRewindOf(await input.store.checkpointsOf(input.organizationId));
  if (!stopped) return runsUnderway(input);
  const insert = await insertUnderway(input, stopped);
  const { folder, checkpoint } = stopped.read;
  const takenUp =
    folder.checkpointId === input.takes.checkpoint.checkpointId &&
    checkpoint?.lastRewind?.undoneAt === undefined;
  // Its insert said once, its note says no more.
  const told = takenUp || insert.length > 0 ? { notOf: stopped.rewindId } : {};
  return [...insert, ...(await runsUnderway({ ...input, ...told }))];
}

/** The refusal for the insert of the org's last rewind alone. */
async function insertUnderway(
  input: RemakingInput,
  stopped: StoppedRewind,
): Promise<CheckpointRefusal[]> {
  let left: Awaited<ReturnType<typeof unansweredCallsOf>>;
  try {
    left = await unansweredCallsOf(stopped.read.folder, stopped.rewindId);
  } catch (err: unknown) {
    // Lost or damaged, the journal is said as the rewind opens it.
    if (err instanceof CheckpointStoreError) return [];
    throw err;
  }
  const insert = lastInsertOf(left.calls);
  if (!insert) return [];
  const now = (): number => (input.now?.() ?? new Date()).getTime();
  const before = now();
  const orgNow = Date.parse(await input.org.serverTime());
  const machineNow = now();
  const ahead = left.orgAheadMs ?? orgNow - (before + machineNow) / 2;
  const sentAt = Date.parse(insert.at) + ahead;
  if (callLeftMs(sentAt, Date.parse(input.readAt)) === 0) return [];
  // The read may be older than the insert's end, itself past by now.
  const leftMs = callLeftMs(sentAt, orgNow);
  const retryAt = endsAt(leftMs, machineNow);
  const when =
    leftMs === 0
      ? `may have written after ${input.orgName} was read. Rewind again: it is read again first`
      : `may still be running, ten minutes at most after it went: made again now, they would be ` +
        `there twice. Rewind again from ${callEndsWords(retryAt, leftMs)}`;
  return [
    {
      code: 'RUN_WRITING',
      message:
        `The last rewind of ${input.orgName} stopped during the call that made ${insert.rows} ` +
        `${insert.objectApiName} record(s) again, which Salesforce ${when}. ${input.nothingDone}`,
      ...(leftMs > 0 ? { retryAt } : {}),
    },
  ];
}
