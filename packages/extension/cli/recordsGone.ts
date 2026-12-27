/**
 * The snapshots of a store whose records are no longer beside it: the list
 * names what a snapshot held, and its files can be gone — deleted by hand, or
 * by a version up to 1.95.0, whose pipelines removed those the other commands
 * had taken more than a day before. Only a restore said it.
 */

import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import type { BackupRecordStore } from '../src/modules/dataops/BackupRecordStore.js';
import type { BackupSet } from '../src/modules/dataops/slices/backupSet.js';

/** A snapshot, as far as its files go. */
interface Held {
  objects?: ReadonlyArray<{ objectApiName: string; recordCount?: number }>;
}

/**
 * Per snapshot, the objects whose records are gone; a snapshot whole is not
 * in it. Empty when the folder cannot be read: not known is not gone.
 */
export async function recordsGoneOf(
  list: ConfigStore,
  files: Pick<BackupRecordStore, 'fileNames' | 'namesOf'>,
): Promise<Map<string, string[]>> {
  const gone = new Map<string, string[]>();
  const names = await files.fileNames().catch(() => undefined);
  if (names === undefined) return gone;
  for (const key of list.getKeysByPrefix('backup:')) {
    const id = key.slice('backup:'.length);
    if (id.includes(':')) continue;
    const missing = (list.get<Held>(key)?.objects ?? [])
      .filter((o) => (o.recordCount ?? 0) > 0)
      .map((o) => o.objectApiName)
      .filter(
        (object) =>
          !files.namesOf(id, object).some((name) => names.has(name)) &&
          // Kept in the list itself, as they were before the files.
          !list.has(`${key}:${object}`),
      );
    if (missing.length > 0) gone.set(id, missing);
  }
  return gone;
}

/** The slices of a set whose records are gone, by their number. */
export function slicesGoneOf(set: BackupSet, gone: ReadonlyMap<string, string[]>): number[] {
  return set.objects
    .flatMap((o) => o.slices)
    .filter((slice) => gone.has(slice.snapshotId))
    .map((slice) => slice.index);
}

/** What the line of a snapshot or a set adds when records of it are gone. */
export function goneWords(what: string): string {
  return `no longer on this machine: ${what}, nothing to put back`;
}
