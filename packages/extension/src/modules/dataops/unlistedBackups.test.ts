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

/** The files of a folder, by backup: what the sweep was asked to take, and what stays. */
function folder(kept: string[] = []): { files: BackupRecordStore; asked: string[][] } {
  const asked: string[][] = [];
  const sweep = async (ids: readonly string[]): Promise<{ removed: string[]; kept: string[] }> => {
    asked.push([...ids]);
    return {
      removed: ids.filter((id) => !kept.includes(id)).map((id) => `${id}__Contact.ndjson`),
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

  it('looks again for one whose files could not all be removed, and for one that has none yet', async () => {
    const store = newStore();
    const backups = new UnlistedBackups(() => store);
    backups.note('held-open');
    backups.note('about-to-write');

    await backups.sweep(folder(['held-open']).files, DAY, Date.now());
    expect(notes(store)).toEqual(['backupUnlisted:held-open', 'backupUnlisted:about-to-write']);

    await backups.sweep(folder(['held-open']).files, DAY, Date.now() + 2 * DAY);
    expect(notes(store)).toEqual(['backupUnlisted:held-open']);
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
});
