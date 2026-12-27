import { describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import type { BackupRecordStore } from './BackupRecordStore.js';
import { UnlistedBackups } from './unlistedBackups.js';

const DAY = 24 * 60 * 60_000;

function newStore(): ConfigStore {
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  return store;
}

/** The files of a folder, by backup: what the sweep was asked to take, what stays, and what has no file here. */
function folder(
  kept: string[] = [],
  absent: string[] = [],
): { files: BackupRecordStore; asked: string[][] } {
  const asked: string[][] = [];
  const sweep: BackupRecordStore['sweep'] = async (ids) => {
    asked.push([...ids]);
    const emptied = ids.filter((id) => !kept.includes(id) && !absent.includes(id));
    return {
      removed: emptied.map((id) => `${id}__Contact.ndjson`),
      emptied,
      kept: ids.filter((id) => kept.includes(id)),
    };
  };
  return { files: { sweep } as unknown as BackupRecordStore, asked };
}

const notes = (store: ConfigStore): string[] => store.getKeysByPrefix('backupUnlisted:');

describe('UnlistedBackups', () => {
  it('asks nothing of the folder when this store began none', async () => {
    const { files, asked } = folder();
    expect(await new UnlistedBackups(newStore).sweep(files, DAY, Date.now())).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('sweeps what a window that stopped left, from the next window of the same store', async () => {
    const store = newStore();
    new UnlistedBackups(() => store).begin('crashed');
    const { files, asked } = folder();

    const removed = await new UnlistedBackups(() => store).sweep(files, DAY, Date.now() + 2 * DAY);

    expect(asked).toEqual([['crashed']]);
    expect(removed).toEqual(['crashed__Contact.ndjson']);
    expect(notes(store)).toEqual([]);
  });

  it('leaves the one it is taking, and one listed since, which it forgets', async () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.begin('under-way');
    backups.begin('listed');
    store.set('backup:listed', { operationId: 'listed' }, 'backups');
    const { files, asked } = folder();

    // The window crashed between the list and the end of the backup.
    await new UnlistedBackups(() => store).sweep(folder(['under-way']).files, DAY, Date.now());
    expect(notes(store)).toEqual(['backupUnlisted:under-way']);

    await backups.sweep(files, DAY, Date.now() + 9 * DAY);
    expect(asked).toEqual([]);
  });

  it('looks again for one whose files could not all be removed', async () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.note('held-open');

    await backups.sweep(folder(['held-open']).files, DAY, Date.now() + 400 * DAY);
    expect(notes(store)).toEqual(['backupUnlisted:held-open']);
  });

  it('looks for ninety days for one that has no file here: they may be on another host', async () => {
    // One list, and a folder on this machine and one in WSL.
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.note('taken-in-wsl');
    const here = folder([], ['taken-in-wsl']);

    await backups.sweep(here.files, DAY, Date.now() + 2 * DAY);
    expect(notes(store)).toEqual(['backupUnlisted:taken-in-wsl']);

    const there = await backups.sweep(folder().files, DAY, Date.now() + 40 * DAY);
    expect(there).toEqual(['taken-in-wsl__Contact.ndjson']);
    expect(notes(store)).toEqual([]);

    backups.note('nowhere');
    await backups.sweep(folder([], ['nowhere']).files, DAY, Date.now() + 91 * DAY);
    expect(notes(store)).toEqual([]);
  });

  it('takes one whose entry in the list no longer reads for one listed', async () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.note('torn');
    store.set('backup:torn', { operationId: 'torn' }, 'backups');
    vi.spyOn(store, 'get').mockReturnValue(undefined);
    const { files, asked } = folder();

    await backups.sweep(files, DAY, Date.now() + 9 * DAY);
    expect(asked).toEqual([]);
  });

  it('forgets a backup listed as it ends, and keeps the note of one that failed', () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.begin('kept');
    backups.begin('failed');
    store.set('backup:kept', { operationId: 'kept' }, 'backups');
    backups.end('kept');
    backups.end('failed');
    expect(notes(store)).toEqual(['backupUnlisted:failed']);
  });

  it('does not fail a backup when the store refuses the note', () => {
    const store = newStore();
    vi.spyOn(store, 'set').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => new UnlistedBackups(() => store).begin('b')).not.toThrow();
  });

  it('does not fail a backup taken and listed when the store refuses to forget the note', async () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.begin('b');
    store.set('backup:b', { operationId: 'b' }, 'backups');
    const refused = vi.spyOn(store, 'delete').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => backups.end('b')).not.toThrow();

    refused.mockRestore();
    await backups.sweep(folder().files, DAY, Date.now());
    expect(notes(store)).toEqual([]);
    expect(store.has('backup:b')).toBe(true);
  });
});
