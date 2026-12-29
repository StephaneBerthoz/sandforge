/**
 * The snapshots of a store whose records are no longer beside it: the list
 * names what a snapshot held, and its files can be gone — deleted by hand, or
 * by a version up to 1.95.0, whose pipelines removed those the other commands
 * had taken more than a day before. Only a restore said it, once it had asked
 * its question and read the org, by writing nothing.
 *
 * Two places say it, each in its own words. A command line's list is beside
 * its files: what is not there is gone, and the line that deletes the
 * snapshot takes it off the list. The Backups tab's list is VS Code's, which
 * a window on every host reads, and its files stay on the host where the
 * backup was taken: what is not here can be whole there, so the tab says so,
 * and never tells anyone to delete it.
 */

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { BackupRecordStore } from './BackupRecordStore.js';
import type { BackupSet } from './slices/backupSet.js';

/** The code of a restore, or an export, refused as none of the records it would read is here. */
export const BACKUP_RECORDS_GONE = 'BACKUP_RECORDS_GONE';

/** A snapshot, as far as its files go. */
interface Held {
  objects?: ReadonlyArray<{ objectApiName: string; recordCount?: number }>;
}

/** What tells whether a snapshot's files are there. */
export type SnapshotFiles = Pick<BackupRecordStore, 'names' | 'namesOf'>;

/** The list the snapshots are in, as far as it is read here. */
type SnapshotList = Pick<ConfigStore, 'get' | 'getKeysByPrefix' | 'has'>;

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

/** Whether the records of an object of a snapshot are nowhere here, `names` being the folder's. */
function isGone(
  list: Pick<ConfigStore, 'has'>,
  files: Pick<SnapshotFiles, 'namesOf'>,
  names: ReadonlySet<string>,
  snapshotId: string,
  objectApiName: string,
): boolean {
  return (
    !files.namesOf(snapshotId, objectApiName).some((name) => names.has(name)) &&
    // Kept in the list itself, as they were before the files.
    !list.has(`backup:${snapshotId}:${objectApiName}`)
  );
}

/**
 * Per snapshot, what is gone of it; a snapshot whole is not in it. Empty when
 * there is no folder to read, or it cannot be read: not known is not gone.
 */
export async function recordsGoneOf(
  list: SnapshotList,
  files: SnapshotFiles | undefined,
): Promise<Map<string, RecordsGone>> {
  const gone = new Map<string, RecordsGone>();
  const names = await files?.names();
  if (files === undefined || names === undefined) return gone;
  for (const key of list.getKeysByPrefix('backup:')) {
    const id = key.slice('backup:'.length);
    if (id.includes(':')) continue;
    const held = (list.get<Held>(key)?.objects ?? [])
      .filter((o) => (o.recordCount ?? 0) > 0)
      .map((o) => o.objectApiName);
    const objects = held.filter((object) => isGone(list, files, names, id, object));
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

/** What the Backups tab is told of a backup whose records are not all on this host. */
export function notHereListed(lost: RecordsGone | undefined): {
  recordsNotHere?: string[];
  nothingHere?: true;
} {
  return lost === undefined
    ? {}
    : { recordsNotHere: lost.objects, ...(lost.all ? { nothingHere: true as const } : {}) };
}

/** What the Backups tab is told of a set whose slices are not all on this host. */
export function slicesNotHereListed(lost: SlicesGone | undefined): {
  slicesNotHere?: number[];
  nothingHere?: true;
} {
  return lost === undefined
    ? {}
    : { slicesNotHere: lost.slices, ...(lost.all ? { nothingHere: true as const } : {}) };
}

/** A part of what a restore reads: an object of a backup, or a slice of a set. */
export interface RestoredPart {
  snapshotId: string;
  objectApiName: string;
  recordCount: number;
}

/**
 * Whether none of the records of `parts` is here: what a restore, or an
 * export, would read. False when some are, when they hold none to begin
 * with, and when the folder cannot be read: not known is not gone.
 */
async function nothingHereOf(
  list: Pick<ConfigStore, 'has'>,
  files: SnapshotFiles,
  parts: readonly RestoredPart[],
): Promise<boolean> {
  const held = parts.filter((part) => part.recordCount > 0);
  if (held.length === 0) return false;
  const names = await files.names();
  return (
    names !== undefined &&
    held.every((part) => isGone(list, files, names, part.snapshotId, part.objectApiName))
  );
}

/** A restore, or an export, refused as none of the records it would read is here. */
export class RecordsGoneError extends Error {
  readonly code = BACKUP_RECORDS_GONE;

  /**
   * @param id - The snapshot or the set asked for.
   * @param deleteLine - At a command line, the line that takes it off the list; absent from the editor.
   */
  constructor(id: string, act: 'restore' | 'export', deleteLine?: string) {
    const nothing = act === 'restore' ? 'Nothing was written' : 'No file was made';
    super(
      deleteLine !== undefined
        ? `The records of ${id} are no longer on this machine: there is nothing to put back. ` +
            `${nothing}. ${deleteLine} takes it off the list.`
        : `The records of backup ${id} are not on this host: VS Code lists a backup on every ` +
            `host, and keeps its records on the one where it was taken. ${nothing}. ` +
            `${act === 'restore' ? 'Restore' : 'Export'} it from a window on that host: this ` +
            'computer, WSL, an SSH host or a container.',
    );
    this.name = 'RecordsGoneError';
  }
}

/**
 * Why a restore, or an export, of a backup is refused before it asks
 * anything: none of the records it would read is here. Undefined when some
 * are, and when it is not known.
 */
export async function recordsGoneRefusal(
  list: Pick<ConfigStore, 'has'>,
  files: SnapshotFiles | undefined,
  of: {
    id: string;
    act: 'restore' | 'export';
    parts: readonly RestoredPart[];
    deleteLine?: string | undefined;
  },
): Promise<RecordsGoneError | undefined> {
  return files !== undefined && (await nothingHereOf(list, files, of.parts))
    ? new RecordsGoneError(of.id, of.act, of.deleteLine)
    : undefined;
}
