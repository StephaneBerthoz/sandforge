/**
 * The lock that keeps two runs of one saved configuration into one org apart.
 *
 * A run leaves as they are the records an earlier run of its configuration
 * copied, by the pairs that run kept (`SyncIdMap`), and is refused when one
 * stopped part way (`earlierRunOpen`). Neither sees a run still going: a
 * schedule falling due while the same configuration ran from the page, a
 * second window of VS Code, or two jobs of a pipeline sharing one `--store`
 * read the same pairs, created the same new records twice in the target, and
 * both said success.
 *
 * Kept beside the pairs, in the folder the two runs share by that very fact:
 * runs that keep their pairs in two stores, the panel's and a command line's,
 * copy twice even one after the other, which no lock would change. Taken by a
 * run that creates records alone, and before it reads the pairs: one that
 * inserts, or upserts matched on fields, whose runs both read the target by
 * the key before either creates what it did not find.
 *
 * Made on the checkpoint store's link-file mechanism (`linkedLock.ts`): the
 * file names the process that holds it, and a lock whose process is gone, or
 * taken longer ago than a day, is taken over. A folder no lock can be made in
 * stops no run: the run goes, and says it is not kept apart.
 */

import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as z from 'zod';
import {
  syncMatchKeyOf,
  type SyncConfig,
  type SyncObjectConfig,
  type SyncRunGoingOn,
} from '@sandforge/shared';
import {
  linkedLockKind,
  lockHolderShape,
  type LinkedLockOptions,
} from '../checkpoint/linkedLock.js';
import { SYNC_LINKS_DIR } from './SyncIdMap.js';

/** The code a run is refused with while another run of its configuration goes on. */
export const SYNC_ALREADY_RUNNING = 'SYNC_ALREADY_RUNNING';

/** Where a run of a configuration runs: the editor, or the command line. */
export type SyncRunPlace = 'editor' | 'commandLine';

/** A configuration's run lock, as it is written and read back. */
const runLockSchema = z.object({
  ...lockHolderShape,
  ranFrom: z.enum(['editor', 'commandLine']),
});

/** Who holds a configuration's run lock, as a refusal names them. */
export type SyncRunLockHolder = Omit<z.infer<typeof runLockSchema>, 'version' | 'token'>;

/** What taking the lock came to: held until let go, or why the run does not start. */
export type SyncRunLockOutcome = { release: () => void } | { refusal: string };

/** The lock of a configuration's runs. */
export interface SyncRunLock {
  /** Takes the lock of a run of `config`; undefined for one that keeps no pairs to share. */
  (config: SyncConfig): SyncRunLockOutcome | undefined;
  /**
   * The run of `config` that holds it now, taking nothing: what a simulation,
   * which writes nothing, says beside its counts. Undefined when none does, or
   * when the lock cannot be read.
   */
  goingOn?(config: SyncConfig): SyncRunGoingOn | undefined;
}

/** What {@link syncRunLockIn} takes its locks with. */
export interface SyncRunLockPlace {
  /** The directory the pairs' own directory is in. */
  storagePath: string;
  ranFrom: SyncRunPlace;
  /** The target: its Organization Id once the org said it, the name the run gives it otherwise. */
  target: string;
  /** Whether a configuration is saved under that id: one that is not keeps no pairs. */
  isSaved: (configId: string) => boolean;
  /** Told when no lock could be made, with the line that says so. */
  log: (line: string) => void;
  /** The process that takes it and what tells a holder alive from gone: tests set them. */
  options?: LinkedLockOptions;
}

const RUN_LOCKS = linkedLockKind((content) => {
  const parsed = runLockSchema.safeParse(content);
  return parsed.success ? parsed.data : undefined;
});

/**
 * Where the lock of a configuration's runs into `target` is, beside its
 * pairs. Named by a digest: an id comes from a file anybody can write, and is
 * never used as a path.
 */
export function syncRunLockFileOf(storagePath: string, configId: string, target: string): string {
  const digest = createHash('sha256').update(`${configId}\n${target}`).digest('hex').slice(0, 32);
  return path.join(storagePath, SYNC_LINKS_DIR, `run-${digest}.lock`);
}

