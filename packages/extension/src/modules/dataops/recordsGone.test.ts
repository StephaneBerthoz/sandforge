import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_RECORDS_GONE,
  goneWords,
  notHereListed,
  recordsGoneOf,
  recordsGoneRefusal,
  slicesGoneOf,
  slicesNotHereListed,
} from './recordsGone.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from './BackupRecordStore.js';
import type { BackupSet } from './slices/backupSet.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';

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

describe('what the Backups tab is told', () => {
  it('names the objects, or the slices, that are not here, and says when nothing is', () => {
    expect(notHereListed(undefined)).toEqual({});
    expect(notHereListed({ objects: ['Account'], all: false })).toEqual({
      recordsNotHere: ['Account'],
    });
    expect(notHereListed({ objects: ['Account'], all: true })).toEqual({
      recordsNotHere: ['Account'],
      nothingHere: true,
    });
    expect(slicesNotHereListed(undefined)).toEqual({});
    expect(slicesNotHereListed({ slices: [1, 2], all: true })).toEqual({
      slicesNotHere: [1, 2],
      nothingHere: true,
    });
  });
});

describe('recordsGoneRefusal', () => {
  const parts = [
    { snapshotId: 'op-1', objectApiName: 'Account', recordCount: 1 },
    { snapshotId: 'op-1', objectApiName: 'Contact', recordCount: 2 },
    { snapshotId: 'op-1', objectApiName: 'Lead', recordCount: 0 },
  ];

  it('refuses a restore of which no record is left, naming the line that takes it off the list', async () => {
    const refused = await recordsGoneRefusal(listOf('op-1'), filesOf(dir), {
      id: 'op-1',
      act: 'restore',
      parts,
      deleteLine: (id) => `sandforge backup --delete ${id}`,
    });
    expect(refused?.code).toBe(BACKUP_RECORDS_GONE);
    expect(refused?.message).toBe(
      'The records of op-1 are no longer on this machine: there is nothing to put back. Nothing ' +
        'was written. sandforge backup --delete op-1 takes it off the list.',
    );
  });

  it('sends a window to the host where the backup was taken, and never says to delete it', async () => {
    for (const act of ['restore', 'export'] as const) {
      const refused = await recordsGoneRefusal(listOf('op-1'), filesOf(dir), {
        id: 'op-1',
        act,
        parts,
      });
      expect(refused?.message).toContain('are not on this host');
      expect(refused?.message).toContain(
        `${act === 'restore' ? 'Restore' : 'Export'} it from a window on that host`,
      );
      expect(refused?.message).not.toMatch(/delete|no longer/i);
    }
  });

  describe('of slices of a set', () => {
    /** A set of three slices of contacts, those put back before named. */
    const setOf = (...restored: number[]): BackupSet =>
      ({
        setId: 'set-1',
        kind: 'masking',
        state: 'done',
        objects: [
          {
            objectApiName: 'Contact',
            slices: [1, 2, 3].map((index) => ({
              index,
              rows: 5,
              state: restored.includes(index) ? 'restored' : 'masked',
              snapshotId: `set-1-s000${index}`,
              ...(restored.includes(index) ? { restoredAt: '2020-01-02T00:00:00.000Z' } : {}),
            })),
          },
        ],
      }) as unknown as BackupSet;
    const ask = (set: BackupSet, slices: number[], deleteLine?: (id: string) => string) =>
      recordsGoneRefusal(listOf(), filesOf(dir), {
        id: 'set-1',
        act: 'restore',
        parts: slices.map((index) => ({
          snapshotId: `set-1-s000${index}`,
          objectApiName: 'Contact',
          recordCount: 5,
        })),
        set,
        deleteLine,
      });
    const line = (id: string): string => `sandforge backup --delete ${id}`;

    it('says of a window which slices are here, and sends it to the other host for the rest', async () => {
      keep('set-1-s0001__Contact.ndjson');
      const refused = await ask(setOf(1), [2, 3]);
      expect(refused?.message).toBe(
        'The records of slices 2, 3 of set set-1 are not on this host: VS Code lists a backup on ' +
          'every host, and keeps its records on the one where it was taken. Nothing was written. ' +
          'Restore them from a window on that host: this computer, WSL, an SSH host or a ' +
          "container. Those of slice 1 are here: each restores alone from the set's slices, one " +
          'restored before too.',
      );
    });

    it('offers the slices not put back yet, and those put back before once no other is left', async () => {
      keep('set-1-s0001__Contact.ndjson', 'set-1-s0002__Contact.ndjson');
      expect((await ask(setOf(1), [3], line))?.message).toContain(
        'Those of slice 2 are still here: --restore set-1 --slice 2 puts it back.',
      );
      expect((await ask(setOf(1, 2), [3], line))?.message).toContain(
        'Those of slices 1, 2 are still here, put back already: --restore set-1 --slice 1,2 puts ' +
          'them back again.',
      );
      expect((await ask(setOf(), [3], line))?.message).not.toContain('--delete');
      expect(await ask(setOf(), [2, 3], line)).toBeUndefined();
    });

    it('says there is nothing to put back, and how to take the set off the list, once no slice is left', async () => {
      expect((await ask(setOf(), [2], line))?.message).toBe(
        'The records of set-1 are no longer on this machine: there is nothing to put back. ' +
          'Nothing was written. sandforge backup --delete set-1 takes it off the list.',
      );
      expect((await ask(setOf(), [2]))?.message).toContain('The records of backup set-1 are not');
    });
  });

  it('lets one through that still holds records, that never held any, or of which it is not known', async () => {
    keep('op-1__Contact.ndjson');
    const ask = (files: BackupRecordStore | undefined, asked = parts) =>
      recordsGoneRefusal(listOf('op-1'), files, { id: 'op-1', act: 'restore', parts: asked });
    expect(await ask(filesOf(dir))).toBeUndefined();
    expect(await ask(filesOf(dir), [parts[2]!])).toBeUndefined();
    expect(await ask(undefined)).toBeUndefined();
    // A file where the folder should be: its listing fails.
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'backups'), '');
    expect(await ask(filesOf(join(dir, 'other')))).toBeUndefined();
  });
});
