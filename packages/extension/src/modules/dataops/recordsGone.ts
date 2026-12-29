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
import type { BackupSet, BackupSlice } from './slices/backupSet.js';
import { slicesToRestore } from './slices/restoreOrder.js';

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

/** The parts, of those that held records, whose records are not here; undefined when the folder cannot be read. */
async function missingOf<P extends RestoredPart>(
  list: Pick<ConfigStore, 'has'>,
  files: SnapshotFiles,
  parts: readonly P[],
): Promise<{ held: P[]; missing: P[] } | undefined> {
  const held = parts.filter((part) => part.recordCount > 0);
  const names = await files.names();
  return (
    names && {
      held,
      missing: held.filter((part) =>
        isGone(list, files, names, part.snapshotId, part.objectApiName),
      ),
    }
  );
}

/** A restore, or an export, refused as none of the records it would read is here. */
export class RecordsGoneError extends Error {
  readonly code = BACKUP_RECORDS_GONE;

  constructor(message: string) {
    super(message);
    this.name = 'RecordsGoneError';
  }
}

/** What a restore, or an export, is refused for, and what its reader is told of it. */
export interface GoneAsked {
  /** The snapshot or the set asked for. */
  id: string;
  act: 'restore' | 'export';
  /** What it would read: a backup's objects, or the slices chosen of a set. */
  parts: readonly RestoredPart[];
  /**
   * The set the parts are slices of. Judged whole: of the slices still here
   * the reader is told, and never to delete what holds them.
   */
  set?: BackupSet | undefined;
  /** At a command line, the line that takes an id off the list; absent from the editor. */
  deleteLine?: ((id: string) => string) | undefined;
}

/** Where the editor's backups are, said once in the refusal of any of them. */
const ON_EACH_HOST =
  'VS Code lists a backup on every host, and keeps its records on the one where it was taken.';
const THAT_HOST = 'from a window on that host: this computer, WSL, an SSH host or a container.';

/** Why the whole of a backup, or of a set, cannot be read here. */
function allGoneWords(id: string, { act, deleteLine }: GoneAsked): string {
  const nothing = act === 'restore' ? 'Nothing was written' : 'No file was made';
  return deleteLine !== undefined
    ? `The records of ${id} are no longer on this machine: there is nothing to put back. ` +
        `${nothing}. ${deleteLine(id)} takes it off the list.`
    : `The records of backup ${id} are not on this host: ${ON_EACH_HOST} ${nothing}. ` +
        `${act === 'restore' ? 'Restore' : 'Export'} it ${THAT_HOST}`;
}

/** Slices by their number, as a sentence names them. */
const slicesWords = (slices: readonly BackupSlice[]): string =>
  `slice${slices.length === 1 ? '' : 's'} ${slices.map((slice) => slice.index).join(', ')}`;

/** Why the slices asked for cannot be put back, and how those still here are. */
function slicesGoneWords(
  set: BackupSet,
  gone: readonly BackupSlice[],
  here: readonly BackupSlice[],
  commandLine: boolean,
): string {
  const lost = `The records of ${slicesWords(gone)} of set ${set.setId}`;
  const ofThem = gone.length === 1 ? 'it' : 'them';
  if (!commandLine) {
    return (
      `${lost} are not on this host: ${ON_EACH_HOST} Nothing was written. Restore ${ofThem} ` +
      `${THAT_HOST} Those of ${slicesWords(here)} are here: each restores alone from the set's ` +
      'slices, one restored before too.'
    );
  }
  // One put back before is not put back again unless it is named.
  const left = here.filter((slice) => slice.restoredAt === undefined);
  const [offered, already, again] =
    left.length > 0 ? [left, '', ''] : [here, ', put back already', ' again'];
  const first =
    set.kind === 'masking' && set.state === 'open'
      ? 'once its masking run, which stopped part way, is given up (sandforge dataops anonymize ' +
        `--abandon ${set.setId}), `
      : '';
  return (
    `${lost} are no longer on this machine: nothing here can put ${ofThem} back. Nothing was ` +
    `written. Those of ${slicesWords(offered)} are still here${already}: ${first}--restore ` +
    `${set.setId} --slice ${offered.map((slice) => slice.index).join(',')} puts ` +
    `${offered.length === 1 ? 'it' : 'them'} back${again}.`
  );
}

/**
 * Why a restore, or an export, of a backup is refused before it asks
 * anything: none of the records it would read is here. Undefined when some
 * are, when it would read none to begin with, and when it is not known.
 *
 * That there is nothing to put back is said of the whole backup or set, with
 * the line that deletes it. Said of the slices asked for alone, it had a
 * reader delete the set, and the slices still whole with it.
 */
export async function recordsGoneRefusal(
  list: Pick<ConfigStore, 'has'>,
  files: SnapshotFiles | undefined,
  asked: GoneAsked,
): Promise<RecordsGoneError | undefined> {
  const { set } = asked;
  if (files === undefined) return undefined;
  const found = await missingOf(list, files, asked.parts);
  if (!found || found.held.length === 0 || found.missing.length < found.held.length) {
    return undefined;
  }
  if (set !== undefined) {
    const parts = slicesToRestore(set).map(({ objectApiName, slice }) => ({
      snapshotId: slice.snapshotId,
      objectApiName,
      recordCount: slice.rows,
      slice,
    }));
    const whole = await missingOf(list, files, parts);
    if (!whole) return undefined;
    const here = whole.held.filter((part) => !whole.missing.includes(part));
    if (here.length > 0) {
      const chosen = new Set(found.missing.map((part) => part.snapshotId));
      const inOrder = (of: typeof parts): BackupSlice[] =>
        of.map((part) => part.slice).sort((a, b) => a.index - b.index);
      return new RecordsGoneError(
        slicesGoneWords(
          set,
          inOrder(whole.missing.filter((part) => chosen.has(part.snapshotId))),
          inOrder(here),
          asked.deleteLine !== undefined,
        ),
      );
    }
  }
  return new RecordsGoneError(allGoneWords(set?.setId ?? asked.id, asked));
}
