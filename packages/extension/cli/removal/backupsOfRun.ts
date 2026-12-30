import { basename, dirname, join } from 'node:path';
import {
  BACKUP_MAX_AGE_DAYS_DEFAULT,
  putBackKept,
  type PutBackKept,
} from '../../src/modules/dataops/backupRetention.js';
import { withRelationsStillKept } from '../../src/modules/sync/relationsMadeAgain.js';
import {
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunKept,
  type SyncUndeleteObject,
} from '../../src/modules/sync/SyncRunCreations.js';
import type { BackupReader } from '../../src/modules/sync/SyncRunRestore.js';
import { defaultBackupStoreOf, openBackupStore } from '../backupStore.js';
import { homeOfRunFile } from '../homeOfRunFile.js';
import { backupsHeldIn, type BackupHeld, type BackupsHeld } from './backupFolder.js';

/** What the backup store still keeps for the removal of a run, and what the run deleted. */
export interface BackupsOfRun {
  /** Of the records the run wrote over, those its removal gives back. */
  kept: PutBackKept;
  /** What the run deleted, to bring back or to make again with what the store still keeps. */
  bringBack: SyncUndeleteObject[];
  /** The values from before, where they are kept; absent when the removal reads none. */
  backups?: BackupReader;
  /** The folder they are read in, or were looked for in; absent when none was read. */
  folder?: string;
  /** Why they could not be read, and what to do. */
  refused?: string;
}

/** Where the values from before a run are looked for: beside its file first, then in the command's store. */
interface Looked {
  /** What the run's own folder holds; undefined when it was not read. */
  own?: BackupsHeld;
  /** That folder; undefined for a file taken out of the one runs are written in. */
  ownFolder?: string;
  /** Why the run's own folder was not read, and what to do. */
  unread?: string;
  /** What the command's own store holds, when it is there: read for the first backup asked of it. */
  store: BackupsHeld;
}

/** The run's own folder of backups, and the command's, each read as it is. */
function lookedFor(runFile: string | undefined): Looked {
  const storeDir = defaultBackupStoreOf();
  const home = runFile === undefined ? dirname(storeDir) : homeOfRunFile(runFile);
  const ownFolder = home !== undefined ? join(home, 'backups') : undefined;
  if (ownFolder === storeDir) {
    const refused = openBackupStore(storeDir);
    if (refused !== undefined) return { ownFolder, unread: refused, store: () => undefined };
  }
  // Its list may not read, which stops a removal that needs none of its backups.
  let inStore: ReturnType<typeof backupsHeldIn> | undefined;
  const store: BackupsHeld = (backup) => {
    inStore ??= backupsHeldIn(storeDir);
    return typeof inStore === 'function' ? inStore(backup) : undefined;
  };
  if (ownFolder === undefined) {
    return {
      store,
      unread:
        `The values the run wrote over are kept beside the folder of its file, and ${runFile} is ` +
        'not in the one it was written in (sync-runs): give the file where the run wrote it.',
    };
  }
  const own = backupsHeldIn(ownFolder);
  if (typeof own === 'function') return { own, ownFolder, store };
  return {
    store,
    ownFolder,
    unread:
      own === 'absent'
        ? `The values the run wrote over were kept in ${ownFolder}, which is not there. Put ` +
          `${ownFolder} back, beside ${basename(dirname(runFile ?? ''))}, and run the removal ` +
          'again; if they are gone for good, make an empty folder in its place, and the removal ' +
          'counts them as no longer kept.'
        : `The values the run wrote over could not be read: ${own.unread}. Once it can be read, ` +
          'run the removal again.',
  };
}

/**
 * What is still kept of the records a run wrote over, which its removal gives
 * back before anything is deleted: the retention of a store takes a run's
 * backup at its age. It is looked for beside the run's file first — in the
 * extension's storage folder for a run of a page —, then in the command's own
 * store: read in the command's alone, the values of a run of the Sync page
 * were said to be deleted, and its records left holding what it wrote.
 *
 * A backup is said no longer kept only once the run's own folder was read and
 * does not hold it: until then the records stay to be given back, and why is
 * said.
 *
 * @param runFile - The run's file, given or named by its summary; without one
 *   the command's own store is taken for the run's.
 */
export function backupsOfRun(run: SyncRunKept, runFile?: string): BackupsOfRun {
  const back = syncRestorePlan(run);
  const bringBack = syncUndeletePlan(run);
  if (back.length === 0 && !run.relationsKept) return { kept: { kept: [], notKept: 0 }, bringBack };
  const { own, ownFolder, unread, store } = lookedFor(runFile);
  const heldNow = (backup: string): BackupHeld | undefined => own?.(backup) ?? store(backup);
  const named = [
    ...new Set([
      ...back.map(({ backup }) => backup),
      ...(run.relationsKept ? [run.relationsKept.backup] : []),
    ]),
  ];
  if (unread !== undefined && named.some((backup) => !heldNow(backup))) {
    return { kept: { kept: [...back], notKept: 0 }, bringBack, refused: unread };
  }
  const inStore = named.some((backup) => !own?.(backup) && store(backup));
  const metaOf = (backup: string) => heldNow(backup)?.taken;
  return {
    kept: putBackKept(back, metaOf, BACKUP_MAX_AGE_DAYS_DEFAULT),
    bringBack: syncUndeletePlan(withRelationsStillKept(run, metaOf)),
    backups: {
      batches: async (backup, objectApiName, size) =>
        (await heldNow(backup)?.records.batches(backup, objectApiName, size)) ?? null,
    },
    ...(inStore ? { folder: defaultBackupStoreOf() } : ownFolder ? { folder: ownFolder } : {}),
  };
}
