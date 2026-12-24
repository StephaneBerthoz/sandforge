import { describe, expect, it, vi } from 'vitest';

import type { MaskingProgress } from './MaskingCheckpointStore.js';
import {
  damageOfLeft,
  idsHeld,
  SnapshotDamaged,
  whatComesBack,
  type SnapshotRows,
} from './snapshotRows.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;

/** A snapshot that kept `kept` records of each object, and gives back `came`, two to a batch. */
function rowsOf(
  kept: number | undefined,
  came: number,
  failsWith?: string,
): SnapshotRows & { batches: ReturnType<typeof vi.fn<SnapshotRows['batches']>> } {
  return {
    kept: () => kept,
    batches: vi.fn<SnapshotRows['batches']>(async () => ({
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < came; i += 2) {
          yield Array.from({ length: Math.min(2, came - i) }, (_, k) => ({
            Id: `${idOf(i + k + 1)}AAA`,
          }));
        }
        if (failsWith !== undefined) throw new Error(failsWith);
      },
    })),
  };
}

describe('idsHeld', () => {
  it('gives the Ids a snapshot holds, in one form whatever theirs, when it gives back all it kept', async () => {
    expect([...(await idsHeld('s', rowsOf(3, 3), 'Contact'))]).toEqual([1, 2, 3].map(idOf));
    // One that says nothing of the object kept none of it.
    expect((await idsHeld('s', rowsOf(undefined, 0), 'Lead')).size).toBe(0);
  });

  it.each([
    ['its file is gone', 0, undefined, 'its file holds none of the 3 Contact record(s) it kept'],
    ['it lost a record', 2, undefined, 'its file holds 2 of the 3 Contact record(s) it kept'],
    ['a line of it holds none', 2, 'It is damaged at line 3.', 'It is damaged at line 3'],
  ])(
    'refuses the object, saying why and what masks it, when %s',
    async (_case, came, fails, why) => {
      const asked = idsHeld('run-snapshot', rowsOf(3, came, fails), 'Contact');

      await expect(asked).rejects.toBeInstanceOf(SnapshotDamaged);
      await expect(asked).rejects.toMatchObject({ code: 'SNAPSHOT_DAMAGED' });
      await expect(asked).rejects.toThrow(
        `Snapshot run-snapshot no longer gives back what it kept of Contact (${why}), and`,
      );
      await expect(asked).rejects.toThrow('Run it again to mask it: a new run goes over every');
    },
  );
});

describe('whatComesBack', () => {
  it('gives the batches that come, then says how many did not', async () => {
    const short = vi.fn();
    const seen: number[] = [];
    const rows = rowsOf(7, 4, 'gone');
    for await (const batch of whatComesBack(await rows.batches('Contact'), 'Contact', 7, short)) {
      seen.push(batch.length);
    }

    expect(seen).toEqual([2, 2]);
    expect(short).toHaveBeenCalledExactlyOnceWith(3, 'gone');
  });

  it('lets through a failure of what is done with a batch, which is not the file’s', async () => {
    const short = vi.fn();
    const rows = rowsOf(4, 4);
    const using = async (): Promise<void> => {
      const batches = await rows.batches('Contact');
      for await (const batch of whatComesBack(batches, 'Contact', 4, short)) {
        throw new Error(`the org refused ${batch.length}`);
      }
    };

    await expect(using()).rejects.toThrow('the org refused 2');
    expect(short).not.toHaveBeenCalled();
  });
});

describe('damageOfLeft', () => {
  const progress = (more: Partial<MaskingProgress>): MaskingProgress => ({
    objectApiName: 'Contact',
    done: true,
    refused: [],
    ...more,
  });

  it('reads the objects a run left records of, and none it finished', async () => {
    const lost = rowsOf(3, 0);

    expect(await damageOfLeft(lost, [progress({})])).toBeUndefined();
    expect(lost.batches).not.toHaveBeenCalled();
    const why = 'its file holds none of the 3 Contact record(s) it kept';
    expect(await damageOfLeft(lost, [progress({ done: false })])).toBe(why);
    expect(await damageOfLeft(lost, [progress({ refused: [idOf(1)] })])).toBe(why);
    const unsure = { id: idOf(1), fields: ['Email'], digest: '0'.repeat(64) };
    expect(await damageOfLeft(lost, [progress({ unconfirmed: [unsure] })])).toBe(why);
    expect(await damageOfLeft(rowsOf(3, 3), [progress({ done: false })])).toBeUndefined();
  });
});
