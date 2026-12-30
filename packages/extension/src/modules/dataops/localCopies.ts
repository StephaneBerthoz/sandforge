/**
 * What this machine keeps in clear of an org's records, every store read: the
 * panel's backups, the snapshots of `sandforge dataops` and `sandforge
 * backup`, the snapshots of an environment's mask resource, the checkpoints,
 * and the journals of their rewinds.
 *
 * Each store listed its own copies and knew nothing of the others. After an
 * erasure the page said how many backups of the org the machine kept, from
 * the panel's store alone: a masking snapshot taken from a terminal, the
 * snapshot a mask resource keeps until its destroy, a checkpoint taken before
 * the erasure, each still held the person's records, and restoring or
 * rewinding to one brought them back. A masking verified said nothing of the
 * snapshot that held the values it wrote over, the one copy of them left.
 *
 * Read from this machine alone, no org asked. What it gives is counts, dates,
 * object names and folders: never a value, never a record Id. A store whose
 * file does not read is named with the reason in a word, never the error's
 * text, which quotes the file it failed on.
 *
 * Asked for the copies that hold the records of an erasure, or the objects of
 * a masking, it reads the copies themselves (`copiesHolding`).
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  rewindIdSchema,
  type CheckpointListEntry,
  type CopiesHolding,
  type LocalCopiesFound,
  type LocalCopiesUnread,
  type LocalCopy,
  type SalesforceOrg,
} from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import {
  OrgCheckpointStore,
  defaultCheckpointLocksDir,
  defaultCheckpointStoreRoot,
} from '../checkpoint/OrgCheckpointStore.js';
import { BackupRecordStore, nodeBackupFiles } from './BackupRecordStore.js';
import {
  copiesHolding,
  recordsOfCheckpoint,
  recordsOfJournal,
  recordsOfStore,
  type CopyRecords,
  type RecordsPiece,
} from './copiesHolding.js';
import type { RecordFiles } from './keptRows.js';
import {
  recordsGoneOf,
  slicesGoneOf,
  type RecordsGone,
  type SnapshotFiles,
} from './recordsGone.js';
import { BackupSetStore, backupSetSummaryOf } from './slices/backupSet.js';

/** The file a DataOps store lists its snapshots in: a command line's, an environment's. */
const SNAPSHOTS_FILE = 'snapshots.json';

/** An Organization Id, in its 15- or 18-character form. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/**
 * The folder the command lines keep their state in: the one
 * `SANDFORGE_JOURNAL_DIR` names, or `.sandforge` in the home directory. The
 * checkpoints are kept in its `checkpoints/`, the command lines' snapshots in
 * its `backups/`, the environments' states in its `env/`.
 */
export function journalRootOf(env: NodeJS.ProcessEnv = process.env): string {
  return dirname(defaultCheckpointStoreRoot(env));
}

/** The store of `sandforge dataops` and `sandforge backup` when their line names none. */
export function snapshotStoreOf(journalRoot: string): string {
  return join(journalRoot, 'backups');
}

/**
 * An org, as the stores name it: what its copies were taken under — the
 * panel's id of it, an alias, a username — and its Organization Ids, when
 * known.
 */
export interface OrgNames {
  names: readonly string[];
  organizationIds: readonly string[];
  /**
   * Of {@link names}, those another org may have had before it — an alias,
   * a username —, given only when {@link organizationIds} are every one the
   * org was known by: a copy found under one of them alone, taken of another
   * Organization Id, is that other org's.
   */
  sharedNames?: readonly string[];
}

/**
 * The org of the registry, as the stores name it: its id there, which the
 * panel's backups are kept under, its alias and username, which the command
 * lines' snapshots and the checkpoints are, and its Organization Ids — the
 * registry's, and those `refreshed` gives, which a refresh of the sandbox
 * replaced, as the Checkpoints page lists the org's checkpoints by. Known
 * so, its alias and username are names another org may have had before it.
 *
 * @param refreshed - The Organization Ids the sandbox's refreshes gave it, and replaced.
 */