/** Where the run that holds the lock runs, as a sentence says it. */
const placeOf = (from: SyncRunPlace): string =>
  from === 'editor' ? 'in VS Code' : 'from the command line';

/** What cancels the run that holds the lock, from where it runs. */
const cancelOf = (from: SyncRunPlace): string =>
  from === 'editor' ? 'in Live Operations on the Monitor page' : 'with Ctrl+C where it runs';

/** Why a run does not start: another run of its configuration into the org goes on. */
export function syncRunningRefusal(holder: SyncRunLockHolder, configName: string): string {
  return (
    `"${configName}" is already running into this org: a run ${placeOf(holder.ranFrom)} started ` +
    `at ${holder.acquiredAt} (process ${holder.pid} on ${holder.host}) has not ended, and both ` +
    'would create the same records. Nothing was written. Run this one again once that ' +
    `run ends, or cancel that run first: ${cancelOf(holder.ranFrom)}.`
  );
}

/**
 * What a dry run says a run started now would be refused for, while another
 * run of its configuration goes on: the code of that refusal, and what lets
 * the run go. A dry run said the other run and that "a real run would go".
 */
export function runGoingOnRefusal(running: SyncRunGoingOn): { code: string; message: string } {
  return {
    code: SYNC_ALREADY_RUNNING,
    message:
      `A run of this configuration into this org, started at ${running.startedAt} ` +
      `${placeOf(running.from)}, has not ended, and both would create the same records. Run ` +
      `this one once that run ends, or cancel that run first: ${cancelOf(running.from)}.`,
  };
}

/** What a dry run says of another run of its configuration going on (`SyncRunLock.goingOn`). */
export function runGoingOnLine(running: SyncRunGoingOn): string {
  return (
    `another run of this configuration into this org is going on, started at ` +
    `${running.startedAt} ${placeOf(running.from)}: ` +
    'the counts below are what the target held as they were read, before that run ends'
  );
}

/**
 * Whether two runs of `object` would both create the records it creates: an
 * upsert on an External ID is matched by the org as each row is written.
 */
function createsAsItRead(object: SyncObjectConfig): boolean {
  return (
    object.operation === 'insert' ||
    (object.operation === 'upsert' && syncMatchKeyOf(object) !== undefined)
  );
}

/** What keeps the runs of the saved configurations of one store apart: see the module's comment. */
export function syncRunLockIn(place: SyncRunLockPlace): SyncRunLock {
  const keepsApart = (config: SyncConfig): boolean =>
    config.objects.some(createsAsItRead) && place.isSaved(config.id);
  const take = (config: SyncConfig): SyncRunLockOutcome | undefined => {
    if (!keepsApart(config)) return undefined;
    try {
      const taken = RUN_LOCKS.acquire(
        syncRunLockFileOf(place.storagePath, config.id, place.target),
        (head) => ({ ...head, ranFrom: place.ranFrom }),
        place.options,
      );
      return 'busy' in taken
        ? { refusal: syncRunningRefusal(taken.busy, config.name) }
        : { release: taken.lock.release };
    } catch (err: unknown) {
      place.log(
        `No lock could be made for the runs of "${config.name}" in ` +
          `${path.join(place.storagePath, SYNC_LINKS_DIR)} ` +
          `(${err instanceof Error ? err.message : String(err)}): the run goes on, and nothing ` +
          'stops another run of it started before this one ends from creating the same records.',
      );
      return undefined;
    }
  };
  const goingOn = (config: SyncConfig): SyncRunGoingOn | undefined => {
    if (!keepsApart(config)) return undefined;
    try {
      const holder = RUN_LOCKS.holder(
        syncRunLockFileOf(place.storagePath, config.id, place.target),
        place.options,
      );
      return holder && { startedAt: holder.acquiredAt, from: holder.ranFrom };
    } catch {
      return undefined;
    }
  };
  return Object.assign(take, { goingOn });
}
