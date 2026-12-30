import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { cpuTimer } from '../../test/cpuTime.js';
import { SeedRunCreations } from '../seed/SeedRunCreations';
import { SyncRunCreations, readRunFile, type SyncRunCreationsDeps } from './SyncRunCreations';

/*
 * The file of a run at a hundred thousand lines: two for each call, the one
 * written before it goes, which the call waits for, and its answer's.
 */

const CALLS = 50_000;
/** Ample for a slow runner, in the processor's time: each part takes one or two seconds on a laptop. */
const WITHIN_MS = 20_000;
const MB = 1024 * 1024;

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const second = (n: number): string => new Date(Date.UTC(2026, 9, 14) + n * 1000).toISOString();

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
/** What the heap holds once what nothing reads any more is gone. */
const heapHeld = (): number => {
  collect();
  return process.memoryUsage().heapUsed;
};

describe('the file of a run at a hundred thousand lines', () => {
  let folder: string;
  let descriptor: number;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-run-volume-'));
    descriptor = openSync(join(folder, 'run'), 'a+');
  });

  afterEach(() => {
    closeSync(descriptor);
    rmSync(folder, { recursive: true, force: true });
  });

  /** A disk of one file, kept open: what a line costs is the module's, not the system's. */
  const disk = (): SyncRunCreationsDeps => ({
    storagePath: folder,
    readFile: async (path) => {
      // No removal of the run was made: the file it would leave is not there.
      if (path.endsWith('.removal.json')) {
        throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
      }
      return readFileSync(join(folder, 'run'), 'utf8');
    },
    writeFile: async () => undefined,
    appendFile: async (_path, content) => void writeSync(descriptor, content),
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  });

  it('is written a call at a time, by a Sync run, and read back in linear time, the memory of what it wrote given back', async () => {
    const store = new SyncRunCreations(disk());
    const recorder = store.recorder({
      runId: 'run-1',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    const before = heapHeld();
    const worked = cpuTimer();

    for (let n = 0; n < CALLS; n++) {
      const ids = [fakeId('001', n)];
      await recorder.sending?.('Account', 1);
      recorder.answered?.('Account', ids);
      recorder.noteUnanswered?.('Account', ids);
    }
    expect(await recorder.flush()).toBeUndefined();

    expect(worked()).toBeLessThan(WITHIN_MS);
    // It holds nothing of a call answered: the lines alone, kept, weigh 17 MB.
    expect(heapHeld() - before).toBeLessThan(4 * MB);
    const lines = readFileSync(join(folder, 'run'), 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(1 + 2 * CALLS);

    const read = cpuTimer();
    const run = await store.get('run-1');
    expect(read()).toBeLessThan(WITHIN_MS);
    expect(run?.created[0]?.ids).toHaveLength(CALLS);
    expect(run?.inFlight).toBeUndefined();
  });

  it('is written so by a Seed run too, which holds the ids it noted and no more', async () => {
    const recorder = new SeedRunCreations(new SyncRunCreations(disk())).recorder({
      runId: 'run-1',
      targetOrgId: 'tgt-org',
    });
    const before = heapHeld();
    const worked = cpuTimer();

    for (let n = 0; n < CALLS; n++) {
      await recorder.sending('Account', 1);
      recorder.answered('Account', [fakeId('001', n)]);
    }
    expect(await recorder.unwritten?.()).toBeUndefined();

    expect(worked()).toBeLessThan(WITHIN_MS);
    // The ids alone, 8 MB of them, which the run's end tells from new ones.
    expect(heapHeld() - before).toBeLessThan(14 * MB);
    expect(readRunFile(readFileSync(join(folder, 'run'), 'utf8'))?.created[0]?.ids).toHaveLength(
      CALLS,
    );
  });

  it('is read back in linear time when each call broke, and when a sweep settled each', () => {
    // Each looked for among all the calls that broke, twenty thousand of them
    // took four minutes, and the list of runs waited for them.
    const head = JSON.stringify({
      run: {
        runId: 'run-1',
        configId: 'cfg-1',
        configName: 'Accounts',
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        startedAt: second(0),
        answersNameJobs: true,
      },
    });
    const broken = Array.from({ length: CALLS }, (_, n) => {
      const call = { object: 'Account', rows: 200, at: second(n) };
      return [{ sending: call }, { broken: { ...call, brokeAt: second(n) } }];
    }).flat();
    const settled = Array.from({ length: CALLS }, (_, n) => ({
      callSettled: { object: 'Account', at: second(n), by: 'sweep', settledAt: second(CALLS) },
    }));
    const text = (lines: readonly unknown[]) =>
      [head, ...lines.map((line) => JSON.stringify(line))].join('\n');
    const worked = cpuTimer();

    expect(readRunFile(text(broken))?.brokenCalls).toHaveLength(CALLS);
    // All but the last, which stays open.
    const run = readRunFile(text([...broken, ...settled.slice(0, -1)]));
    expect(run?.brokenCalls).toEqual([
      { objectApiName: 'Account', rows: 200, at: second(CALLS - 1) },
    ]);

    expect(worked()).toBeLessThan(2 * WITHIN_MS);
  });
});
