/**
 * Where the DataOps command lines keep their snapshots, how the folder is
 * made, and what they read of it before any org is reached: the snapshot or
 * the set of slices a restore names, and the sets a listing names.
 *
 * `sandforge-backup` and `sandforge-dataops` kept them in a fixed folder of the
 * system's temp directory, `sandforge-backups`. A masking run's snapshot holds
 * the values it masks as they were, personal data among them: on a shared
 * Linux host or a self-hosted runner, the folder was another user's to read,
 * or to make first, and the one snapshot that could undo a masking run went
 * at the next reboot. They are kept in the user's own SandForge folder now,
 * beside the clone command's journals, readable by that user alone.
 */

import { mkdirSync, statSync } from 'node:fs';
import type { RewindErasedSince } from '@sandforge/shared';
import type { BackupExpired } from '../src/bridge/handlers/DataOpsBackupsHandler.js';
import { filterInWords } from '@sandforge/shared';
import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import {
  BackupSetStore,
  listedSetStateOf,
  slicesOf,
  type BackupSet,
} from '../src/modules/dataops/slices/backupSet.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { saysChangedMeanwhile } from '../src/modules/dataops/changedMeanwhile.js';
import { listedNotes } from '../src/modules/dataops/backupNotes.js';
import { erasedSinceKept, erasuresOf } from '../src/modules/dataops/restoreErasure.js';
import { fileRunKeys, type RunKeyStore } from '../src/modules/dataops/slices/runKeyStore.js';
import {
  recordsGoneRefusal,
  type RecordsGoneError,
  type RestoredPart,
} from '../src/modules/dataops/recordsGone.js';
import { fileConfigStore } from './fileConfigStore.js';
import { commandOf, typedWord } from './invocation.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** What a folder and a file of the store are made with: their owner alone reads them. */
export const STORE_DIR_MODE = 0o700;

/**
 * The folder the snapshots go in when the command line names none:
 * `backups/` in the folder `SANDFORGE_JOURNAL_DIR` names, the clone command's
 * own, or in `.sandforge` in the home directory.
 */
export function defaultBackupStoreOf(env: NodeJS.ProcessEnv = process.env): string {
  return toolStoreOf('backups', env);
}

/**
 * The folder a command keeps its state in when the command line names none:
 * `<name>/` in the folder `SANDFORGE_JOURNAL_DIR` names, or in `.sandforge`
 * in the home directory, opened with {@link openBackupStore}.
 *
 * Compare and Monitor kept their host's store in a fixed folder of the
 * system's temp directory, `sandforge-compare` and `sandforge-monitor`, the
 * shared default the backups had left: on a self-hosted runner, a second user
 * failed on a folder the first had made, and two jobs of one user wrote over
 * each other's store. They keep it beside the other commands' state now,
 * their owner's alone.
 *
 * @param name - The command's folder: `backups`, `compare`, `monitor`.
 */
export function toolStoreOf(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['SANDFORGE_JOURNAL_DIR'];
  const home =
    dir !== undefined && dir.trim() !== '' ? resolve(dir) : join(homedir(), '.sandforge');
  return join(home, name);
}

/** What {@link openBackupStore} reads of the file system, so it can be tested. */
export interface StoreFolderFs {
  mkdir: (path: string, options: { recursive: true; mode: number }) => void;
  stat: (path: string) => { isDirectory: () => boolean; uid: number };
  /** The user the command runs as; absent where the system has none, as on Windows. */
  uid?: () => number;
}

/** The file system the command lines run on. */
const nodeFs: StoreFolderFs = {
  mkdir: (path, options) => {
    mkdirSync(path, options);
  },
  stat: (path) => statSync(path),
  ...(typeof process.getuid === 'function' ? { uid: () => process.getuid?.() ?? -1 } : {}),
};

/**
 * Make the store's folder, readable by its owner alone when it is new, and
 * refuse one another user owns: whoever owns it can read the snapshots, and
 * replace them before a restore reads them.
 *
 * @returns Why the folder cannot be used, or `undefined` when it can.
 */
