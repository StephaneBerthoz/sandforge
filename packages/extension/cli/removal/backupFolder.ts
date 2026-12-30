/**
 * A folder of backups read as it is, whoever keeps it, for the values from
 * before a run: nothing is made in it, and nothing written.
 *
 * Two forms are kept in a folder named `backups`:
 *
 * - the command lines', with their list, `snapshots.json`, and the records in
 *   a `backups` folder of its own;
 * - the extension's, the records in the folder itself. Its list is in VS
 *   Code's own store, which no other process reads: a backup whose files are
 *   there is kept, and until when is not said.
 */

import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import type { BackupTaken } from '../../src/modules/dataops/backupRetention.js';
import {
  BackupRecordStore,
  isRecordFileOf,
  nodeBackupFiles,
} from '../../src/modules/dataops/BackupRecordStore.js';
import type { BackupReader } from '../../src/modules/sync/SyncRunRestore.js';
import { fileConfigStore } from '../fileConfigStore.js';

/** The list the command lines keep of their backups, in the folder of these. */
const LIST = 'snapshots.json';

/** A backup a folder keeps: when it was taken, when that is said, and its records. */
export interface BackupHeld {
  taken: BackupTaken;
  records: BackupReader;
}

/** A folder of backups, read: undefined for a backup it does not hold. */
export type BackupsHeld = (backupId: string) => BackupHeld | undefined;

/** What {@link backupsHeldIn} asks the system, so it can be tested. */
export interface FolderReads {
  stat: (path: string) => { isDirectory: () => boolean; uid: number };
  /** The user the command runs as; absent where the system has none, as on Windows. */
  uid?: () => number;
}

const nodeReads: FolderReads = {
  stat: (path) => statSync(path),
  ...(typeof process.getuid === 'function' ? { uid: () => process.getuid?.() ?? -1 } : {}),
};

/**
 * The backups the folder holds; `absent` when it is not there, and why it
 * could not be read when it is. Another user's is not read: whoever owns it
 * can change the values a removal would write to the org.
 *
 * @throws When the list in it does not read, which names the file and what to do.
 */
export function backupsHeldIn(
  folder: string,
  reads: FolderReads = nodeReads,
): BackupsHeld | 'absent' | { unread: string } {
  let names: readonly string[];
  try {
    const found = reads.stat(folder);
    if (!found.isDirectory()) return { unread: `${folder} is not a folder` };
    const me = reads.uid?.();
    if (me !== undefined && found.uid !== me) {
      return { unread: `${folder} belongs to another user, who can change the values kept there` };
    }
    names = readdirSync(folder);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'absent';
    return { unread: `${folder} could not be read: ${extractErrorMessage(err)}` };
  }
  const list = names.includes(LIST)
    ? fileConfigStore(join(folder, LIST), { readOnly: true })
    : undefined;
  const recordsUnder = (parent: string): BackupReader =>
    new BackupRecordStore({ ...nodeBackupFiles(parent), readOnly: true });
  return (backupId) => {
    const taken = list?.get<BackupTaken>(`backup:${backupId}`);
    if (taken) return { taken, records: recordsUnder(folder) };
    if (!names.some((name) => isRecordFileOf(backupId, name))) return undefined;
    return { taken: {}, records: recordsUnder(dirname(folder)) };
  };
}
