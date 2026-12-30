import { describe, expect, it, vi } from 'vitest';

import type { BackupRecord } from './BackupRecordStore.js';
import { LeftAsChanged } from './changedAsMasked.js';
import { KeptAsChanged } from './restoreKeptChanged.js';

/*
 * A restore leaves the records someone changed: since the run of a Sync run's
 * backup, as the org dates them, or as the masking of a masking's was writing.
 */

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const RUN_END = Date.parse('2026-03-02T10:00:00.000Z');

const backupOf = (...ids: string[]): AsyncIterable<BackupRecord[]> => ({
  async *[Symbol.asyncIterator]() {
    yield ids.slice(0, 2).map((Id) => ({ Id }));
    yield ids.slice(2).map((Id) => ({ Id }));
  },
});
const idsOf = async (batches: AsyncIterable<BackupRecord[]>): Promise<unknown[]> => {
  const ids: unknown[] = [];
  for await (const batch of batches) ids.push(...batch.map(({ Id }) => Id));
  return ids;
};
/** An org that dates each record it holds as told. */
const orgWith = (dates: Record<string, string>) => {
  const query = vi.fn(async (soql: string) => {
    const records = Object.entries(dates)
      .filter(([id]) => soql.includes(id) && !soql.includes('IsDeleted'))
      .map(([Id, LastModifiedDate]) => ({ Id, LastModifiedDate }));
    return { totalSize: records.length, records };
  });
  return { query };
};

describe('KeptAsChanged', () => {
  it('leaves those the org dates after the Sync run, counts them by object and says so', async () => {
    const org = orgWith({
      [idOf(1)]: '2026-03-02T09:59:59.000+0000',
      [idOf(2)]: '2026-03-02T10:05:00.000+0000',
      [idOf(3)]: '2026-03-02T09:00:00.000+0000',
    });
    const kept = new KeptAsChanged(org, { runEnd: RUN_END, runNotKept: false, of: {} }, undefined);

    const { batches, left } = await kept.leftOutOf('Contact', backupOf(idOf(1), idOf(2), idOf(3)));

    expect(left).toBe(1);
    expect(await idsOf(batches)).toEqual([idOf(1), idOf(3)]);
    expect(kept.answer).toEqual({
      keptChanged: { total: 1, objects: [{ objectApiName: 'Contact', count: 1 }] },
    });
    expect(kept.sentence(true)).toBe(
      '; 1 changed or deleted since the Sync run were left as they are unless the restore ' +
        'includes them',
    );
  });

  it('says why every record reads as changed once the run is no longer kept', async () => {
    const org = orgWith({ [idOf(1)]: '2026-03-02T10:05:00.000+0000' });
    const kept = new KeptAsChanged(org, { runEnd: RUN_END, runNotKept: true, of: {} }, undefined);
    await kept.leftOutOf('Contact', backupOf(idOf(1)));

    expect(kept.answer.keptChanged).toMatchObject({ total: 1, runNotKept: true });
    expect(kept.sentence(false)).toContain('(the run is no longer kept here');
  });

  it('leaves those someone changed as the masking wrote, named, and asks the org nothing', async () => {
    const org = orgWith({});
    const theirs = LeftAsChanged.of({ changedAsItWrote: [idOf(2)] }, false);
    const kept = new KeptAsChanged(org, undefined, theirs);

    const { batches, left } = await kept.leftOutOf('Contact', backupOf(idOf(1), idOf(2)));

    expect(left).toBe(1);
    expect(await idsOf(batches)).toEqual([idOf(1)]);
    expect(org.query).not.toHaveBeenCalled();
    expect(kept.answer.keptChanged).toEqual({
      total: 1,
      objects: [{ objectApiName: 'Contact', count: 1 }],
      whileMasking: true,
      recordIds: [idOf(2)],
    });
    expect(kept.sentence(true)).toContain(idOf(2));
  });

  it('counts with them one changed as the restore writes, and says nothing when there is none', async () => {
    const kept = new KeptAsChanged(orgWith({}), undefined, undefined);
    const backup = backupOf(idOf(1));

    expect(await kept.leftOutOf('Contact', backup)).toEqual({ batches: backup, left: 0 });
    expect(kept.answer).toEqual({});
    expect(kept.sentence(true)).toBe('');

    kept.objects.push({ objectApiName: 'Contact', count: 2 });
    expect(kept.total).toBe(2);
  });
});
