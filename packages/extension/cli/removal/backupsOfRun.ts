import { join } from 'node:path';
import {
  BACKUP_MAX_AGE_DAYS_DEFAULT,
  putBackKept,
  type BackupTaken,
  type PutBackKept,
} from '../../src/modules/dataops/backupRetention.js';
import { BackupRecordStore, nodeBackupFiles } from '../../src/modules/dataops/BackupRecordStore.js';
import { withRelationsStillKept } from '../../src/modules/sync/relationsMadeAgain.js';
import {
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunKept,
  type SyncUndeleteObject,
} from '../../src/modules/sync/SyncRunCreations.js';
import { defaultBackupStoreOf, openBackupStore } from '../backupStore.js';
import { fileConfigStore } from '../fileConfigStore.js';

/** What the backup store still keeps for the removal of a run, and what the run deleted. */
export interface BackupsOfRun {
  /** Of the records the run wrote over, those its removal gives back. */
  kept: PutBackKept;
  /** What the run deleted, to bring back or to make again with what the store still keeps. */
  bringBack: SyncUndeleteObject[];
  /** The store, opened; absent when the removal reads nothing from it. */
  backups?: BackupRecordStore;
  /** Why the store could not be opened. */
  refused?: string;
}

/**
 * What the backup store still keeps of the records a run wrote over, which
 * its removal gives back before anything is deleted: the retention of
 * sandforge-backup takes a run's at its age. The store opened, or why it
 * could not be.
 */
export function backupsOfRun(run: SyncRunKept): BackupsOfRun {
  const back = syncRestorePlan(run);
  const bringBack = syncUndeletePlan(run);
  if (back.length === 0 && !run.relationsKept) return { kept: { kept: [], notKept: 0 }, bringBack };
  const backupDir = defaultBackupStoreOf();
  const refused = openBackupStore(backupDir);
  if (refused !== undefined) return { kept: { kept: [...back], notKept: 0 }, bringBack, refused };
  const listed = fileConfigStore(join(backupDir, 'snapshots.json'));
  const metaOf = (backup: string): BackupTaken | undefined =>
    listed.get<BackupTaken>(`backup:${backup}`);
  return {
    kept: putBackKept(back, metaOf, BACKUP_MAX_AGE_DAYS_DEFAULT),
    bringBack: syncUndeletePlan(withRelationsStillKept(run, metaOf)),
    backups: new BackupRecordStore(nodeBackupFiles(backupDir)),
  };
}
