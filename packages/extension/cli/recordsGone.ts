/**
 * The snapshots of a store whose records are no longer beside it: the list
 * names what a snapshot held, and its files can be gone — deleted by hand, or
 * by a version up to 1.95.0, whose pipelines removed those the other commands
 * had taken more than a day before. Only a restore said it.
 */

import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { namesIn, type BackupRecordStore } from '../src/modules/dataops/BackupRecordStore.js';
import type { BackupSet } from '../src/modules/dataops/slices/backupSet.js';

/** A snapshot, as far as its files go. */
interface Held {
  objects?: ReadonlyArray<{ objectApiName: string; recordCount?: number }>;
}

/** What is gone of a snapshot. */
export interface RecordsGone {
  /** The objects whose records are gone. */
  objects: string[];
  /** None of its records is left: a restore puts back nothing. */
  all: boolean;
}

/** What is gone of a set: its slices by their number, those that lost an object of several too. */
export interface SlicesGone {
  slices: number[];
  /** No slice of it has records left. */
  all: boolean;
}

/**
 * Per snapshot, what is gone of it; a snapshot whole is not in it. Empty when
 * the folder cannot be read: not known is not gone.
 */
export async function recordsGoneOf(
  list: ConfigStore,
  files: Pick<BackupRecordStore, 'directory' | 'namesOf'>,
): Promise<Map<string, RecordsGone>> {
  const gone = new Map<string, RecordsGone>();
  const names = await namesIn(files.directory).catch(() => undefined);
  if (names === undefined) return gone;
  for (const key of list.getKeysByPrefix('backup:')) {
    const id = key.slice('backup:'.length);
    if (id.includes(':')) continue;
    const held = (list.get<Held>(key)?.objects ?? [])
      .filter((o) => (o.recordCount ?? 0) > 0)
      .map((o) => o.objectApiName);
    const objects = held.filter(
      (object) =>
        !files.namesOf(id, object).some((name) => names.has(name)) &&
        // Kept in the list itself, as they were before the files.
        !list.has(`${key}:${object}`),
    );
    if (objects.length > 0) gone.set(id, { objects, all: objects.length === held.length });
  }
  return gone;
}

/** What is gone of a set, or nothing when each of its slices is whole. */
export function slicesGoneOf(
  set: BackupSet,
  gone: ReadonlyMap<string, RecordsGone>,
): SlicesGone | undefined {
  const held = set.objects.flatMap((o) => o.slices).filter((slice) => slice.rows > 0);
  const lost = held.filter((slice) => gone.has(slice.snapshotId));
  if (lost.length === 0) return undefined;
  return {
    slices: lost.map((slice) => slice.index),
    all: held.every((slice) => gone.get(slice.snapshotId)?.all === true),
  };
}

/**
 * What the line of a snapshot or a set adds when records of it are gone. One
 * that still holds some is still a way back, for those: only of one that
 * holds none is there nothing to put back.
 */
export function goneWords(what: string, all: boolean): string {
  return all
    ? `no longer on this machine: ${what}, nothing to put back`
    : `no longer on this machine: ${what}; a restore puts back the rest`;
}