export function orgNamesOf(
  orgId: string,
  org: SalesforceOrg | undefined,
  refreshed: readonly string[] = [],
): OrgNames {
  const shared = [org?.alias, org?.username].filter(
    (name): name is string => name !== undefined && name !== '',
  );
  const organizationIds: string[] = [];
  if (org !== undefined && ORGANIZATION_ID.test(org.orgId)) {
    for (const id of [org.orgId, ...refreshed]) {
      if (!ORGANIZATION_ID.test(id)) continue;
      if (!organizationIds.some((known) => sameOrganization(known, id))) organizationIds.push(id);
    }
  }
  return {
    names: [...new Set([orgId, ...shared])],
    organizationIds,
    ...(organizationIds.length > 0 && shared.length > 0
      ? { sharedNames: [...new Set(shared)] }
      : {}),
  };
}

/**
 * The org a command line names: an alias or a username, which the stores
 * know it by, or its Organization Id itself.
 */
export function orgNamesOfLine(org: string): OrgNames {
  return { names: [org], organizationIds: ORGANIZATION_ID.test(org) ? [org] : [] };
}

/** A copy, with the names its store says it was taken under. */
export interface HeldCopy {
  copy: LocalCopy;
  names: string[];
  /** How its records are read; absent when what it holds is not known, as of a damaged checkpoint. */
  records?: CopyRecords;
}

/** What a store says of a snapshot, as its metadata keeps it. */
interface SnapshotMeta {
  operationId?: string;
  orgId?: string;
  organizationId?: string;
  timestamp?: string;
  totalRecords?: number;
  objects?: Array<{ objectApiName: string; recordCount?: number }>;
  origin?: string;
  /** Present on the snapshot a masking run takes before its first write. */
  masking?: unknown;
}

/** Where a store is, as its copies are said to be kept. */
interface StorePlace {
  folder?: string;
  environment?: { name: string; resource: string };
  /** The Organization Id the folder is filed under, for a snapshot that names none. */
  organizationId?: string;
  /** Per snapshot, what of its records is no longer in the folder. */
  gone?: ReadonlyMap<string, RecordsGone>;
  /** Where the records are read. */
  files?: RecordFiles | undefined;
}

/**
 * The copies a DataOps store keeps: its snapshots and its sets of slices, a
 * slice counted with its set. The key of a snapshot's metadata is
 * `backup:<id>`; `backup:<id>:<object>` is an object's records.
 *
 * @param kind - The store's: the panel's own, a command line's, an environment's.
 */
export function copiesOfStore(
  store: ConfigStore,
  kind: 'backup' | 'snapshot' | 'environment',
  place: StorePlace = {},
): HeldCopy[] {
  const where = {
    ...(place.folder !== undefined ? { folder: place.folder } : {}),
    ...(place.environment !== undefined ? { environment: place.environment } : {}),
  };
  const gone = place.gone ?? new Map<string, RecordsGone>();
  const recordsOf = (pieces: readonly RecordsPiece[]): CopyRecords =>
    recordsOfStore(
      store,
      place.files,
      pieces,
      // A backup of the panel that is not here can be whole on another host.
      ({ snapshotId, objectApiName }) =>
        kind !== 'backup' && gone.get(snapshotId)?.objects.includes(objectApiName) === true,
    );
  const held: HeldCopy[] = [];
  for (const key of store.getKeysByPrefix('backup:')) {
    const id = key.slice('backup:'.length);
    if (id.includes(':')) continue;
    const meta = store.get<SnapshotMeta>(key);
    // A slice is counted with its set; the snapshot a checkpoint holds, as its checkpoint.
    if (!meta || meta.origin === 'slice' || meta.origin === 'checkpoint') continue;
    const objects = meta.objects ?? [];
    const organizationId = meta.organizationId ?? place.organizationId;
    const origin =
      meta.masking !== undefined ? 'masking' : meta.origin === 'sync' ? 'sync' : undefined;
    const lost = gone.get(id);
    held.push({
      names: meta.orgId !== undefined ? [meta.orgId] : [],
      ...(meta.objects !== undefined
        ? {
            records: recordsOf(
              objects.flatMap(({ objectApiName, recordCount }) =>
                recordCount === 0 ? [] : [{ snapshotId: id, objectApiName }],
              ),
            ),
          }
        : {}),
      copy: {
        kind,
        id: meta.operationId ?? id,
        ...(meta.timestamp ? { takenAt: meta.timestamp } : {}),
        records: meta.totalRecords ?? objects.reduce((sum, o) => sum + (o.recordCount ?? 0), 0),
        objects: [...new Set(objects.map((o) => o.objectApiName))],
        ...(origin !== undefined ? { origin } : {}),
        ...(organizationId !== undefined ? { organizationId } : {}),
        ...where,
        ...(lost ? { recordsGone: lost.objects } : {}),
        ...(lost?.all === true ? { nothingLeft: true as const } : {}),
      },
    });
  }
  for (const set of new BackupSetStore(store).list()) {
    const organizationId = set.organizationId ?? place.organizationId;
    const lost = slicesGoneOf(set, gone);
    held.push({
      names: [set.orgId],
      records: recordsOf(
        set.objects.flatMap(({ objectApiName, slices }) =>
          slices.flatMap(({ rows, snapshotId }) =>
            rows > 0 ? [{ snapshotId, objectApiName }] : [],
          ),
        ),
      ),
      copy: {
        kind,
        id: set.setId,
        takenAt: set.startedAt,
        records: backupSetSummaryOf(set).totalRecords,
        objects: [...new Set(set.objects.map((o) => o.objectApiName))],
        origin: set.kind === 'masking' ? 'masking' : 'slices',
        ...(organizationId !== undefined ? { organizationId } : {}),
        ...where,
        ...(lost ? { slicesGone: lost.slices } : {}),
        ...(lost?.all === true ? { nothingLeft: true as const } : {}),
      },
    });
  }
  return held;
}