export function openBackupStore(dir: string, fs: StoreFolderFs = nodeFs): string | undefined {
  try {
    fs.mkdir(dir, { recursive: true, mode: STORE_DIR_MODE });
    const folder = fs.stat(dir);
    if (!folder.isDirectory()) return `The store ${dir} is not a folder.`;
    const me = fs.uid?.();
    if (me !== undefined && folder.uid !== me) {
      return (
        `The store ${dir} belongs to another user, who can read its snapshots and change ` +
        'them: name a folder of your own with --store.'
      );
    }
    return undefined;
  } catch (err: unknown) {
    return `The store ${dir} could not be made: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * The days `--max-age-days` keeps a snapshot, as `sandforge.backup.maxAgeDays`
 * keeps a backup, or undefined when the line gives none; stops the command,
 * exit 2, on a value that is not a number of days. The command lines expired
 * every snapshot past the extension's default of thirty days, with no way to
 * keep one longer.
 */
export function maxAgeDaysOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,5}$/.test(value)) {
    process.stderr.write(`Not a number of days: "${value}"\n`);
    process.exit(2);
  }
  return Number(value);
}

/** Every value a flag is given on the line, the flag given once or again. */
export function valuesOf(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, at) =>
    arg === flag && at + 1 < args.length ? [args[at + 1] ?? ''] : [],
  );
}

/**
 * The slices `--slice` names, each value a number or numbers joined by
 * commas, the flag given once or again: `--slice 2`, `--slice 1,3`. Stops the
 * command, exit 2, on a value that names none.
 */
export function slicesNamed(values: readonly string[]): number[] {
  const named: number[] = [];
  for (const value of values) {
    if (!/^[1-9]\d{0,5}(,[1-9]\d{0,5})*$/.test(value)) {
      process.stderr.write(`Not a slice's number: "${value}". Give --slice 2, or --slice 1,3.\n`);
      process.exit(2);
    }
    for (const n of value.split(',').map(Number)) if (!named.includes(n)) named.push(n);
  }
  return named.sort((a, b) => a - b);
}

/**
 * The settings `DataOpsHandler` reads, as the line of `sandforge-backup` or
 * `sandforge-dataops` sets them: the cap of records a snapshot reads
 * (`--max-records`), and the retention (`--max-age-days`); every other one
 * the extension's default.
 */
export function settingsOf(args: {
  maxRecords?: number;
  maxAgeDays?: number;
}): <T>(key: string, fallback: T) => T {
  return <T>(key: string, fallback: T): T => {
    if (key === 'backup.maxRecordsPerObject' && args.maxRecords !== undefined) {
      return args.maxRecords as T;
    }
    if (key === 'backup.maxAgeDays' && args.maxAgeDays !== undefined) {
      return args.maxAgeDays as T;
    }
    return fallback;
  };
}

/** What a masking keeps in its store: the list of it all, the snapshots' records, the keys of its runs in slices. */
export interface MaskingStore {
  config: ConfigStore;
  records: BackupRecordStore;
  keys: RunKeyStore;
}

/**
 * The store of a masking, as its command opens it. A dry run removes nothing
 * from it, neither the snapshots past their age nor the journal of a run
 * killed: what it would change it sees changed, in memory, so that it says
 * what a run meets. The three are opened together: a journal taken off the
 * disk for a checkpoint held in memory alone would be lost.
 */
export function maskingStore(storeDir: string, dryRun: boolean): MaskingStore {
  const config = fileConfigStore(join(storeDir, 'snapshots.json'), { readOnly: dryRun });
  const files = nodeBackupFiles(storeDir);
  const keys = fileRunKeys(storeDir);
  return dryRun
    ? {
        config,
        records: new BackupRecordStore({ ...files, readOnly: true }),
        keys: { ...keys, delete: () => Promise.resolve() },
      }
    : { config, records: new BackupRecordStore(files), keys };
}

/**
 * A snapshot the retention removed, as the line on stderr says it: the one a
 * Sync run kept of what it wrote over named, since removing that run no
 * longer puts those values back. One left for a masking says so instead.
 *
 * @param dryRun - Said of a dry run, which removes none.
 */
export function expiredLine(expired: BackupExpired, dryRun = false): string {
  const { awaitedBy, days } = expired;
  if (awaitedBy) {
    const taken = expired.takenAt !== undefined ? `, taken ${expired.takenAt}` : '';
    const past =
      days !== undefined
        ? `past the retention of ${days} day(s) (--max-age-days)`
        : 'past the number kept of its org';
    return (
      `${awaitedBy.setId !== undefined ? 'set' : 'snapshot'} ${expired.operationId}${taken}, is ` +
      `${past} and ${dryRun ? 'would stay' : 'stays'}: a masking that did not end reads it to go on`
    );
  }
  const head =
    `${dryRun ? 'a run would first delete' : 'deleted'} snapshot ${expired.operationId}` +
    `${expired.takenAt !== undefined ? `, taken ${expired.takenAt}` : ''}: ` +
    `past the retention of ${days} day(s) (--max-age-days, 0 keeps them all)` +
    (dryRun ? '; a dry run deletes nothing' : '');
  return expired.syncRunId !== undefined
    ? `${head}. It ${dryRun ? 'holds' : 'held'} what the Sync run ` +
        `${expired.syncRunId || '(unknown)'} wrote over: ${dryRun ? 'once it is gone, ' : ''}` +
        'the removal of that run with sandforge sync --remove no longer puts those values back'
    : head;
}

