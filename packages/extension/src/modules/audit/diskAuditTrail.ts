/**
 * This machine's audit trail on disk: the runs a command line, an MCP tool or
 * a pipeline step wrote to an org, one line each, in `audit/` of the folder
 * `SANDFORGE_JOURNAL_DIR` names, or of `.sandforge` in the home directory —
 * beside the runs' journals and the checkpoints.
 *
 * The panel keeps its runs in the editor's storage (`auditTrail.ts`), which
 * no command line reaches. A seed, a sync or an Autopilot copy run from a
 * terminal left no entry at all; a clone and an emptying left one only with
 * `--audit <file>`; Frozen, DataOps and Checkpoints left theirs in a store of
 * each command's own that Reports never read. Each run now adds its line
 * here, and Reports lists those lines beside the panel's entries, each marked
 * by where the run was started. A run its org goes on with whatever becomes of
 * SandForge adds two of the same id, as left running and then as it ended
 * (`recordRunUnderWay`): the last one is read.
 *
 * A line is added whole, by one append, so two runs ending at once never cut
 * into each other's line. Past {@link DISK_TRAIL_MAX_BYTES} the file is set
 * aside as the previous one, which the next set-aside replaces: some thousands
 * of runs are kept, and a read never takes more than two files.
 *
 * Nothing of the data goes in: a line holds what the panel's entry holds —
 * object names, counts, the org, the outcome, the user as a hash. The folder
 * and the files are their owner's alone.
 */

import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import type { AuditLogEntry, AuditSurface } from '@sandforge/shared';

import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import {
  aliasesSeen,
  mayBeOfOrg,
  namesNoOrgId,
  underItsOrg,
  type AliasSeen,
} from './runsUnderAlias.js';

/** The file the runs are added to, in the trail's folder. */
const TRAIL_FILE = 'trail.jsonl';

/** The file a full trail is set aside as, replaced by the next one set aside. */
const PREVIOUS_FILE = 'trail.previous.jsonl';

/** Held by the process setting the trail aside, so that two never do it at once. */
const SET_ASIDE_LOCK = 'trail.setting-aside';

/** A hold older than this was left by a process that died while setting the trail aside. */
const STALE_LOCK_MS = 60_000;

/**
 * How large the trail grows before it is set aside. A run's line is a few
 * hundred bytes, a clone of many tables' some kilobytes: thousands of runs.
 */
export const DISK_TRAIL_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The trail's folder: `audit/` in the folder `SANDFORGE_JOURNAL_DIR` names,
 * or in `.sandforge` in the home directory.
 */
export function auditTrailFolderOf(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['SANDFORGE_JOURNAL_DIR'];
  const home =
    dir !== undefined && dir.trim() !== '' ? resolve(dir) : join(homedir(), '.sandforge');
  return join(home, 'audit');
}

/** The file of the trail that runs are added to, in its folder. */
export function auditTrailFileOf(folder: string): string {
  return join(folder, TRAIL_FILE);
}

/**
 * Add one run's entry to the trail, marked by where it was started.
 *
 * @param folder - The trail's folder ({@link auditTrailFolderOf}).
 * @throws When the folder or the file cannot be written: the caller says the
 *   run was not added, and the run's own outcome stands.
 */
export function appendDiskAuditEntry(
  folder: string,
  entry: AuditLogEntry,
  surface: Exclude<AuditSurface, 'panel'>,
): void {
  makeOwnerOnlyDirSync(folder);
  setAsideWhenFull(folder);
  appendFileSync(auditTrailFileOf(folder), `${JSON.stringify({ ...entry, surface })}\n`, {
    encoding: 'utf8',
    mode: OWNER_ONLY_FILE_MODE,
  });
}

/**
 * Set the trail aside as the previous one once it is past
 * {@link DISK_TRAIL_MAX_BYTES}, under a hold no other process takes at once:
 * two set-asides in a row would put a file of one line in place of the full
 * one. A process that finds the hold taken adds its line to the full file,
 * which the next run sets aside.
 */
