import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeSeedRunCreations } from '../seed/SeedRunCreations.js';
import { earlierRunsOfTarget } from './earlierRunsOfTarget.js';
import { nodeSyncRunCreations, type SyncRunKept } from './SyncRunCreations.js';

const A1 = '001000000000001AAA';
const AT = '2026-12-01T10:00:00.000Z';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-earlier-runs-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('earlierRunsOfTarget', () => {
  it('gives the earlier runs of every module on the target, and keeps what is noted on each with its own', async () => {
    const syncs = nodeSyncRunCreations(dir);
    const seeds = nodeSeedRunCreations(dir);
    const seeded = (runId: string, targetOrgId: string, startedAt: string) =>
      seeds.record({
        runId,
        targetOrgId,
        startedAt,
        status: 'success',
        objectResults: [{ objectApiName: 'Account', createdIds: [A1] }],
      });
    await seeded('seed-before', 'TGT', AT);
    await seeded('seed-elsewhere', 'OTHER', AT);
    await seeded('seed-after', 'TGT', '2026-12-01T12:00:00.000Z');
    for (const [runId, startedAt] of [
      ['sync-before', '2026-12-01T10:30:00.000Z'],
      ['sync-run', '2026-12-01T11:00:00.000Z'],
    ]) {
      const recorder = syncs.recorder({
        runId,
        configId: 'cfg',
        configName: 'cfg',
        sourceOrgId: 'SRC',
        targetOrgId: 'TGT',
        startedAt,
      });
      recorder.note('Account', [A1]);
      await recorder.end({ status: 'success' });
      await recorder.flush();
    }

    const run = (await syncs.get('sync-run')) as SyncRunKept;
    const { earlierRuns, updateRemoval } = await earlierRunsOfTarget(run, syncs, [seeds]);

    expect(earlierRuns.map(({ runId }) => runId)).toEqual(['sync-before', 'seed-before']);
    for (const runId of ['sync-before', 'seed-before', 'sync-run']) {
      await updateRemoval(runId, (state) => ({ ...state, removalStamps: { [A1]: AT } }));
    }
    const noted = { removalStamps: { [A1]: AT } };
    expect((await syncs.get('sync-before'))?.removal).toMatchObject(noted);
    expect((await syncs.get('sync-run'))?.removal).toMatchObject(noted);
    expect((await seeds.get('seed-before'))?.removal).toMatchObject(noted);
    expect(await syncs.get('seed-before')).toBeUndefined();
  });

  it('goes on without the runs of a module that cannot be read', async () => {
    const syncs = nodeSyncRunCreations(dir);
    const run = { runId: 'r', targetOrgId: 'TGT', startedAt: AT } as SyncRunKept;
    const broken = {
      list: () => Promise.reject(new Error('EACCES')),
      updateRemoval: () => Promise.reject(new Error('EACCES')),
    };
    await expect(earlierRunsOfTarget(run, syncs, [broken])).resolves.toMatchObject({
      earlierRuns: [],
    });
  });
});