/** When a folder id of the checkpoints' store was made: `rw-20261022-140512-a1b2`. */
function madeAtOf(folderId: string): string | undefined {
  const at = /^[a-z]{2}-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(folderId);
  return at ? `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}.000Z` : undefined;
}

/**
 * The checkpoints listed and the journals of their rewinds: a journal holds
 * the values its rewind wrote over, until Undo can no longer bring anything
 * back, and goes with its checkpoint. A damaged checkpoint is counted too: it
 * may still hold its records.
 *
 * @param folders - Each checkpoint's folder and the rewinds' journals it keeps, by checkpoint id.
 */
export function copiesOfCheckpoints(
  entries: readonly CheckpointListEntry[],
  folders: ReadonlyMap<string, { dir: string; journals: readonly string[] }>,
): HeldCopy[] {
  const held: HeldCopy[] = [];
  for (const entry of entries) {
    const checkpoint = entry.checkpoint;
    const names = checkpoint
      ? [checkpoint.org.alias, checkpoint.org.username].filter(
          (name): name is string => name !== undefined && name !== '',
        )
      : [];
    const organizationId = checkpoint?.org.organizationId ?? entry.organizationId;
    const folder = folders.get(entry.checkpointId);
    held.push({
      names,
      ...(checkpoint && folder
        ? {
            records: recordsOfCheckpoint(
              folder.dir,
              checkpoint.snapshotId,
              new Map(checkpoint.objects.map((o) => [o.objectApiName, o.records])),
            ),
          }
        : {}),
      copy: {
        kind: 'checkpoint',
        id: entry.checkpointId,
        ...(checkpoint ? { takenAt: checkpoint.takenAt } : {}),
        ...(checkpoint
          ? { records: checkpoint.objects.reduce((sum, o) => sum + o.records, 0) }
          : {}),
        objects: checkpoint ? checkpoint.objects.map((o) => o.objectApiName) : [],
        organizationId,
        ...(folder !== undefined ? { folder: folder.dir } : {}),
      },
    });
    for (const rewindId of folder?.journals ?? []) {
      const ended =
        checkpoint?.lastRewind?.rewindId === rewindId ? checkpoint.lastRewind.endedAt : undefined;
      const takenAt = ended ?? madeAtOf(rewindId);
      held.push({
        names,
        ...(folder ? { records: recordsOfJournal(folder.dir, rewindId) } : {}),
        copy: {
          kind: 'rewind',
          id: rewindId,
          ...(takenAt !== undefined ? { takenAt } : {}),
          objects: checkpoint ? checkpoint.objects.map((o) => o.objectApiName) : [],
          organizationId,
          checkpointId: entry.checkpointId,
          ...(folder !== undefined ? { folder: join(folder.dir, 'rewinds', rewindId) } : {}),
        },
      });
    }
  }
  return held;
}

