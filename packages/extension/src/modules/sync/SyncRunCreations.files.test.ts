import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEED_RUNS_DIR } from '../seed/SeedRunCreations';
import { SYNC_LINKS_DIR } from './SyncIdMap';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from './SyncRunCreations';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const start = (runId: string) => ({
  runId,
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  startedAt: '2026-10-14T08:00:00.000Z',
});

const modeOf = (target: string): number => statSync(target).mode & 0o777;

// The run files name the records each run created and the org it wrote them
// to: made as the umask left them, 755 and 644, every local user read them.
describe.skipIf(process.platform === 'win32')('the runs’ files on disk', () => {
  let storage: string;

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'sandforge-run-files-'));
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('keeps each run’s file, what its removals did and the links of its configuration their owner’s alone, in folders their owner’s alone', async () => {
    const store = nodeSyncRunCreations(storage);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.end({ status: 'success' });
    await store.updateRemoval('run-1', () => ({ removalLeft: [] }));
    await store
      .idMap()
      .record('cfg-1', { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' }, 'Account', [
        [fakeId('001', 7), fakeId('001', 1)],
      ]);

    const runs = join(storage, SYNC_RUNS_DIR);
    expect(modeOf(runs)).toBe(0o700);
    expect(modeOf(join(runs, 'run-1.ndjson'))).toBe(0o600);
    expect(modeOf(join(runs, 'run-1.removal.json'))).toBe(0o600);
    const links = join(storage, SYNC_LINKS_DIR);
    expect(modeOf(links)).toBe(0o700);
    expect(modeOf(join(links, 'cfg-1.ndjson'))).toBe(0o600);
  });

  it('shuts the folder of runs an earlier version left open as the next run writes, the files it holds with it', async () => {
    const runs = join(storage, SYNC_RUNS_DIR);
    mkdirSync(runs);
    chmodSync(runs, 0o755);
    writeFileSync(join(runs, 'run-0.ndjson'), '', { mode: 0o644 });

    const recorder = nodeSyncRunCreations(storage).recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.flush();

    expect(modeOf(runs)).toBe(0o700);
  });

  it('shuts the folder of Seed runs an earlier version left open as soon as its runs are listed', async () => {
    const runs = join(storage, SEED_RUNS_DIR);
    mkdirSync(runs);
    chmodSync(runs, 0o755);
    writeFileSync(join(runs, 'seed-0.ndjson'), '', { mode: 0o644 });

    await nodeSyncRunCreations(storage, SEED_RUNS_DIR).list();

    expect(modeOf(runs)).toBe(0o700);
  });

  it('never shuts the folder of a run file it is handed, which is the user’s, only what it writes there', async () => {
    const mine = join(storage, 'my-folder');
    mkdirSync(mine);
    chmodSync(mine, 0o755);
    const recorder = nodeSyncRunCreations(storage).recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.end({ status: 'success' });
    copyFileSync(join(storage, SYNC_RUNS_DIR, 'run-1.ndjson'), join(mine, 'run-1.ndjson'));

    const handed = nodeSyncRunCreations(mine, '');
    expect((await handed.list()).map((run) => run.runId)).toEqual(['run-1']);
    await handed.updateRemoval('run-1', () => ({ removalLeft: [] }));

    expect(modeOf(mine)).toBe(0o755);
    expect(modeOf(join(mine, 'run-1.removal.json'))).toBe(0o600);
  });
});
