import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { ForgeExecutor } from './ForgeExecutor.js';
import { ForgeRunStore, nodeRunFile } from './ForgeRunStore.js';
import {
  ROWS,
  MB,
  MOST_HEAP_MB_ALL,
  SHIPPED,
  invoicesOf,
  wholeOrgDeps,
  wholeOrgStream,
} from '../../test/forgeMillionRows.js';
import { heapMeter } from '../../test/liveMemory.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe.runIf(SHIPPED)('a clone of the whole org, over a million rows', () => {
  it('takes up a clone stopped half way from its journal, holding no more than the run it takes up', async () => {
    const heapNow = heapMeter();
    const dir = mkdtempSync(join(tmpdir(), 'forge-all-resume-'));
    const path = join(dir, 'run.ndjson');
    try {
      // The first part, stopped once half the table is written.
      const first = ForgeRunStore.open(nodeRunFile(path));
      const executor: { current?: ForgeExecutor } = {};
      const stopping = wholeOrgDeps(ROWS, heapNow, {
        stopAfterJobs: () => {
          if (stopping.sampled.inserted >= ROWS / 2) executor.current?.abort();
        },
      });
      executor.current = new ForgeExecutor(stopping.deps);
      await expect(
        executor.current.execute(invoicesOf(ROWS), 'src', 'tgt', () => {}, {
          writeApi: 'auto',
          stream: wholeOrgStream(first),
        }),
      ).rejects.toThrow(/aborted/);
      first.close();
      expect(stopping.sampled.inserted).toBe(ROWS / 2);

      // Taken up: the rest of the table read after where it stood, then
      // every lookup owed, both parts', filled in.
      const before = heapNow();
      const store = ForgeRunStore.open(nodeRunFile(path));
      // The records it creates are not those the first part created.
      const { deps, sampled } = wholeOrgDeps(ROWS, heapNow, { firstId: ROWS });
      const summary = await new ForgeExecutor(deps).execute(
        invoicesOf(ROWS),
        'src',
        'tgt',
        () => {},
        { writeApi: 'auto', stream: wholeOrgStream(store) },
      );
      store.close();

      expect(sampled.inserted).toBe(ROWS / 2);
      expect(summary.successCount).toBe(ROWS / 2);
      expect(sampled.updated).toBe(ROWS - 1);
      expect(summary.errors).toEqual([]);
      expect((sampled.most - before) / MB).toBeLessThan(MOST_HEAP_MB_ALL);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 600_000);
});
