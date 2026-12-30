import type { Dirent } from 'node:fs';
import {
  access,
  appendFile,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import { fileLines } from '../../core/common/fileLines.js';
import { isSideName, laidOver, sinceSideOf, type SinceLine } from './keptSince.js';

/** File-system operations this store needs, injected so it stays testable. */
export interface BackupRecordStoreDeps {
  /** Directory the extension owns for persistent data (globalStorageUri). */
  storagePath: string;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  /** Add to the end of a file, creating it when it is not there: all of the text, or none of it. */
  appendFile: (filePath: string, content: string) => Promise<void>;
  /** Whether a file is there. */
  exists: (filePath: string) => Promise<boolean>;
  /** A file's lines, one at a time, without holding the file whole. */
  readLines: (filePath: string) => AsyncIterable<string>;
  mkdir: (dirPath: string) => Promise<void>;
  rm: (filePath: string) => Promise<void>;
  /** The files directly in a directory, each with when it was last written; none when it is not there. */
  listFiles: (dirPath: string) => Promise<StoredFile[]>;
  /**
   * The names directly in a directory, links to files elsewhere among them;
   * none when it is not there. Those of {@link listFiles} when absent.
   */
  names?: (dirPath: string) => Promise<ReadonlySet<string>>;
  /** Set for a dry run: the store removes no file, whatever it is asked. */
  readOnly?: true;
}

/** A file of a directory, and when it was last written. */
export interface StoredFile {
  name: string;
  /** When the file was last written, in milliseconds since the epoch. */
  modifiedMs: number;
}

/**
 * What a removal found of an object's records: gone from here, never here —
 * as those of a backup taken on another host —, or left, a file refused.
 */
export type RecordsRemoval = 'removed' | 'absent' | 'left';

/** A record of a backup, as it was read from the org. */
export type BackupRecord = Record<string, unknown>;

/**
 * What a backup's files and folder are made with: the records' values, as the
 * org held them, are their owner's alone to read. Made with the process's
 * umask, they were readable by every user of the machine.
 */
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/**
 * The file operations of a store over Node's file system: what the extension
 * gives it under its storage directory, and the CLI under the one it is told.
 *
 * @param storagePath - The directory backups go under, in `backups/`.
 */
export function nodeBackupFiles(storagePath: string): BackupRecordStoreDeps {
  return {
    storagePath,
    readFile: (filePath) => readFile(filePath, 'utf8'),
    writeFile: (filePath, content) =>
      writeFile(filePath, content, { encoding: 'utf8', mode: FILE_MODE }),
    appendFile: appendWhole,
    exists: (filePath) =>
      access(filePath).then(
        () => true,
        () => false,
      ),
    readLines: (filePath) => fileLines(filePath),
    mkdir: async (dirPath) => {
      await mkdir(dirPath, { recursive: true, mode: DIR_MODE });
    },
    rm: (filePath) => rm(filePath, { force: true }),
    listFiles: (dirPath) => filesIn(dirPath),
    names: (dirPath) => namesIn(dirPath),
  };
}

/**
 * Add a text to a file, or leave the file as it was. A disk that fills keeps
 * the part it had room for: a line cut in two, which damaged every reading of
 * the file from then on, once there was room again too.
 */
async function appendWhole(filePath: string, content: string): Promise<void> {
  const before = await stat(filePath).then(
    ({ size }) => size,
    (err: unknown) => ((err as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : undefined),
  );
  try {
    await appendFile(filePath, content, { encoding: 'utf8', mode: FILE_MODE });
  } catch (err: unknown) {
    // Of a size not known, nothing is cut: it could be rows kept before.
    if (before !== undefined) await truncate(filePath, before).catch(() => undefined);
    throw err;
  }
}

/**
 * The names in a directory, whatever each is and whether it can be reached: a
 * link to a file on another disk is read by a restore like any other. None
 * when the directory is not there.
 */
async function namesIn(dirPath: string): Promise<ReadonlySet<string>> {
  try {
    return new Set(await readdir(dirPath));
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw err;
  }
}

/** The files directly in a directory, with when each was last written; none when it is not there. */
async function filesIn(dirPath: string): Promise<StoredFile[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const files: StoredFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    // Removed between the listing and now, by another window's retention:
    // there is nothing left to say about it.
    const info = await stat(path.join(dirPath, entry.name)).catch(() => undefined);
    if (info) files.push({ name: entry.name, modifiedMs: info.mtimeMs });
  }
  return files;
}

/**
 * A name as it goes into a file name: letters, digits, `_` and `-`, the rest
 * as `_`. Both parts of a file's name are Salesforce API names or generated
 * ids, but they reach the store from a message payload.
 */
function fileSegment(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** Whether a file of the backups' folder, by its name, holds records of that backup, in either form. */
export function isRecordFileOf(backupId: string, fileName: string): boolean {
  return fileName.startsWith(`${fileSegment(backupId)}__`) && /\.(?:ndjson|json)$/.test(fileName);
}

/** Whether a value read back is a record: an object, not an array or nothing. */
function isRecord(value: unknown): value is BackupRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Record payloads of a backup, stored as files rather than in globalState.
 *
 * dataops:backup used to write every object's full SOQL result set into
 * ConfigStore, which is backed by `context.globalState`. VSCode serializes that
 * memento in its entirety on every write, so a single backup put megabytes into
 * a blob that is then re-serialized by every unrelated `set()` — a settings
 * toggle, a saved template, an org refresh — and re-parsed at activation.
 *
 * Only the record payloads move. The backup meta stays in ConfigStore: it is
 * small, it is what the history list reads, and keeping it there means backups
 * written before this change are still listed. Readers fall back to ConfigStore
 * when no file exists, so nothing needs migrating.
 *
 * An object's records go one to a line (`<backup>__<object>.ndjson`), each
 * page added as the org answers it: a backup reads an object page after page,
 * up to a cap the user may set as high as a million rows, and holding an
 * object whole to write it as one array put every row of it in memory at
 * once. A backup taken before that holds one JSON array per object (`.json`),
 * and is read as it was written.
 */
export class BackupRecordStore {
  private readonly dir: string;

  /** @param deps - Injected storage path and file-system operations. */
  constructor(private readonly deps: BackupRecordStoreDeps) {
    this.dir = path.join(deps.storagePath, 'backups');
  }

  /** The folder the backups' files go in: what a run in slices asks the disk's room of. */
  get directory(): string {
    return this.dir;
  }

  /** What the backups' folder holds, by name; undefined when it cannot be read: not known is not gone. */
  async names(): Promise<ReadonlySet<string> | undefined> {
    try {
      if (this.deps.names) return await this.deps.names(this.dir);
      return new Set((await this.deps.listFiles(this.dir)).map((file) => file.name));
    } catch {
      return undefined;
    }
  }

  /** The names one object's records can be kept under, in one form or the other. */
  namesOf(operationId: string, objectApiName: string): string[] {
    return (['lines', 'array'] as const).map((form) =>
      path.basename(this.filePath(operationId, objectApiName, form)),
    );
  }

  /** Whether the store is a dry run's, which removes nothing: what it is asked to remove, a run would. */
  get readOnly(): boolean {
    return this.deps.readOnly === true;
  }

  /** Absolute path of one object's records within a backup, in one form or the other. */
  private filePath(
    operationId: string,
    objectApiName: string,
    form: 'lines' | 'array' = 'lines',
  ): string {
    // Kept to a single path segment: see fileSegment.
    const safe = `${fileSegment(operationId)}__${fileSegment(objectApiName)}`;
    return path.join(this.dir, `${safe}.${form === 'lines' ? 'ndjson' : 'json'}`);
  }

  /** Start one object of a backup: an empty file its pages are added to. */
  async begin(operationId: string, objectApiName: string): Promise<void> {
    await this.deps.mkdir(this.dir).catch(() => undefined);
    await this.deps.writeFile(this.filePath(operationId, objectApiName), '');
  }

  /** Add a page of one object's records, one record to a line. */
  async append(
    operationId: string,
    objectApiName: string,
    records: readonly unknown[],
  ): Promise<void> {
    if (records.length === 0) return;
    const lines = records.map((record) => JSON.stringify(record)).join('\n');
    await this.deps.appendFile(this.filePath(operationId, objectApiName), `${lines}\n`);
  }

  /**
   * One object's records, `size` at a time, in either form a backup was
   * written in; null when no file holds them, as for a backup that predates
   * the store. Each pass over the answer reads the file again from its first
   * record, holding one batch. The values a masking found on a record later
   * stand in place of the first ones ({@link keepSince}).
   *
   * @throws While it is read, when a line holds no record: the file is not
   *   what the backup wrote, and a restore must not take it for what it was.
   */
  async batches(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null> {
    const rows = await this.asFirstRead(operationId, objectApiName, size);
    if (rows === null || isSideName(objectApiName)) return rows;
    const since = await this.since(operationId, objectApiName, size);
    return since === null ? rows : laidOver(rows, since);
  }

  /**
   * Keep beside an object's records what a masking found on some of them
   * since: a line each, only ever added.
   */
  async keepSince(
    operationId: string,
    objectApiName: string,
    lines: readonly SinceLine[],
  ): Promise<void> {
    await this.append(operationId, sinceSideOf(objectApiName), lines);
  }

  /** What {@link keepSince} kept of an object, line by line; null when it kept nothing. */
  async since(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null> {
    return this.asFirstRead(operationId, sinceSideOf(objectApiName), size);
  }

  /** One object's records as {@link batches} gives them, each with the values the backup first read. */
  async asFirstRead(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<AsyncIterable<BackupRecord[]> | null> {
    const lines = this.filePath(operationId, objectApiName);
    if (await this.deps.exists(lines)) {
      return { [Symbol.asyncIterator]: () => this.readLineBatches(lines, objectApiName, size) };
    }
    const array = this.filePath(operationId, objectApiName, 'array');
    if (await this.deps.exists(array)) {
      return { [Symbol.asyncIterator]: () => this.readArrayBatches(array, objectApiName, size) };
    }
    return null;
  }

  /** The records of a file written one to a line, `size` at a time. */
  private async *readLineBatches(
    filePath: string,
    objectApiName: string,
    size: number,
  ): AsyncGenerator<BackupRecord[]> {
    let batch: BackupRecord[] = [];
    let lineNumber = 0;
    for await (const line of this.deps.readLines(filePath)) {
      lineNumber += 1;
      if (line.trim() === '') continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        record = undefined;
      }
      if (!isRecord(record)) {
        throw new Error(
          `The backup of ${objectApiName} is damaged at line ${lineNumber} of its file: ` +
            'it holds no record there.',
        );
      }
      batch.push(record);
      if (batch.length === size) {
        yield batch;
        batch = [];
      }
    }
    if (batch.length > 0) yield batch;
  }

  /** The records of a file written as one array, as backups were before, `size` at a time. */
  private async *readArrayBatches(
    filePath: string,
    objectApiName: string,
    size: number,
  ): AsyncGenerator<BackupRecord[]> {
    const parsed: unknown = JSON.parse(await this.deps.readFile(filePath));
    if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
      throw new Error(`The backup of ${objectApiName} is damaged: its file holds no records.`);
    }
    for (let i = 0; i < parsed.length; i += size) yield parsed.slice(i, i + size);
  }

  /**
   * Remove one object's records, in whichever form they were written, and what
   * is kept beside them of their later values. Missing files are not an error.
   * A dry run's store removes none, and says of them what a run would.
   */
  async delete(operationId: string, objectApiName: string): Promise<RecordsRemoval> {
    let here = false;
    let left = false;
    if (!isSideName(objectApiName) && !this.readOnly) {
      await this.deps.rm(this.filePath(operationId, sinceSideOf(objectApiName))).catch(() => {
        left = true;
      });
    }
    for (const form of ['lines', 'array'] as const) {
      const file = this.filePath(operationId, objectApiName, form);
      here = (await this.deps.exists(file)) || here;
      if (this.readOnly) continue;
      await this.deps.rm(file).catch(() => {
        left = true;
      });
    }
    if (left) return 'left';
    return here ? 'removed' : 'absent';
  }

  /**
   * Remove the record files of the backups named, once the newest file of
   * each has not been written for `olderThanMs`: what a window that closed or
   * crashed in the middle of a backup left, which no listing shows and no
   * restore reads, up to a million rows an object (`UnlistedBackups`).
   *
   * A backup going on in another window has no metadata yet either. It is
   * told apart by age: the file of the object it reads gets a page every few
   * seconds. The files of one backup are taken together, so an object it read
   * whole hours ago is not removed while it reads the next one.
   *
   * Only the backups named: the folder may hold those of a list the caller
   * does not know.
   *
   * @param backupIds - The backups that may go.
   * @param olderThanMs - How long ago the newest file of a backup must have
   *   been written for its files to be removed.
   * @param now - The time now, in milliseconds since the epoch.
   * @returns The names of the files removed; of the backups named, those whose
   *   files all went, and those that still have one. In neither, one that has
   *   no file here.
   */
  async sweep(
    backupIds: readonly string[],
    olderThanMs: number,
    now: number,
  ): Promise<{ removed: string[]; emptied: string[]; kept: string[] }> {
    if (this.readOnly) return { removed: [], emptied: [], kept: [] };
    const removed: string[] = [];
    const emptied: string[] = [];
    const kept: string[] = [];
    const inFolder = await this.deps.listFiles(this.dir);
    for (const backupId of backupIds) {
      // Only the files a backup writes: anything else here is not this store's.
      const files = inFolder.filter((file) => isRecordFileOf(backupId, file.name));
      if (files.length === 0) continue;
      const newest = Math.max(...files.map((f) => f.modifiedMs));
      let left = files.length;
      if (now - newest >= olderThanMs) {
        for (const file of files) {
          // One file another process holds open is no reason to keep the rest.
          await this.deps.rm(path.join(this.dir, file.name)).then(
            () => {
              removed.push(file.name);
              left -= 1;
            },
            () => undefined,
          );
        }
      }
      (left > 0 ? kept : emptied).push(backupId);
    }
    return { removed, emptied, kept };
  }
}
