import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupRecordStore, nodeBackupFiles } from '../../src/modules/dataops/BackupRecordStore.js';
import { fakeId } from '../../src/test/sampleSource.js';
import { fileConfigStore } from '../fileConfigStore.js';
import { backupsHeldIn, type BackupsHeld } from './backupFolder.js';

const BACKUP = 'sync-before-run-1';
const HELD = { Id: fakeId('001', 1), Name: 'Before' };

let home: string;
let folder: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sandforge-backup-folder-'));
  folder = join(home, 'backups');
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const read = (): BackupsHeld => {
  const held = backupsHeldIn(folder);
  if (typeof held !== 'function') throw new Error(`not read: ${JSON.stringify(held)}`);
  return held;
};
const recordsOf = async (held: BackupsHeld): Promise<unknown[]> => {
  const all: unknown[] = [];
  const batches = await held(BACKUP)?.records.batches(BACKUP, 'Account', 200);
  for await (const batch of batches ?? []) all.push(...batch);
  return all;
};
const keep = async (under: string): Promise<void> => {
  const store = new BackupRecordStore(nodeBackupFiles(under));
  await store.begin(BACKUP, 'Account');
  await store.append(BACKUP, 'Account', [HELD]);
};

describe('a folder of backups, read for the values from before a run', () => {
  it('holds a backup of the command lines by its list, which says when it was taken', async () => {
    await keep(folder);
    const timestamp = '2026-10-14T08:00:00.000Z';
    fileConfigStore(join(folder, 'snapshots.json')).set(`backup:${BACKUP}`, { timestamp });

    expect(read()(BACKUP)?.taken).toEqual({ timestamp });
    await expect(recordsOf(read())).resolves.toEqual([HELD]);
    expect(read()('sync-before-run-2')).toBeUndefined();
  });

  it('holds a backup of the extension by its files, with no list, and writes nothing there', async () => {
    await keep(home);
    const before = readdirSync(folder);

    expect(read()(BACKUP)?.taken).toEqual({});
    await expect(recordsOf(read())).resolves.toEqual([HELD]);
    // One whose id begins as another's is not that other.
    expect(read()('sync-before-run')).toBeUndefined();
    expect(readdirSync(folder)).toEqual(before);
  });

  it('is said absent, not empty, when it is not there', () => {
    expect(backupsHeldIn(folder)).toBe('absent');
  });

  it("is not read when it is no folder, or is not the owner's of the command", () => {
    writeFileSync(folder, 'a file');
    expect(backupsHeldIn(folder)).toEqual({ unread: `${folder} is not a folder` });

    rmSync(folder);
    mkdirSync(folder);
    const theirs = { stat: () => ({ isDirectory: () => true, uid: 1 }), uid: () => 2 };
    expect(backupsHeldIn(folder, theirs)).toEqual({
      unread: `${folder} belongs to another user, who can change the values kept there`,
    });
  });
});
