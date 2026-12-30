/**
 * What a restore of the command line reads beside the store it is given, and
 * what it says of a snapshot that store does not list: a backup VS Code keeps
 * in the folder, whose list is in a store of VS Code's own, or a snapshot of
 * another store.
 *
 * The runs of the Sync that kept a backup are read beside that store first.
 * Looked for in the command's journal folder alone, the run of a store given
 * with `--store` was taken for one no longer kept: what changed since it was
 * not told from the rest, nor a job of it the org was still running.
 */

import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isRecordFileOf } from '../src/modules/dataops/BackupRecordStore.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../src/modules/sync/SyncRunCreations.js';
import { fileConfigStore } from './fileConfigStore.js';
import { commandOf, typedWord } from './invocation.js';
import { journalDirOf } from './journalDir.js';

/** The Sync runs kept beside a store of snapshots, then those of the command line's own folder. */
export function syncRunsOfStore(storeDir: string): Pick<SyncRunCreations, 'get'> {
  const beside = nodeSyncRunCreations(dirname(resolve(storeDir)));
  const own = nodeSyncRunCreations(journalDirOf());
  return { get: async (runId) => (await beside.get(runId)) ?? (await own.get(runId)) };
}

/**
 * Whether VS Code keeps that backup in the folder, or in the `backups` folder
 * of it: its files are there, and no list of snapshots a command keeps beside
 * its own. The list a command makes as it opens a folder names none.
 */
function keptByVsCode(storeDir: string, id: string): boolean {
  return [storeDir, join(storeDir, 'backups')].some((folder) => {
    try {
      if (!readdirSync(folder).some((name) => isRecordFileOf(id, name))) return false;
      const list = join(dirname(resolve(folder)), 'snapshots.json');
      return fileConfigStore(list, { readOnly: true }).getKeysByPrefix('backup:').length === 0;
    } catch {
      return false;
    }
  });
}

/** Why a masking whose values VS Code keeps is not verified from a command, and where it is. */
export function verifiedOnThePageWords(storeDir: string, id: string): string | undefined {
  if (!keptByVsCode(storeDir, id)) return undefined;
  return (
    `VS Code keeps the backup "${id}" of ${storeDir}, and its list where no command reads it: ` +
    'verify it from the Backups tab of DataOps, in VS Code. Nothing was read of the org.'
  );
}

/** Where a snapshot the store does not list may be, and what to do: the end of the line that says so. */
export function snapshotElsewhereWords(storeDir: string, id: string, org: string): string {
  if (keptByVsCode(storeDir, id)) {
    return (
      'VS Code keeps this backup there, and its list where no command reads it: restore it from ' +
      'the Backups tab of DataOps, in VS Code. Nothing was written.'
    );
  }
  return (
    `"${commandOf('backup')} --list --org ${org} --store ${typedWord(storeDir)}" names those it ` +
    'keeps; a snapshot taken with another --store, or with SANDFORGE_JOURNAL_DIR set otherwise, ' +
    'is restored with that --store. Nothing was written.'
  );
}
