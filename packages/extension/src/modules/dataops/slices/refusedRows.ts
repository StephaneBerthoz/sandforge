/**
 * The rows of a slice that hold their values once it is masked: those the org
 * refused, and those a restore put back since, kept by Id in a file beside the
 * slice's snapshot, for the resume of its set to mask.
 *
 * The file is only ever added to, a row settled by a line of its own. It was
 * written again after each call of a resume, emptied first: a disk that
 * refused the write after that left an empty list, a count of rows no resume
 * would find, and a set that could not end.
 */

import type { BackupRecordStore } from '../BackupRecordStore.js';
import type { BackupSlice } from './backupSet.js';

/** Lines of the file read at a time. */
const LINES_PER_READ = 200;

/** Where the lists are kept: a backup's files, of which a list is only ever added to. */
export type RefusedRowsFiles = Pick<BackupRecordStore, 'append' | 'batches' | 'delete'>;

/** The object under which a slice's snapshot keeps, beside its rows, the ids the org refused. */
export function refusedSideOf(objectApiName: string): string {
  return `_refused_${objectApiName}`;
}

/** The lists of the slices of one object. */
export class RefusedRows {
  private readonly side: string;

  /**
   * @param files - The backups' files.
   * @param objectApiName - The object the slices are of.
   */
  constructor(
    private readonly files: RefusedRowsFiles,
    objectApiName: string,
  ) {
    this.side = refusedSideOf(objectApiName);
  }

  /**
   * The ids a slice's list holds, each once, in the order they came. One it
   * names twice is counted once from here on: counted twice, the set would
   * wait for a row nothing holds.
   */
  async idsOf(slice: Pick<BackupSlice, 'snapshotId' | 'refused'>): Promise<string[]> {
    if (slice.refused === 0) return [];
    const ids = new Set<string>();
    const lines = await this.files.batches(slice.snapshotId, this.side, LINES_PER_READ);
    for await (const batch of lines ?? []) {
      for (const line of batch) {
        if (typeof line.Id !== 'string') continue;
        if (line.settled === true) ids.delete(line.Id);
        else if (ids.has(line.Id)) slice.refused -= 1;
        else ids.add(line.Id);
      }
    }
    return [...ids];
  }

  /**
   * Add rows to a slice's list, and count them.
   *
   * @throws When the disk refuses the write: they are then kept nowhere.
   */
  async add(
    slice: Pick<BackupSlice, 'snapshotId' | 'refused'>,
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.files.append(
      slice.snapshotId,
      this.side,
      ids.map((Id) => ({ Id })),
    );
    slice.refused += ids.length;
  }

  /**
   * Take the rows a resume tried again off a slice's list, but for those the
   * org refused once more: the others were masked, hold nothing to mask, or
   * are gone.
   *
   * @param untried - How many rows of the list the resume has still to try:
   *   those put back come last in it, and once tried, a row still on it is
   *   one the org refused.
   * @throws When the disk refuses the write: the list then holds them all
   *   still, and none of them is left behind.
   */
  async settle(
    slice: Pick<BackupSlice, 'snapshotId' | 'refused' | 'putBack'>,
    tried: readonly string[],
    refusedAgain: readonly string[],
    untried = 0,
  ): Promise<void> {
    const putBack = Math.min(slice.putBack ?? 0, untried);
    if (putBack > 0) slice.putBack = putBack;
    else delete slice.putBack;
    const again = new Set(refusedAgain);
    const settled = tried.filter((id) => !again.has(id));
    if (settled.length === 0) return;
    await this.files.append(
      slice.snapshotId,
      this.side,
      settled.map((Id) => ({ Id, settled: true })),
    );
    slice.refused = Math.max(0, slice.refused - settled.length);
    if (slice.refused === 0) await this.files.delete(slice.snapshotId, this.side);
  }
}
