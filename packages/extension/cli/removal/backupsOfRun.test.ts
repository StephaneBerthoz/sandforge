import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { fakeId } from '../../src/test/sampleSource.js';
import { fileConfigStore } from '../fileConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../src/modules/dataops/BackupRecordStore.js';
import { backupsOfRun } from './backupsOfRun.js';

const RELATIONS = 'AccountContactRelation';
const BACKUP = 'sync-before-1';
const [OVER, GONE, RELATION] = [fakeId('001', 1), fakeId('001', 2), fakeId('07k', 1)];

const RUN: SyncRunKept = {
  runId: 'run-1',
  configId: 'cfg',
  configName: 'Accounts',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  startedAt: '2026-10-14T08:00:00.000Z',
  created: [],
  deleted: [
    { objectApiName: 'Account', ids: [GONE] },
    { objectApiName: RELATIONS, ids: [RELATION] },
  ],
  notComingBack: [{ objectApiName: RELATIONS, ids: [RELATION] }],
};
/** The same run, having written over an account and kept what the relation it deleted holds. */
const KEPT: SyncRunKept = {
  ...RUN,
  overwritten: [{ backup: BACKUP, objectApiName: 'Account', ids: [OVER] }],
  relationsKept: { backup: BACKUP, ids: [RELATION] },
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-backups-of-run-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** Note a backup in the store, as the run that took it did. */
function taken(): void {
  mkdirSync(join(dir, 'backups'), { recursive: true, mode: 0o700 });
  const listed = fileConfigStore(join(dir, 'backups', 'snapshots.json'));
  listed.set(`backup:${BACKUP}`, { timestamp: new Date().toISOString() });
}

/** How many relations a removal makes again, of what the run deleted. */
const madeAgain = (run: SyncRunKept): number | undefined =>
  backupsOfRun(run).bringBack.find(({ objectApiName }) => objectApiName === RELATIONS)?.madeAgain;

describe('what the backup store still keeps for the removal of a run', () => {
  it('opens no store for a run that wrote over nothing and kept no relation', () => {
    const read = backupsOfRun(RUN);

    expect(read).toEqual({ kept: { kept: [], notKept: 0 }, bringBack: read.bringBack });
    expect(read.bringBack.map(({ objectApiName }) => objectApiName).sort()).toEqual([
      'Account',
      RELATIONS,
    ]);
  });

  it('gives back what the run wrote over, and makes its relations again, while the backup is there', () => {
    taken();

    const read = backupsOfRun(KEPT);

    expect(read.kept).toMatchObject({ notKept: 0 });
    expect(read.kept.kept).toHaveLength(1);
    expect(read.backups).toBeDefined();
    expect(madeAgain(KEPT)).toBe(1);
  });

  it('counts out of both what a backup deleted since held', () => {
    expect(backupsOfRun(KEPT).kept).toMatchObject({ kept: [], notKept: 1 });
    expect(madeAgain(KEPT)).toBeUndefined();
  });

  it('says why the store could not be opened, and leaves all to give back', () => {
    writeFileSync(join(dir, 'backups'), 'a file where the folder goes');

    const read = backupsOfRun(KEPT);

    expect(read.refused).toEqual(expect.any(String));
    expect(read.kept.kept).toHaveLength(1);
    expect(read.backups).toBeUndefined();
  });

  it("reads the folder beside the run's file first, then the command's own store", async () => {
    const home = join(dir, 'elsewhere');
    const file = join(home, 'sync-runs', 'run-1.ndjson');
    mkdirSync(join(home, 'backups'), { recursive: true });
    taken();

    // The run's own folder does not hold it, and the command's does.
    expect(backupsOfRun(KEPT, file)).toMatchObject({
      folder: join(dir, 'backups'),
      kept: { notKept: 0 },
    });

    const store = new BackupRecordStore(nodeBackupFiles(home));
    await store.begin(BACKUP, 'Account');
    expect(backupsOfRun(KEPT, file)).toMatchObject({
      folder: join(home, 'backups'),
      kept: { notKept: 0 },
    });
  });

  it("gives back from the command's store when the run's own folder is not there", () => {
    taken();

    const read = backupsOfRun(KEPT, join(dir, 'elsewhere', 'sync-runs', 'run-1.ndjson'));

    expect(read.refused).toBeUndefined();
    expect(read.kept).toMatchObject({ notKept: 0 });
    expect(read.folder).toBe(join(dir, 'backups'));
  });

  it("says no value is lost while the run's own folder is not read, and leaves all to give back", () => {
    const read = backupsOfRun(KEPT, join(dir, 'elsewhere', 'sync-runs', 'run-1.ndjson'));

    expect(read.refused).toContain(join(dir, 'elsewhere', 'backups'));
    expect(read.kept).toMatchObject({ notKept: 0 });
    expect(read.kept.kept).toHaveLength(1);
    expect(read.backups).toBeUndefined();
  });
});