function setAsideWhenFull(folder: string): void {
  const file = auditTrailFileOf(folder);
  if (sizeOf(file) < DISK_TRAIL_MAX_BYTES) return;
  const lock = join(folder, SET_ASIDE_LOCK);
  let held: number;
  try {
    held = openSync(lock, 'wx', OWNER_ONLY_FILE_MODE);
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock);
    } catch {
      // Let go of meanwhile: the next run takes it.
    }
    return;
  }
  try {
    // Set aside by another process between the size read and the hold taken.
    if (sizeOf(file) >= DISK_TRAIL_MAX_BYTES) renameSync(file, join(folder, PREVIOUS_FILE));
  } finally {
    closeSync(held);
    unlinkSync(lock);
  }
}

/** A file's size, or 0 for one that is not there. */
function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

const countsSchema = z.looseObject({
  objectApiName: z.string().min(1).max(300),
  created: z.number(),
  updated: z.number(),
  deleted: z.number(),
  failed: z.number(),
});

/**
 * A line, as read back: what Reports renders of an entry must have the shape
 * it renders, whatever wrote the line — a later release, a hand.
 */
const lineSchema = z.looseObject({
  id: z.string().min(1).max(200),
  action: z.string().min(1).max(80),
  module: z.string().min(1).max(80),
  timestamp: z.iso.datetime({ offset: true }),
  surface: z.enum(['cli', 'mcp', 'pipeline']),
  orgId: z.string().max(40).optional(),
  orgAlias: z.string().max(400).optional(),
  outcome: z
    .enum(['success', 'partial', 'failure', 'stopped', 'cancelled', 'unsettled'])
    .optional(),
  objects: z.array(countsSchema).max(10_000).optional(),
  details: z.record(z.string(), z.unknown()),
});

/**
 * A file of the trail that is there and could not be read: its path, and the
 * code of the error that said why (`EACCES` for one another user owns).
 */
export interface DiskTrailUnread {
  file: string;
  code: string;
}

/**
 * The lines of one file of the trail: the entries that read, how many did
 * not, and why the file could not be read when it is there and could not be.
 * A file that is not there is a trail with nothing in it. Any other error was
 * taken for one too: a trail another user had written read as one no run had,
 * and `sandforge audit` said no run was recorded.
 */
function linesOf(file: string): { entries: AuditLogEntry[]; skipped: number; unread?: string } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { entries: [], skipped: 0 };
    return { entries: [], skipped: 0, unread: code ?? 'UNREADABLE' };
  }
  const entries: AuditLogEntry[] = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    const read = lineSchema.safeParse(value);
    if (read.success) entries.push(read.data as unknown as AuditLogEntry);
    else skipped += 1;
  }
  return { entries, skipped };
}

/** Reads the trail, again only once its files have changed. */
export interface DiskAuditTrailReader {
  /**
   * Every entry of the trail it could read, oldest first. One an earlier
   * version filed under an alias of its org is given under the Organization
   * Id, where this machine tells it (`runsUnderAlias.ts`).
   */
  read(): AuditLogEntry[];
  /**
   * The entries of the runs that wrote to an org, or may have: those filed
   * under one of its ids, and those filed under an alias that may have named it
   * as they wrote, the ones {@link read} lists under another org included. What
   * a sweep holds back what came late by.
   *
   * @param organizationIds - The ids the org goes by.
   * @param alias - What names it now, when it is known.
   */
  ofOrg(organizationIds: readonly string[], alias?: string): AuditLogEntry[];
  /** What the last {@link read} saw aliases name, for a reader that knows of more runs. */
  aliases(): readonly AliasSeen[];
  /**
   * The file the last {@link read} found there and could not read, whose
   * entries are not among those it gave; undefined when it read every file.
   */
  unread(): DiskTrailUnread | undefined;
}

