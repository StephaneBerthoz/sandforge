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

import { ANONYMIZATION_ENV } from '@sandforge/shared';
import {
  EVERYTHING_KEY,
  REPLAY_EVERYTHING_KEY,
  askerWords,
  forgeOtherModes,
  replayOtherModes,
  type ModeOfRun,
} from './envEverything.js';
import { fingerprintOf, type EnvFileResource } from './envFile.js';
import { modeNow, type RunModes } from './envModeLeft.js';
import { canonicalJson, sha256 } from './kinds/common.js';
import type { ReplayOfRun } from './kinds/replay.js';
import { objectsGivenTwice, seedWritten } from './kinds/seed.js';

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
 * That the mode alone changed since the resource was applied, or undefined:
 * the run it goes in now, in another mode, is the one it was applied from.
 * The mode is asked outside the file too: a variable set, or no longer, sent
 * its reader to a file nobody had touched.
 */
function modeWhy(
  resource: EnvFileResource & { kind: 'forge' | 'replay' },
  applied: string,
  dependsOn: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const was = (
    resource.kind === 'forge'
      ? forgeOtherModes(resource.run, resource.written).map(({ run, mode }) => ({
          mode,
          fingerprint: fingerprintOf({ ...resource, run }, dependsOn),
        }))
      : replayOtherModes(resource.run).map(({ run, mode }) => ({
          mode,
          fingerprint: fingerprintOf({ ...resource, run }, dependsOn),
        }))
  ).find(({ fingerprint }) => fingerprint === applied);
  return was === undefined ? undefined : modeWords(resource, was.mode);
}

/** The mode a resource was applied in, and what has it go in another now. */
function modeWords(
  resource: EnvFileResource & { kind: 'forge' | 'replay' },
  was: ModeOfRun,
): string {
  const ownKey = resource.kind === 'forge' ? EVERYTHING_KEY : REPLAY_EVERYTHING_KEY;
  if (was === 'everything') {
    return (
      'it was applied in the mode everything, which nothing asks of it now: set ' +
      `${ANONYMIZATION_ENV}=everything again, or give it ${ownKey}, to keep it so`
    );
  }
  const before = was === 'none' ? 'with personal data written as read' : 'in the mode standard';
  const by = resource.everything;
  return (
    `it was applied ${before}, and goes in the mode everything now` +
    (by !== undefined && by !== 'none' ? `, as ${askerWords(by, ownKey)}` : '')
  );
}

/**
 * That a resource goes in the mode everything now and its last run did not,
 * or the other way round, by the mode that run says it went in: said where
 * no fingerprint tells it, as once a destroy took it back, or once the file
 * changed otherwise too. Nothing of a move between the two lower modes, which
 * the file alone makes.
 *
 * @param modes - The mode each of its runs went in, by its rank.
 */
export function modeMovedWhy(
  resource: EnvFileResource,
  modes: RunModes | undefined,
): string | undefined {
  if (resource.kind !== 'forge' && resource.kind !== 'replay') return undefined;
  const last = Math.max(0, ...(modes?.keys() ?? []));
  const was = modes?.get(last);
  const now = modeNow(resource);
  if (was === undefined || was === now) return undefined;
  return was === 'everything' || now === 'everything' ? modeWords(resource, was) : undefined;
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
  if (resource.kind === 'seed') return [seedWhy(resource, applied, dependsOn)];
  if (resource.kind !== 'forge') return [CHANGED_IN_FILE];
  // The state keeps the fingerprint alone, of the source as of the file: it
  // tells nothing of a source not read, nor which of the two it was.
  if (!readOutside(resource)) return [];
  const mode = modeWhy(resource, applied, dependsOn);
  if (mode !== undefined) return [mode];
  const { role } = resource.source;
  const byQuery =
    resource.run.records !== undefined ||
    (resource.run.record !== undefined && resource.run.record.id === undefined);
  return [
    'what it clones changed since it was applied: in the file, or in ' +
      (byQuery ? `what its query chooses in the ${role} org` : `the org its ${role} role reaches`),
  ];
}

/**
 * That of a seed: its file, unless all that moved is that each entry of an
 * object given twice is now written, which sent its reader to a file nobody
 * had touched.
 */
function seedWhy(
  resource: EnvFileResource & { kind: 'seed' },
  applied: string,
  dependsOn: Readonly<Record<string, string | undefined>>,
): string {
  const { everyEntry, ...lastEntry } = seedWritten(resource.run);
  if (everyEntry === undefined || sha256(canonicalJson({ ...lastEntry, dependsOn })) !== applied) {
    return CHANGED_IN_FILE;
  }
  const given = objectsGivenTwice(resource.run).join(', ');
  return `only the last entry of ${given} was written when it was applied: each is written now`;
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
  const why = (of: typeof resource): string => modeWhy(of, applied, dependsOn) ?? CHANGED_IN_FILE;
  if (replayed === undefined) return readOutside(resource) ? [why(resource)] : [];
  // Named by its id, another checkpoint is the file's own change.
  if (id !== undefined && id !== replayed.checkpointId) return [CHANGED_IN_FILE];
  const asBefore = { ...resource, checkpoint: { ...resource.checkpoint, read: replayed } };
  const inFile = fingerprintOf(asBefore, dependsOn) === applied ? [] : [why(asBefore)];
  if (read === undefined || 'refusal' in read) return inFile;
  if (read.checkpointId === replayed.checkpointId) return [why(resource)];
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
