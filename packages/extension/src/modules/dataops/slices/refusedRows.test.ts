import { describe, expect, it } from 'vitest';

import type { BackupRecord } from '../BackupRecordStore.js';
import { RefusedRows, refusedSideOf, type RefusedRowsFiles } from './refusedRows.js';

/** The lists' files in memory; `full` once the disk takes no more. */
function filesOf(): RefusedRowsFiles & { kept: Map<string, BackupRecord[]>; full: boolean } {
  const kept = new Map<string, BackupRecord[]>();
  const files = {
    kept,
    full: false,
    append: async (id: string, object: string, records: readonly unknown[]) => {
      if (files.full) throw new Error('ENOSPC: no space left on device');
      const key = `${id}/${object}`;
      kept.set(key, [...(kept.get(key) ?? []), ...(records as BackupRecord[])]);
    },
    batches: async (id: string, object: string, size: number) => {
      const lines = kept.get(`${id}/${object}`);
      if (!lines) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for (let i = 0; i < lines.length; i += size) yield lines.slice(i, i + size);
        },
      };
    },
    delete: async (id: string, object: string) =>
      kept.delete(`${id}/${object}`) ? ('removed' as const) : ('absent' as const),
  };
  return files;
}

const KEY = `set-1-s0001/${refusedSideOf('Contact')}`;

describe('the rows of a slice the org refused', () => {
  it('are kept beside its snapshot, and go once each is masked', async () => {
    const files = filesOf();
    const refusals = new RefusedRows(files, 'Contact');
    const slice = { snapshotId: 'set-1-s0001', refused: 0 };

    await refusals.add(slice, ['a', 'b', 'c']);
    await refusals.settle(slice, ['a', 'b'], ['b']);

    expect(slice.refused).toBe(2);
    expect(await refusals.idsOf(slice)).toEqual(['b', 'c']);
    expect(files.kept.has(KEY)).toBe(true);

    await refusals.settle(slice, ['b', 'c'], []);

    expect(slice.refused).toBe(0);
    expect(await refusals.idsOf(slice)).toEqual([]);
    expect(files.kept.has(KEY)).toBe(false);
  });

  it('stay on their list when the disk refuses to take them off it', async () => {
    const files = filesOf();
    const refusals = new RefusedRows(files, 'Contact');
    const slice = { snapshotId: 'set-1-s0001', refused: 0 };
    await refusals.add(slice, ['a', 'b']);
    files.full = true;

    await expect(refusals.settle(slice, ['a'], [])).rejects.toThrow('ENOSPC');

    expect(slice.refused).toBe(2);
    expect(await refusals.idsOf(slice)).toEqual(['a', 'b']);
  });

  it('are counted once when a list names one twice, and come back to it once settled', async () => {
    const refusals = new RefusedRows(filesOf(), 'Contact');
    const slice = { snapshotId: 'set-1-s0001', refused: 0 };
    await refusals.add(slice, ['a', 'b']);
    await refusals.add(slice, ['a']);

    expect(await refusals.idsOf(slice)).toEqual(['a', 'b']);
    expect(slice.refused).toBe(2);

    await refusals.settle(slice, ['a'], []);
    await refusals.add(slice, ['a']);
    expect(await refusals.idsOf(slice)).toEqual(['b', 'a']);
  });
});