/** Whether two Organization Ids name one org: the 15-character id and its 18-character form alike. */
function sameOrganization(a: string, b: string): boolean {
  return a.length >= 15 && b.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/** Whether a store's name is one the org goes by: a username whatever its case. */
function sameName(a: string, b: string): boolean {
  return a === b || (a.includes('@') && a.toLowerCase() === b.toLowerCase());
}

/**
 * The copies of the org `org` names, as `sandforge backup --list` and
 * `sandforge checkpoint list` read an org's: those taken under one of its
 * names, and every other one of an Organization Id one of them, or the org
 * itself, was taken of — the org under another alias, a sandbox under the
 * alias it kept through a refresh.
 *
 * Of an org whose every Organization Id is known (`sharedNames`), a copy
 * found only under its alias or username, taken of another Organization Id,
 * is left out, and so is the rest of that Id: another org had the name
 * before — a scratch org deleted, its alias given to the next —, and the
 * offer to delete the org's copies deleted its checkpoints. A command line
 * that names an alias knows nothing more, and takes every copy under it.
 */
export function copiesOf(held: readonly HeldCopy[], org: OrgNames): LocalCopy[] {
  return heldOf(held, org).map((h) => h.copy);
}

/** The same, each with how its records are read. */
function heldOf(held: readonly HeldCopy[], org: OrgNames): HeldCopy[] {
  const shared = org.sharedNames ?? [];
  const under = (h: HeldCopy, names: readonly string[]): boolean =>
    h.names.some((name) => names.some((other) => sameName(name, other)));
  const own = org.names.filter((name) => !shared.some((other) => sameName(name, other)));
  const ofTheOrg = (id: string): boolean =>
    org.organizationIds.some((known) => sameOrganization(known, id));
  const named = (h: HeldCopy): boolean =>
    under(h, own) ||
    (under(h, shared) && (h.copy.organizationId === undefined || ofTheOrg(h.copy.organizationId)));
  const ids = [...org.organizationIds];
  for (const h of held) {
    if (h.copy.organizationId !== undefined && named(h)) ids.push(h.copy.organizationId);
  }
  return held.filter(
    (h) =>
      named(h) ||
      (h.copy.organizationId !== undefined &&
        ids.some((id) => sameOrganization(id, h.copy.organizationId as string))),
  );
}

/**
 * The copies taken up to `before`: those that hold the org's values of
 * before it. One that does not say when it was taken is counted among them:
 * it may.
 */
export function copiesBefore(copies: readonly LocalCopy[], before: string): LocalCopy[] {
  const until = Date.parse(before);
  return copies.filter((copy) => copy.takenAt === undefined || !(Date.parse(copy.takenAt) > until));
}

/** Newest first; a copy that does not say when it was taken last. */
function newestFirst(a: LocalCopy, b: LocalCopy): number {
  if (a.takenAt === undefined || b.takenAt === undefined) {
    return a.takenAt === undefined ? (b.takenAt === undefined ? 0 : 1) : -1;
  }
  return b.takenAt.localeCompare(a.takenAt);
}

/** Where the copies are read from. */
export interface LocalCopiesPlaces {
  /** The command lines' folder, {@link journalRootOf}. */
  journalRoot: string;
  /** The panel's own backups, in the editor's storage; absent from a command line, which cannot read them. */
  window?: ConfigStore;
  /** Where the records of those are on this host: what of them is on another is said. */
  windowFiles?: (SnapshotFiles & Partial<RecordFiles>) | undefined;
  /** The stores of `sandforge dataops` and `sandforge backup`: `backups/` of the journal root unless named. */
  snapshotStores?: readonly string[];
}

/** The reason a place did not read, in a word: never the error's text, which may quote the file. */
function reasonOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'does not parse';
}

/** The folders in `dir`, none when it is not there. */
async function foldersIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw err;
  }
}

/**
 * A DataOps store's file, read and never written: undefined when it is not
 * there. A file that does not parse throws.
 */
