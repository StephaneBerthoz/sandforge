/**
 * What the target runs as a load a preview describes would write, and the
 * mute the load would take, planned with nothing assigned: read at most once
 * for all the preview says of it — the validation rules the mute lifts, what
 * still fires, its emails and its requests.
 */

import type {
  ForgeAutomationWrite,
  ForgeRemovalSteps,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { removalStepsWrites } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { RunMute } from '../forge/AutomationMuteLease.js';

/** The writes of a run, object by object. */
type Writes = (objectApiName: string, write: ForgeAutomationWrite) => boolean;

/** What the target runs as the load would write, and the mute it asked for. */
export interface LoadPreviewRuns {
  /** What a reload's purge would delete first. */
  purge?: ForgeRemovalSteps;
  /** The writes the load would make, those of its purge with them. */
  writes: Writes;
  read: ForgeTargetAutomation | { unread: string };
  /** Absent when it was not asked for, or would be refused. */
  mute?: RunMute;
}

/** How {@link loadPreviewRuns} reads the target. */
export interface LoadPreviewRunsDeps {
  /** The objects of the dataset. */
  objects: readonly string[];
  /** The writes of the load itself. */
  writes: Writes;
  /** What a reload's purge would delete; absent for a load that purges nothing. */
  purge?: () => Promise<ForgeRemovalSteps>;
  /** What the target runs on the objects named. */
  read: (objects: string[]) => Promise<ForgeTargetAutomation>;
  /** Plan the mute from that read, for these writes; absent when it was not asked for. */
  mute?: (read: LoadPreviewRuns['read'], writes: Writes) => Promise<RunMute>;
}

/** Read it the first time it is asked, on what the load would insert and its purge delete. */
export function loadPreviewRuns(deps: LoadPreviewRunsDeps): () => Promise<LoadPreviewRuns> {
  const readRuns = async (): Promise<LoadPreviewRuns> => {
    const purge = await deps.purge?.();
    const purgeWrites = purge ? removalStepsWrites(purge) : undefined;
    const writes: Writes = (object, write) =>
      deps.writes(object, write) || purgeWrites?.(object, write) === true;
    const read = await deps
      .read([...new Set([...deps.objects, ...(purge?.delete ?? [])])])
      .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
    const mute = await deps.mute?.(read, writes).catch(() => undefined);
    return { ...(purge ? { purge } : {}), writes, read, ...(mute ? { mute } : {}) };
  };
  let runs: Promise<LoadPreviewRuns> | undefined;
  return () => (runs ??= readRuns());
}
