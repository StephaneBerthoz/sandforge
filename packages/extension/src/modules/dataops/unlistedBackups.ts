/**
 * The backups whose files are on disk while no list names them: one being
 * taken, whose metadata is saved when it ends, and one whose metadata went
 * before its files did. A window that stops in the middle leaves its files
 * behind, records in clear nothing lists: they are swept a day later.
 *
 * Each is noted in the store its list is kept in, before its first file is
 * written, and only what a store noted is ever swept by it. The folder may be
 * shared by lists that do not know each other: every VS Code profile keeps a
 * list of its own over one folder of files, and so does each pipeline of the
 * command line beside `sandforge dataops`. A sweep of every file its own list
 * did not name erased the others' backups a day after they were taken, their
 * lists still naming them.
 */

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { BackupRecordStore } from './BackupRecordStore.js';

/** Where a store notes one, by its id. Not under `backup:`, whose keys are what a list names. */
export const UNLISTED_KEY = 'backupUnlisted:';

/** What a list names a backup by. */
const LISTED_KEY = 'backup:';

/**
 * How long one with no file here stays noted. Its files may be on another
 * host: VS Code keeps the list of a profile on the client, and the folder on
 * each host it opens — this machine, WSL, a server over SSH. Forgotten here
 * a day later, they stayed there for good.
 */
const LOOKED_FOR_MS = 90 * 24 * 60 * 60_000;

export class UnlistedBackups {
  /** The backups this window is taking: never swept, however old their files look. */
  private readonly taking = new Set<string>();

  /** @param list - The store the list of the backups is kept in. */
  constructor(private readonly list: () => ConfigStore) {}

  /** A backup begins: before its first file. */
  begin(backupId: string): void {
    this.taking.add(backupId);
    this.note(backupId);
  }

  /** It has ended. Listed, it is no longer noted; else the sweep looks for what it left. */
  end(backupId: string): void {
    this.taking.delete(backupId);
    try {
      if (this.listed(backupId).has(backupId)) this.forget(backupId);
    } catch {
      // The store refuses: the next sweep forgets one that is listed.
    }
  }

  /** A backup leaves the list and its files were not all removed here: they are swept later. */
  note(backupId: string): void {
    try {
      this.list().set(`${UNLISTED_KEY}${backupId}`, new Date().toISOString(), 'backupUnlisted');
    } catch {
      // The store refuses: the backup fails on its own write, or its files stay.
    }
  }

  /**
   * Remove the files of the backups noted here that nothing lists, once the
   * newest has not been written for `olderThanMs`: another window of the same
   * store may still be taking one. One with no file here is looked for again,
   * for {@link LOOKED_FOR_MS}.
   *
   * @returns The names of the files removed.
   */
  async sweep(files: BackupRecordStore, olderThanMs: number, now: number): Promise<string[]> {
    const noted = this.list().getKeysByPrefix(UNLISTED_KEY);
    if (noted.length === 0) return [];
    const listed = this.listed();
    const left: string[] = [];
    for (const key of noted) {
      const backupId = key.slice(UNLISTED_KEY.length);
      if (this.taking.has(backupId)) continue;
      if (listed.has(backupId)) this.forget(backupId);
      else left.push(backupId);
    }
    if (left.length === 0) return [];
    const { removed, emptied, kept } = await files.sweep(left, olderThanMs, now);
    const gone = new Set(emptied);
    const still = new Set(kept);
    for (const backupId of left) {
      if (still.has(backupId)) continue;
      const since = Date.parse(this.list().get<string>(`${UNLISTED_KEY}${backupId}`) ?? '');
      const lookedFor = Number.isFinite(since) && now - since < LOOKED_FOR_MS;
      if (gone.has(backupId) || !lookedFor) this.forget(backupId);
    }
    return removed;
  }

  /** The ids the list names, those that begin with `prefix`: by its keys, an entry that no longer reads included. */
  private listed(prefix = ''): Set<string> {
    const keys = this.list().getKeysByPrefix(`${LISTED_KEY}${prefix}`);
    return new Set(keys.map((key) => key.slice(LISTED_KEY.length)));
  }

  private forget(backupId: string): void {
    this.list().delete(`${UNLISTED_KEY}${backupId}`);
  }
}
