/**
 * What stops a replay once its checkpoint is read, converted and compared
 * with the other org, nothing of it written yet: what DataOps masked or
 * erased since (`replayPredates.ts`), and, of a replay that masks, the
 * objects neither the checkpoint nor the other org says the classification
 * of. A preview says them; a load goes no further.
 */

import type {
  CheckpointReplayChangedSince,
  CheckpointReplayRefusal,
  FrozenReplayInfo,
  FrozenReplayRequest,
} from '@sandforge/shared';
import { CLASSIFICATION_UNREAD } from '../../core/precheck/unreadClassification.js';
import {
  replayChangedSince,
  type ReplayPredatesInput,
} from '../../modules/checkpoint/replay/replayPredates.js';
import { GUARD_REFUSAL, type InfraServices } from './HandlerTypes.js';
import { unreadClassificationStop } from './unreadClassificationStop.js';

/** What a replay read of what stops it, kept beside what it converted. */
export interface ReplayStops {
  /** What DataOps masked or erased since that it sets up again; none read of a verification. */
  changedSince?: CheckpointReplayChangedSince;
  /** The refusal its load would meet for a classification no one gives, of a preview nobody would be asked of. */
  classificationRefused?: CheckpointReplayRefusal;
}

/** Why a load goes no further: a refusal, or the question said no to. */
export interface ReplayStopped extends Pick<CheckpointReplayRefusal, 'message' | 'params'> {
  code: CheckpointReplayRefusal['code'] | typeof GUARD_REFUSAL.declined;
}

/**
 * What stops a load of the replay; undefined when it goes on, and of a
 * preview, which finds it on `replay` and says it.
 *
 * @param replay - Where what is read is kept, for the preview and the report.
 * @param input - The replay read whole, as {@link replayChangedSince} takes it.
 * @param accepted - The request: what it accepts, a classification by its object's name.
 * @param window - What asks to go on without a classification, in the panel:
 *   a load asks there, so its preview refuses nothing for it.
 */
export async function replayStopOf(
  replay: ReplayStops,
  input: Omit<ReplayPredatesInput, 'accepted'>,
  accepted: FrozenReplayRequest,
  reads: 'load' | 'preview',
  window: Pick<InfraServices, 'confirmUnreadClassification'> | undefined,
): Promise<ReplayStopped | undefined> {
  replay.changedSince ??= await replayChangedSince({ ...input, accepted });
  if (reads === 'load' && replay.changedSince?.refusal) return replay.changedSince.refusal;
  if (reads === 'preview' && window?.confirmUnreadClassification !== undefined) return undefined;

  const org = input.target.name;
  const unread = unreadOf(input.converted.conversion.summary.masked.classification);
  const stop = await unreadClassificationStop(
    { act: 'replay', org, unread },
    accepted.acceptUnreadClassification,
    window,
  );
  if (stop === undefined) return undefined;
  const { code, message } = stop;
  const refusal = { message, params: { target: org, objects: stop.unread.join(', ') } };
  if (reads === 'load') return { code, ...refusal };
  if (code === CLASSIFICATION_UNREAD) replay.classificationRefused = { code, ...refusal };
  return undefined;
}

/** The objects of a replay that masks whose classification no one gave, with why. */
function unreadOf(
  read: FrozenReplayInfo['summary']['masked']['classification'],
): Array<{ objectApiName: string; message: string }> {
  return (read?.detectorOnly ?? []).map(({ object, reason }) => ({
    objectApiName: object,
    message: reason,
  }));
}
