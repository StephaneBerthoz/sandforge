/**
 * The folder the saved configuration of a Sync run is kept in, as the line
 * that undoes the run names it (`sandforge sync --remove --store`), for
 * the configuration to be told what the removal deleted: without it, the line
 * leaves in that store the links of the records it deletes. One reading for
 * every line that names the removal of a run.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { savedConfigurationOf, type SyncRunKept } from './SyncRunCreations.js';

/** The saved configurations of a folder, read once however many runs name it. */
export type Configurations = (dir: string) => Promise<SyncConfigStore | undefined>;

/**
 * The saved configurations of the folders Sync runs name
 * (`SyncRunKept.configStore`), each folder read once. One that does not read
 * holds none, and is said to `onUnread`, one that is not there included.
 */
export function configurationsRead(
  onUnread: (dir: string, err: unknown) => void = () => undefined,
): Configurations {
  const read = new Map<string, Promise<SyncConfigStore | undefined>>();
  return (dir) => {
    const kept =
      read.get(dir) ??
      configurationsOf(dir).catch((err: unknown) => {
        onUnread(dir, err);
        return undefined;
      });
    read.set(dir, kept);
    return kept;
  };
}

/**
 * The saved configurations `dir` holds, read as a run's removal reads them
 * before it reaches any org (`sandforge sync --remove --store`), and never
 * written. Given on the line once moved or deleted, the folder refused the
 * removal, exit 2, the run's records left in the org; the line without it
 * undoes the run, and says the store was not told, as of a run whose
 * file names no folder.
 */
async function configurationsOf(dir: string): Promise<SyncConfigStore> {
  const entries: unknown = JSON.parse(await readFile(join(dir, 'configStore.json'), 'utf8'));
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('Not the saved configurations of a folder.');
  }
  const held = entries as Record<string, ConfigEntry>;
  const store = new ConfigStore({
    getData: () => held,
    setData: () => {
      throw new Error('The saved configurations a run names are read here, and never written.');
    },
  });
  return new SyncConfigStore(store);
}

/**
 * What the line of a Sync run's removal gives as `--store`: the folder the
 * run's file names, while it still holds the run's configuration. `untold`
 * for a run whose file names none, or whose folder is gone or does not read:
 * the line is told to add the one it is kept in now. Neither for a run of no
 * saved configuration, or of one its folder no longer holds: nothing is left
 * to tell.
 */
export async function configStoreToTell(
  run: Pick<SyncRunKept, 'configId' | 'configStore'>,
  configurations: Configurations,
): Promise<{ store?: string; untold?: true }> {
  if (savedConfigurationOf(run) === undefined) return {};
  const saved = run.configStore !== undefined ? await configurations(run.configStore) : undefined;
  if (run.configStore === undefined || saved === undefined) return { untold: true };
  return saved.isSaved(run.configId) ? { store: run.configStore } : {};
}

/** What a line that could name no folder is told to add, after the option and its folder. */
export const STORE_TO_NAME =
  'naming the folder its saved configuration is kept in now, for the configuration to be told ' +
  'what the removal deleted';
