/**
 * Why a resource applied before would write something else now, where nothing
 * else says it: its fingerprint is no longer the one it was applied from.
 *
 * The fingerprint is of what the file says and of what the plan reads for it
 * outside the file: the checkpoint a replay's name resolves to, the records a
 * clone's query chooses. A checkpoint taken since moved it as a change in the
 * file does, and the plan sent its reader to a file nobody had touched.
 */

import { fingerprintOf, type EnvFileResource } from './envFile.js';
import type { ReplayOfRun } from './kinds/replay.js';

/** What it writes changed where the file says it. */
export const CHANGED_IN_FILE = 'what it writes changed in the file since it was applied';

/**
 * The reasons a resource's fingerprint moved, none when it did not.
 *
 * @param applied - The fingerprint it was applied from.
 * @param dependsOn - The fingerprints what it depends on was applied from: a
 *   change of theirs alone is no change of its own.
 * @param replayed - Of a replay resource, the checkpoint its last run
 *   replayed, where its run says it.
 */
export function changedWhys(
  resource: EnvFileResource,
  applied: string,
  dependsOn: Readonly<Record<string, string | undefined>>,
  replayed?: ReplayOfRun,
): string[] {
  if (applied === resource.fingerprint || applied === fingerprintOf(resource, dependsOn)) return [];
  if (resource.kind === 'replay') {
    const { read } = resource.checkpoint;
    if (
      // Named by its id, another checkpoint is the file's own change.
      resource.run.checkpoint.id === undefined &&
      read !== undefined &&
      'checkpointId' in read &&
      replayed !== undefined &&
      replayed.checkpointId !== read.checkpointId
    ) {
      const asBefore = { ...resource, checkpoint: { ...resource.checkpoint, read: replayed } };
      return [
        ...(fingerprintOf(asBefore, dependsOn) === applied ? [] : [CHANGED_IN_FILE]),
        `the checkpoint it names is no longer the one it was applied from: ${read.checkpointId}` +
          `${read.takenAt !== undefined ? `, taken ${read.takenAt}` : ''}, in place of ` +
          replayed.checkpointId,
      ];
    }
  }
  // The state keeps the fingerprint alone, which does not say which of the two it was.
  if (
    resource.kind === 'forge' &&
    (resource.run.records !== undefined ||
      (resource.run.record !== undefined && resource.run.record.id === undefined))
  ) {
    return [
      'what it clones changed since it was applied: in the file, or in what its query chooses ' +
        `in the ${resource.source.role} org`,
    ];
  }
  return [CHANGED_IN_FILE];
}
