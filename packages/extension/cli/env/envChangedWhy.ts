/**
 * Why a resource applied before would write something else now, where nothing
 * else says it: its fingerprint is no longer the one it was applied from.
 *
 * The fingerprint is of what the file says and of what the plan reads for it
 * outside the file: the checkpoint a replay's name resolves to, the org a
 * clone's role reaches, the records its query chooses. A checkpoint taken
 * since moved it as a change in the file does, and so did one no longer kept,
 * or a source that did not answer: the plan sent its reader to a file nobody
 * had touched.
 */

import { fingerprintOf, type EnvFileResource } from './envFile.js';
import type { ReplayOfRun } from './kinds/replay.js';

/** What it writes changed where the file says it. */
export const CHANGED_IN_FILE = 'what it writes changed in the file since it was applied';

/** Whether the plan read what the resource names outside the file, which its fingerprint is of. */
function readOutside(resource: EnvFileResource): boolean {
  const read =
    resource.kind === 'forge'
      ? resource.source.read
      : resource.kind === 'replay'
        ? resource.checkpoint.read
        : {};
  return read !== undefined && !('refusal' in read);
}

/**
 * The reasons a resource's fingerprint moved, none when it did not, nor when
 * what moved it is that the plan could not read what it names outside the
 * file: {@link appliedFrom} then says what is known.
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
  if (resource.kind === 'replay') return replayWhys(resource, applied, dependsOn, replayed);
  if (resource.kind !== 'forge') return [CHANGED_IN_FILE];
  // The state keeps the fingerprint alone, of the source as of the file: it
  // tells nothing of a source not read, nor which of the two it was.
  if (!readOutside(resource)) return [];
  const { role } = resource.source;
  const byQuery =
    resource.run.records !== undefined ||
    (resource.run.record !== undefined && resource.run.record.id === undefined);
  return [
    'what it clones changed since it was applied: in the file, or in ' +
      (byQuery ? `what its query chooses in the ${role} org` : `the org its ${role} role reaches`),
  ];
}

/** Those of a replay: its file, held to the checkpoint its last run replayed, then its checkpoint. */
function replayWhys(
  resource: EnvFileResource & { kind: 'replay' },
  applied: string,
  dependsOn: Readonly<Record<string, string | undefined>>,
  replayed: ReplayOfRun | undefined,
): string[] {
  const { read } = resource.checkpoint;
  const { id } = resource.run.checkpoint;
  if (replayed === undefined) return readOutside(resource) ? [CHANGED_IN_FILE] : [];
  // Named by its id, another checkpoint is the file's own change.
  if (id !== undefined && id !== replayed.checkpointId) return [CHANGED_IN_FILE];
  const asBefore = { ...resource, checkpoint: { ...resource.checkpoint, read: replayed } };
  const inFile = fingerprintOf(asBefore, dependsOn) === applied ? [] : [CHANGED_IN_FILE];
  if (read === undefined || 'refusal' in read) return inFile;
  if (read.checkpointId === replayed.checkpointId) return [CHANGED_IN_FILE];
  return [
    ...inFile,
    `the checkpoint it names is no longer the one it was applied from: ${read.checkpointId}` +
      `${read.takenAt !== undefined ? `, taken ${read.takenAt}` : ''}, in place of ` +
      replayed.checkpointId,
  ];
}

/**
 * What a resource the plan has no reason to run again was applied from: the
 * same file, or, where the plan could not read what it names outside the
 * file, what is known of it.
 */
export function appliedFrom(resource: EnvFileResource, replayed?: ReplayOfRun): string {
  if (readOutside(resource)) return 'applied from the same file';
  if (resource.kind === 'replay' && replayed !== undefined) {
    return `applied from the checkpoint ${replayed.checkpointId}`;
  }
  const [writes, of] =
    resource.kind === 'replay' ? ['replays', 'checkpoint'] : ['clones', 'source'];
  return (
    `applied before; whether what it ${writes} changed since is not known until its ${of} can ` +
    'be read'
  );
}
