import { describe, expect, it, vi } from 'vitest';

import type { BackupSlice } from './backupSet.js';
import { SliceRows, slicesLost } from './sliceRows.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** Slice `index`, its backup of three contacts. */
function sliceOf(index: number, more: Partial<BackupSlice> = {}): BackupSlice {
  return {
    index,
    rows: 3,
    snapshotId: `set-1-s000${index}`,
    state: 'masked',
    masked: 3,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 3,
    ...more,
  };
}

/** The slices of a set whose backups give back so many contacts each, by slice; three when unsaid. */
function backupsOf(came: Record<number, number>) {
  const batches = vi.fn(async (snapshotId: string) => ({
    async *[Symbol.asyncIterator]() {
      const count = came[Number(snapshotId.slice(-1))] ?? 3;
      for (let n = 1; n <= count; n += 2) {
        yield [n, n + 1].filter((i) => i <= count).map((i) => ({ Id: idOf(i) }));
      }
    },
  }));
  return { batches, rows: new SliceRows('Contact', batches, '--abandon') };
}

const NOTHING_KEPT = { refused: [] };

describe('SliceRows', () => {
  it('gives the rows of a slice whole, batch by batch', async () => {
    const { rows } = backupsOf({});
    const read: unknown[] = [];

    for await (const batch of rows.of(sliceOf(1))) read.push(batch.map((row) => row.Id));

    expect(read).toEqual([[idOf(1), idOf(2)], [idOf(3)]]);
  });

  it('gives the rows that come, then refuses the slice, saying why and how the set is given up', async () => {
    const { rows } = backupsOf({ 2: 2 });
    const read: unknown[] = [];
    const reading = (async () => {
      for await (const batch of rows.of(sliceOf(2))) read.push(...batch.map((row) => row.Id));
    })();

    await expect(reading).rejects.toMatchObject({ code: 'SNAPSHOT_DAMAGED' });
    await expect(reading).rejects.toThrow(
      'Snapshot set-1-s0002 no longer gives back what it kept of slice 2 of Contact (its file ' +
        'holds 2 of the 3 Contact record(s) it kept)',
    );
    await expect(reading).rejects.toThrow('Give the set up (--abandon)');
    expect(read).toEqual([idOf(1), idOf(2)]);
  });

  it.each([
    ['the slice the run stopped in', [sliceOf(1), sliceOf(2, { state: 'masking' })], NOTHING_KEPT],
    ['a slice with rows the org refused', [sliceOf(1), sliceOf(2, { refused: 1 })], NOTHING_KEPT],
    [
      'the last slice, when the run kept rows it has still to write',
      [sliceOf(1), sliceOf(2)],
      { refused: [idOf(2)] },
    ],
    [
      'the last slice, when an update of it was not answered',
      [sliceOf(1), sliceOf(2)],
      { refused: [], unconfirmed: [{ id: idOf(2), fields: ['Email'], digest: 'd' }] },
    ],
  ])('refuses a resume when the backup of %s is gone', async (_which, slices, kept) => {
    const { rows, batches } = backupsOf({ 2: 0 });

    await expect(rows.stillWhole(slices, kept)).rejects.toMatchObject({ code: 'SNAPSHOT_DAMAGED' });
    // The one it is done with is not read.
    expect(batches.mock.calls).toEqual([['set-1-s0002']]);
  });

  it('lets a resume go on when only the backup of a slice it is done with is gone', async () => {
    const { rows, batches } = backupsOf({ 1: 0 });

    await rows.stillWhole([sliceOf(1), sliceOf(2, { state: 'masking' })], NOTHING_KEPT);

    expect(batches.mock.calls).toEqual([['set-1-s0002']]);
  });

  it('says of a set why no resume carries it on, and nothing of one that gives all it needs back', async () => {
    const set = {
      objects: [
        { objectApiName: 'Lead', done: true, slices: [sliceOf(1)] },
        { objectApiName: 'Contact', done: false, slices: [sliceOf(2, { state: 'masking' })] },
      ],
    };
    const kept = [{ objectApiName: 'Contact', done: false, refused: [] }];

    expect(await slicesLost(set, kept, () => backupsOf({}).rows)).toBeUndefined();
    expect(await slicesLost(set, kept, () => backupsOf({ 2: 0 }).rows)).toContain(
      'slice 2 of Contact',
    );
    // A disk that fails otherwise is said as such, never taken for a backup lost.
    const broken = new SliceRows('Contact', () => Promise.reject(new Error('EIO')), 'Abandon');
    await expect(slicesLost(set, kept, () => broken)).rejects.toThrow('EIO');
  });
});