async function storeIn(folder: string): Promise<ConfigStore | undefined> {
  let text: string;
  try {
    text = await readFile(join(folder, SNAPSHOTS_FILE), 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  const data = JSON.parse(text) as Record<string, ConfigEntry>;
  const store = new ConfigStore({
    getData: () => data,
    setData: () => {
      throw new Error('The inventory of the copies reads a store, and writes none.');
    },
  });
  store.initialize();
  return store;
}

/** The records a store's folder holds, and what of its snapshots is no longer in it. */
async function recordsIn(
  folder: string,
  store: ConfigStore,
): Promise<Pick<StorePlace, 'files' | 'gone'>> {
  const files = new BackupRecordStore(nodeBackupFiles(folder));
  return { files, gone: await recordsGoneOf(store, files) };
}

/**
 * What this machine keeps of the org `org` names, newest first, read from
 * every store; only those taken up to `before` when it is given, and, when
 * `holding` is, only those that hold it, the ones it is not known of said so
 * (`doubt`) and the others counted (`without`).
 *
 * A place that does not read is named in `unread`, and the others read all
 * the same: an inventory that stopped at the first folder it could not open
 * would say less than the machine holds, and look whole.
 */
export async function readLocalCopies(
  org: OrgNames,
  places: LocalCopiesPlaces,
  before?: string,
  holding?: CopiesHolding,
): Promise<LocalCopiesFound> {
  const held: HeldCopy[] = [];
  const unread: LocalCopiesUnread[] = [];
  /** Read one place, naming it when it does not read. */
  const read = async (folder: string, reading: () => Promise<void>): Promise<void> => {
    try {
      await reading();
    } catch (err: unknown) {
      unread.push({ folder, reason: reasonOf(err) });
    }
  };

  if (places.window) {
    const gone = await recordsGoneOf(places.window, places.windowFiles);
    const { windowFiles } = places;
    const files =
      windowFiles?.batches && windowFiles.asFirstRead && windowFiles.since
        ? {
            batches: windowFiles.batches.bind(windowFiles),
            asFirstRead: windowFiles.asFirstRead.bind(windowFiles),
            since: windowFiles.since.bind(windowFiles),
          }
        : undefined;
    held.push(...copiesOfStore(places.window, 'backup', { gone, files }));
  }
  for (const folder of places.snapshotStores ?? [snapshotStoreOf(places.journalRoot)]) {
    await read(folder, async () => {
      const store = await storeIn(folder);
      if (!store) return;
      held.push(
        ...copiesOfStore(store, 'snapshot', { folder, ...(await recordsIn(folder, store)) }),
      );
    });
  }

  // `env/<Organization Id>/<environment>/dataops/<resource>/`: a mask resource's store.
  const envRoot = join(places.journalRoot, 'env');
  await read(envRoot, async () => {
    for (const organizationId of await foldersIn(envRoot)) {
      for (const name of await foldersIn(join(envRoot, organizationId))) {
        const stores = join(envRoot, organizationId, name, 'dataops');
        for (const resource of await foldersIn(stores)) {
          const folder = join(stores, resource);
          await read(folder, async () => {
            const store = await storeIn(folder);
            if (!store) return;
            held.push(
              ...copiesOfStore(store, 'environment', {
                folder,
                ...(await recordsIn(folder, store)),
                environment: { name, resource },
                ...(ORGANIZATION_ID.test(organizationId) ? { organizationId } : {}),
              }),
            );
          });
        }
      }
    }
  });

  const checkpointRoot = join(places.journalRoot, 'checkpoints');
  await read(checkpointRoot, async () => {
    // Read only: the store's list takes no lock and writes nothing.
    const store = new OrgCheckpointStore({
      root: checkpointRoot,
      locksDir: defaultCheckpointLocksDir(),
    });
    const entries = await store.list();
    const folders = new Map<string, { dir: string; journals: string[] }>();
    for (const entry of entries) {
      const folder = store.folderOf(entry.organizationId, entry.checkpointId);
      const journals = (await foldersIn(folder.rewindsDir)).filter(
        (name) => rewindIdSchema.safeParse(name).success,
      );
      folders.set(entry.checkpointId, { dir: folder.dir, journals });
    }
    held.push(...copiesOfCheckpoints(entries, folders));
  });

  const ofTheOrg = heldOf(held, org);
  const found = ofTheOrg.map((h) => h.copy);
  const taken = (before !== undefined ? copiesBefore(found, before) : found).sort(newestFirst);
  const { copies, without } = holding
    ? await copiesHolding(
        taken.flatMap((copy) => ofTheOrg.find((h) => h.copy === copy) ?? []),
        holding,
      )
    : { copies: taken, without: undefined };
  const organizationIds: string[] = [];
  for (const copy of copies) {
    const id = copy.organizationId;
    if (id !== undefined && !organizationIds.some((known) => sameOrganization(known, id))) {
      organizationIds.push(id);
    }
  }
  return {
    organizationIds,
    ...(before !== undefined ? { before } : {}),
    copies,
    ...(without !== undefined ? { without } : {}),
    unread,
  };
}