/**
 * The trail in `folder`, for a reader that asks it often: Reports, Home and
 * the launcher each time they are shown. A line that does not read is passed
 * over, and said once in the log, again only once its file has changed.
 *
 * @param folder - The trail's folder ({@link auditTrailFolderOf}).
 * @param log - Where a line that does not read is said.
 */
export function diskAuditTrail(folder: string, log: (line: string) => void): DiskAuditTrailReader {
  let stamp: string | undefined;
  let kept: AuditLogEntry[] = [];
  /** The same entries, one for one, as they are on disk. */
  let onDisk: AuditLogEntry[] = [];
  /** What aliases were seen to name, read only when an entry names its org by one. */
  let seen: AliasSeen[] = [];
  let unread: DiskTrailUnread | undefined;
  const reader: DiskAuditTrailReader = {
    read() {
      const files = [join(folder, PREVIOUS_FILE), auditTrailFileOf(folder)];
      const now = files.map((file) => stampOf(file)).join('|');
      if (now === stamp) return kept;
      stamp = now;
      let skipped = 0;
      unread = undefined;
      const entries: AuditLogEntry[] = [];
      for (const file of files) {
        const read = linesOf(file);
        entries.push(...read.entries);
        skipped += read.skipped;
        if (read.unread !== undefined) {
          // The newest file said, as it holds the newest runs.
          unread = { file, code: read.unread };
          log(
            `[WARN] audit trail: ${file} could not be read (${read.unread}): the runs it holds ` +
              'are not listed.',
          );
        }
      }
      if (skipped > 0) {
        log(
          `[WARN] audit trail: ${skipped} line(s) of ${folder} do not read as a run's entry and ` +
            'are not listed.',
        );
      }
      // The last line of an id is how its run stands: a deployment left
      // running, then as it ended. Two runs may end in either order of their
      // lines: read as they ended.
      const last = new Map(entries.map((entry, at) => [entry.id, at]));
      onDisk = entries
        .map((entry, at) => ({ entry, at, time: Date.parse(entry.timestamp) }))
        .filter(({ entry, at }) => last.get(entry.id) === at)
        .sort((a, b) => a.time - b.time || a.at - b.at)
        .map(({ entry }) => entry);
      seen = onDisk.some(namesNoOrgId) ? aliasesSeen(onDisk, dirname(folder)) : [];
      kept = onDisk.map((entry) => underItsOrg(entry, seen));
      return kept;
    },
    ofOrg(organizationIds, alias) {
      const entries = reader.read();
      const [organizationId] = organizationIds;
      const now =
        alias !== undefined && organizationId !== undefined
          ? [{ alias, organizationId, at: Date.now() }]
          : [];
      const sightings = [...seen, ...now];
      return entries.filter((_, at) => mayBeOfOrg(onDisk[at], organizationIds, sightings));
    },
    aliases: () => seen,
    unread: () => unread,
  };
  return reader;
}

/** A file's size and change time, or nothing for one that is not there. */
function stampOf(file: string): string {
  try {
    const stat = statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return '-';
  }
}

/**
 * The stores of a command line, each with where its runs are started: a run
 * recorded into one of them (`recordWriteRun`) is added to this machine's
 * trail on disk too. The panel's store, the editor's own, is never among them:
 * Reports reads it apart, and a run of the panel listed twice would be
 * counted twice.
 */
const sharedStores = new WeakMap<object, () => Exclude<AuditSurface, 'panel'>>();

/**
 * Have the runs recorded into `store` added to this machine's trail on disk:
 * what a command line's store (`fileConfigStore`) is made with.
 *
 * @param surface - Where the runs are started, read as each is recorded.
 */
export function shareRunsOnDisk(
  store: object,
  surface: () => Exclude<AuditSurface, 'panel'>,
): void {
  sharedStores.set(store, surface);
}

/** Where the runs recorded into `store` are started, when they are added to the trail on disk. */
export function sharedSurfaceOf(store: object): Exclude<AuditSurface, 'panel'> | undefined {
  return sharedStores.get(store)?.();
}
