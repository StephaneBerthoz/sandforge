import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goneWords, recordsGoneOf, slicesGoneOf } from './recordsGone.js';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import type { BackupSet } from '../src/modules/dataops/slices/backupSet.js';
import { InMemoryConfigStoreBackend } from '../src/test/InMemoryConfigStoreBackend.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-records-gone-'));
  mkdirSync(join(dir, 'backups'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A list of snapshots, each of two objects with records and one without. */
function listOf(...ids: string[]): ConfigStore {
  const list = new ConfigStore(new InMemoryConfigStoreBackend());
  list.initialize();
  for (const id of ids) {
    list.set(`backup:${id}`, {
      operationId: id,
      objects: [
        { objectApiName: 'Account', recordCount: 1 },
        { objectApiName: 'Contact', recordCount: 2 },
        { objectApiName: 'Lead', recordCount: 0 },
      ],
    });
  }
  return list;
}

const filesOf = (storagePath: string): BackupRecordStore =>
  new BackupRecordStore(nodeBackupFiles(storagePath));
const keep = (...names: string[]): void => {
  for (const name of names) writeFileSync(join(dir, 'backups', name), '');
};

describe('recordsGoneOf', () => {
  it('names the objects a snapshot held records of and has no file of, in one form or the other, and whether any is left', async () => {
    keep('whole__Account.ndjson', 'whole__Contact.ndjson');
    keep('older__Account.json', 'older__Contact.json');
    keep('part__Contact.ndjson');

    const gone = await recordsGoneOf(listOf('whole', 'older', 'part', 'lost'), filesOf(dir));

    expect([...gone]).toEqual([
      ['part', { objects: ['Account'], all: false }],
      ['lost', { objects: ['Account', 'Contact'], all: true }],
    ]);
  });

  it('leaves a snapshot whose records are in the list itself, as they were before the files', async () => {
    const list = listOf('oldest');
    list.set('backup:oldest:Account', [{ Id: '001a' }]);
    list.set('backup:oldest:Contact', [{ Id: '003a' }, { Id: '003b' }]);
    expect((await recordsGoneOf(list, filesOf(dir))).size).toBe(0);
  });

  it.runIf(process.platform !== 'win32')(
    'takes a file moved to another disk and linked back for one that is there, as a restore does',
    async () => {
      const elsewhere = join(dir, 'moved.ndjson');
      writeFileSync(elsewhere, '');
      symlinkSync(elsewhere, join(dir, 'backups', 'moved__Account.ndjson'));
      symlinkSync(elsewhere, join(dir, 'backups', 'moved__Contact.ndjson'));
      expect((await recordsGoneOf(listOf('moved'), filesOf(dir))).size).toBe(0);
    },
  );

  it('says nothing is gone when the folder cannot be read, and that all is when there is none', async () => {
    // A file where the folder should be: its listing fails.
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'backups'), '');
    expect((await recordsGoneOf(listOf('unknown'), filesOf(join(dir, 'other')))).size).toBe(0);

    const none = await recordsGoneOf(listOf('lost'), filesOf(join(dir, 'never-made')));
    expect(none.get('lost')?.all).toBe(true);
  });
});

describe('slicesGoneOf', () => {
  const setOf = (...snapshotIds: string[]): BackupSet =>
    ({
      setId: 'set-1',
      objects: [
        {
          objectApiName: 'Contact',
          slices: snapshotIds.map((snapshotId, i) => ({ index: i + 1, rows: 5, snapshotId })),
        },
      ],
    }) as unknown as BackupSet;
  const gone = new Map([
    ['lost', { objects: ['Contact'], all: true }],
    ['lost-too', { objects: ['Contact'], all: true }],
  ]);

  it('says of a set which slices are gone, and whether any is left', () => {
    expect(slicesGoneOf(setOf('kept', 'kept-too'), gone)).toBeUndefined();
    expect(slicesGoneOf(setOf('lost', 'kept'), gone)).toEqual({ slices: [1], all: false });
    expect(slicesGoneOf(setOf('lost', 'lost-too'), gone)).toEqual({ slices: [1, 2], all: true });
  });
});

describe('goneWords', () => {
  it('says there is nothing to put back only of one that holds nothing any more', () => {
    expect(goneWords('Contact', true)).toBe(
      'no longer on this machine: Contact, nothing to put back',
    );
    expect(goneWords('Contact', false)).toBe(
      'no longer on this machine: Contact; a restore puts back the rest',
    );
  });
});
