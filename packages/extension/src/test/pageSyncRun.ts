/**
 * A Sync run as the Sync page keeps it in the extension's storage folder: its
 * file in `sync-runs/`, and beside it, in `backups/`, the values it wrote
 * over, one file an object. The list of the backups is in VS Code's own
 * store, which no other process reads: there is none in the folder.
 */

import { join } from 'node:path';
import {
  BackupRecordStore,
  nodeBackupFiles,
  type BackupRecord,
} from '../modules/dataops/BackupRecordStore.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../modules/sync/SyncRunCreations.js';
import { overwriteBackupIdOf } from '../modules/sync/syncOverwrites.js';

/** What the run did, and of which orgs. */
export interface PageSyncRun {
  runId: string;
  configId?: string;
  configName?: string;
  sourceOrgId: string;
  /** The Organization id, as the page names the org of its runs. */
  targetOrgId: string;
  startedAt?: string;
  /** What it created, by object. */
  created?: Readonly<Record<string, readonly string[]>>;
  /** What it wrote over, by object: each record as it was before. */
  before?: Readonly<Record<string, readonly BackupRecord[]>>;
}

/**
 * Write that run under `storage`.
 *
 * @returns The run's file, and the folder its values from before are in.
 */
export async function keepPageSyncRun(
  storage: string,
  run: PageSyncRun,
): Promise<{ file: string; backups: string }> {
  const backup = overwriteBackupIdOf(run.runId);
  const values = new BackupRecordStore(nodeBackupFiles(storage));
  const recorder = nodeSyncRunCreations(storage).recorder({
    runId: run.runId,
    configId: run.configId ?? 'cfg-1',
    configName: run.configName ?? 'Accounts',
    sourceOrgId: run.sourceOrgId,
    targetOrgId: run.targetOrgId,
    startedAt: run.startedAt ?? new Date(Date.now() - 1_000).toISOString(),
  });
  for (const [objectApiName, records] of Object.entries(run.before ?? {})) {
    await values.begin(backup, objectApiName);
    await values.append(backup, objectApiName, records);
    recorder.writing?.(objectApiName, records.length);
    recorder.overwriting?.(
      objectApiName,
      backup,
      records.map((record) => String(record['Id'])),
    );
    recorder.overwrote?.(objectApiName, []);
  }
  for (const [objectApiName, ids] of Object.entries(run.created ?? {})) {
    recorder.note(objectApiName, [...ids]);
  }
  await recorder.end({ status: 'success' });
  return { file: join(storage, SYNC_RUNS_DIR, `${run.runId}.ndjson`), backups: values.directory };
}
