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
const UNLISTED_KEY = 'backupUnlisted:';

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
    if (this.isListed(backupId)) this.forget(backupId);
  }

  /** A backup leaves the list, its files after it: one that cannot be removed now is swept later. */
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
   * store may still be taking one.
   *
   * @returns The names of the files removed.
   */
  async sweep(files: BackupRecordStore, olderThanMs: number, now: number): Promise<string[]> {
    const left: string[] = [];
    for (const key of this.list().getKeysByPrefix(UNLISTED_KEY)) {
      const backupId = key.slice(UNLISTED_KEY.length);
      if (this.taking.has(backupId)) continue;
      if (this.isListed(backupId)) this.forget(backupId);
      else left.push(backupId);
    }
    if (left.length === 0) return [];
    const { removed, kept } = await files.sweep(left, olderThanMs, now);
    for (const backupId of left) {
      if (kept.includes(backupId)) continue;
      // No file: one noted a moment ago may be about to get its first.
      const noted = Date.parse(this.list().get<string>(`${UNLISTED_KEY}${backupId}`) ?? '');
      if (!Number.isFinite(noted) || now - noted >= olderThanMs) this.forget(backupId);
    }
    return removed;
  }

  private isListed(backupId: string): boolean {
    return this.list().get(`backup:${backupId}`) !== undefined;
  }

  private forget(backupId: string): void {
    this.list().delete(`${UNLISTED_KEY}${backupId}`);
  }
}