// ─── Sets of slices ──────────────────────────────────────────────────────────

/** One day, in milliseconds. */
const DAY_MS = 24 * 60 * 60_000;

/** What a restore names, read from the store alone, before any org is reached. */
export interface RestoreTarget {
  /** How its question names it: `snapshot <id>`, or a set and the slices put back. */
  words: string;
  /** Per object, the records written back, as the read of what the org runs takes them. */
  objects: Array<{ objectApiName: string; records: number }>;
  /** What it reads, each from its own snapshot: the snapshot's objects, or the set's slices. */
  parts: RestoredPart[];
  /** The set those are slices of, whole, when they are. */
  set?: BackupSet;
  totalRecords: number;
  /**
   * When the copy was kept — a snapshot's moment, the start of a set — and
   * the org it was taken from: what an erasure since is read against.
   * Absent from a copy kept before they were recorded.
   */
  keptAt?: string;
  organizationId?: string;
}

/** A snapshot's metadata, as a restore reads it before it asks. */
interface SnapshotMeta {
  timestamp?: string;
  organizationId?: string;
  totalRecords?: number;
  objects?: Array<{ objectApiName: string; recordCount?: number }>;
  origin?: string;
  setId?: string;
  slice?: { index: number };
}

/**
 * What a restore of `id` puts back, read from the store: a snapshot's
 * records, or the slices of a set of slices it chooses — those named, every
 * one with `rewriteAll`, or those not put back yet —, as the restore chooses
 * them. A slice's own snapshot is named as its set's slice. Undefined when
 * the store holds neither.
 */
export function restoreTargetOf(
  store: ConfigStore,
  id: string,
  options: { slices?: readonly number[]; rewriteAll?: boolean } = {},
): RestoreTarget | undefined {
  const meta = store.get<SnapshotMeta>(`backup:${id}`);
  if (meta) {
    const ofSet =
      meta.origin === 'slice' && meta.setId !== undefined
        ? new BackupSetStore(store).get(meta.setId)
        : undefined;
    const objects = (meta.objects ?? []).map((o) => ({
      objectApiName: o.objectApiName,
      records: o.recordCount ?? 0,
    }));
    return {
      words:
        meta.origin === 'slice' && meta.setId !== undefined
          ? `slice ${meta.slice?.index ?? '?'} of set ${meta.setId}`
          : `snapshot ${id}`,
      objects,
      parts: objects.map((o) => ({
        snapshotId: id,
        objectApiName: o.objectApiName,
        recordCount: o.records,
      })),
      ...(ofSet ? { set: ofSet } : {}),
      totalRecords: meta.totalRecords ?? objects.reduce((sum, o) => sum + o.records, 0),
      ...(meta.timestamp !== undefined ? { keptAt: meta.timestamp } : {}),
      ...(meta.organizationId !== undefined ? { organizationId: meta.organizationId } : {}),
    };
  }
  const set = new BackupSetStore(store).get(id);
  if (!set) return undefined;
  const taken = set.objects.flatMap((o) =>
    o.slices
      .filter((s) => s.state !== 'pending')
      .map((slice) => ({ objectApiName: o.objectApiName, slice })),
  );
  const named = options.slices;
  const chosen = named
    ? taken.filter((t) => named.includes(t.slice.index))
    : options.rewriteAll === true
      ? taken
      : taken.filter((t) => t.slice.restoredAt === undefined);
  const objects: RestoreTarget['objects'] = [];
  for (const { objectApiName, slice } of chosen) {
    const held = objects.find((o) => o.objectApiName === objectApiName);
    if (held) held.records += slice.rows;
    else objects.push({ objectApiName, records: slice.rows });
  }
  const which = named
    ? `slice(s) ${named.join(', ')}`
    : options.rewriteAll === true
      ? 'every slice'
      : `the ${chosen.length} slice(s) not put back yet`;
  return {
    words: `set ${id} (${which}, of ${taken.length})`,
    objects,
    parts: chosen.map(({ objectApiName, slice }) => ({
      snapshotId: slice.snapshotId,
      objectApiName,
      recordCount: slice.rows,
    })),
    set,
    totalRecords: objects.reduce((sum, o) => sum + o.records, 0),
    keptAt: set.startedAt,
    ...(set.organizationId !== undefined ? { organizationId: set.organizationId } : {}),
  };
}

/**
 * What a restore of `target` into the org that answers as `organizationId`
 * would undo of a subject erasure DataOps made since its copy was kept: read
 * from this machine alone, before the org is read any further and before the
 * question, so the refusal comes first. The restore itself refuses the same
 * copy again, whatever line sends it.
 */
export async function restoreErasedSince(
  target: RestoreTarget,
  organizationId: string | undefined,
): Promise<RewindErasedSince | undefined> {
  return erasedSinceKept(
    await erasuresOf([target.organizationId, organizationId]),
    target.keptAt,
    target.objects.map((o) => o.objectApiName),
  );
}

/**
 * What a restore of a set of slices says of each slice it reached: what it
 * wrote back, what the org refused, what it held already, what came back
 * from the recycle bin and what is short of a value when some are; a slice put back before, which it did
 * not read again, said so. None for a snapshot.
 */
export function restoredSliceLines(payload: Record<string, unknown>): string[] {
  const slices = payload['slices'];
  if (!Array.isArray(slices)) return [];
  return (
    slices as Array<{
      index: number;
      objectApiName: string;
      restored: number;
      failed: number;
      unchanged: number;
      broughtBack?: number;
      valuesRefused?: number;
      skipped?: true;
    }>
  ).map((s) =>
    s.skipped === true
      ? `  slice ${s.index}  ${s.objectApiName}  put back before, not read again ` +
        '(--slice or --rewrite-all puts it back again)'
      : `  slice ${s.index}  ${s.objectApiName}  put back ${s.restored}  refused ${s.failed}  ` +
        `unchanged ${s.unchanged}` +
        (s.broughtBack ? `  from the recycle bin ${s.broughtBack}` : '') +
        (s.valuesRefused ? `  short of a value ${s.valuesRefused}` : ''),
  );
}

/**
 * What a restore says of the rows it did not put back: each one the answer
 * names, by its Id, with the org's words, or with ours when someone changed it
 * while its update waited to go again, and how many more there are. None when
 * all are back; the values the org no longer takes are in the restore's message.
 */
export function restoreRefusedLines(payload: Record<string, unknown>): string[] {
  const errors = Array.isArray(payload['errors'])
    ? (payload['errors'] as Array<{ objectApiName: string; message: string; id?: string }>)
    : [];
  const more = Number(payload['totalFailed'] ?? 0) - errors.length;
  return [
    ...errors.map(
      ({ objectApiName, id, message }) =>
        `  ${saysChangedMeanwhile(message) ? 'left' : 'refused'} ` +
        `${objectApiName}${id === undefined ? '' : ` ${id}`}: ${message}`,
    ),
    ...(errors.length > 0 && more > 0
      ? [
          `  and ${more} more ${errors.some((e) => saysChangedMeanwhile(e.message)) ? 'not put back' : 'refused'}`,
        ]
      : []),
  ];
}

/** The sets of slices the store keeps, every org's. */
export function setsOfStore(store: ConfigStore): BackupSet[] {
  return new BackupSetStore(store).list();
}

/** Whether two Organization Ids name one org: the 15-character id and its 18-character form alike. */
function sameOrganization(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The snapshots of the org `org` names, read from the store alone: those
 * taken under that alias, and every other one of the Organization Id one of
 * them was taken of — the org under another alias — as `sandforge-checkpoint
 * list` reads an org's checkpoints. A set of slices is read the same way.
 */
export function snapshotsOf<T extends { orgId?: string; organizationId?: string }>(
  snapshots: readonly T[],
  org: string,
): T[] {
  const ids = snapshots.flatMap((meta) =>
    meta.orgId === org && meta.organizationId !== undefined ? [meta.organizationId] : [],
  );
  return snapshots.filter(
    (meta) => meta.orgId === org || ids.some((id) => sameOrganization(id, meta.organizationId)),
  );
}

/**
 * The ids a `--delete` names, by the org the store took each of: its snapshot,
 * a slice, or its set of slices. The id alone names what it deletes, as the
 * line `sandforge dataops copies` prints gives it, whatever alias the
 * snapshot was taken under: that line, which names no org, was refused for
 * want of one. An id the store holds nothing of is in none.
 *
 * @param org - The one org the line names, by any of its aliases: what
 *   {@link snapshotsOf} finds of it, under the name it was taken by; the other
 *   ids under `org` itself, which holds none of them.
 */
export function deletionsByOrg(
  store: ConfigStore,
  ids: readonly string[],
  org?: string,
): Map<string, string[]> {
  const taken: Array<{ id: string; orgId: string; organizationId?: string }> = [];
  for (const key of store.getKeysByPrefix('backup:')) {
    const keyId = key.slice('backup:'.length);
    if (keyId.includes(':')) continue;
    const meta = store.get<{ operationId?: unknown; orgId?: unknown; organizationId?: unknown }>(
      key,
    );
    if (typeof meta?.orgId !== 'string') continue;
    taken.push({
      id: typeof meta.operationId === 'string' ? meta.operationId : keyId,
      orgId: meta.orgId,
      ...(typeof meta.organizationId === 'string' ? { organizationId: meta.organizationId } : {}),
    });
  }
  for (const { setId, orgId, organizationId } of setsOfStore(store)) {
    taken.push({ id: setId, orgId, ...(organizationId !== undefined ? { organizationId } : {}) });
  }
  const takenOf = new Map(
    (org !== undefined ? snapshotsOf(taken, org) : taken).map((one) => [one.id, one.orgId]),
  );
  const byOrg = new Map<string, string[]>();
  for (const id of ids) {
    const name = takenOf.get(id) ?? org;
    if (name !== undefined) byOrg.set(name, [...(byOrg.get(name) ?? []), id]);
  }
  return byOrg;
}

/**
 * When the retention removes a set, by when it last moved: its slices, its
 * manifest and its key together, an open one too. Undefined when the
 * retention keeps every backup (0 days).
 */
export function setExpiresAt(
  set: Pick<BackupSet, 'lastActivityAt'>,
  days: number,
): string | undefined {
  const moved = Date.parse(set.lastActivityAt);
  if (days <= 0 || !Number.isFinite(moved)) return undefined;
  return new Date(moved + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A set of slices as `--list` names it, one line whatever its slices: its
 * id, when it began, the org, each object and the filter it held it to, its
 * slices and records, what it is and where it stands, and when the
 * retention removes it, which leaves a masking's while its run is open.
 *
 * @param days - The retention, in days; 0 keeps every backup.
 */
export function setLine(set: BackupSet, days: number): string {
  const slices = slicesOf(set);
  const records = slices.reduce((sum, s) => sum + s.rows, 0);
  const objects = set.objects
    .map(
      (o) =>
        `${o.objectApiName}${listedNotes(o)}` +
        (o.where !== undefined ? ` (where ${filterInWords(o.where)})` : ''),
    )
    .join(', ');
  const expires = setExpiresAt(set, days);
  return (
    `${set.setId}  ${set.startedAt}  ${set.orgId}  ${objects}  ${slices.length} slice(s) of up ` +
    `to ${set.size}  ${records} record(s)  ${set.kind}, ${listedSetStateOf(set)}  ` +
    (expires !== undefined
      ? `expires ${expires} UTC${set.kind === 'masking' && set.state === 'open' ? ', or once its masking ends if later' : ''}`
      : 'kept (--max-age-days 0)')
  );
}

/** The line that takes a snapshot or a set off the list of a store, its files with it. */
export function deleteSnapshotLine(id: string, storeDir: string): string {
  const store = storeDir !== defaultBackupStoreOf() ? ` --store ${typedWord(storeDir)}` : '';
  return `${commandOf('backup')} --delete ${id}${store}`;
}

/**
 * Why a restore is refused before the org is read and before it asks
 * anything: none of the records it would put back is in the store any more.
 */
export function restoreGoneRefusal(
  store: ConfigStore,
  storeDir: string,
  id: string,
  target: RestoreTarget,
): Promise<RecordsGoneError | undefined> {
  return recordsGoneRefusal(store, new BackupRecordStore(nodeBackupFiles(storeDir)), {
    id,
    act: 'restore',
    parts: target.parts,
    set: target.set,
    deleteLine: (whole) => deleteSnapshotLine(whole, storeDir),
  });
}
