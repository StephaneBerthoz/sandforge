/**
 * A seed's call goes once its line is on the disk.
 *
 * Its comment said "Kept before it goes" above a line put in the file's queue
 * and left: the call went at once, and a run killed in between left a call no
 * line named, which no removal listed. Here the insert waits for the line:
 * each try of a REST call, the creation of a Bulk API job, and its close once
 * the line naming it by its id is written.
 *
 * Killed for real: a process of its own (`cli/testing/writeAheadProbe.ts`)
 * mounts the real store of the seeds and the real insert on an org that sends
 * itself SIGKILL the moment the gesture is entered. Then a new store reads
 * the folder, as `seed --remove … --sweep-list` reads the run's file: the
 * call it names under way is the one its listing names (`inFlightCall`).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CALL_PRINTS } from '../../core/common/callPrints.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { restCallsOpen } from '../sync/inFlightCall.js';
import { SyncRunCreations, type SyncRunCreationsDeps } from '../sync/SyncRunCreations.js';
import { seedInsert, type SeedInsertConnection } from './seedInsert.js';
import { nodeSeedRunCreations, SEED_RUNS_DIR, SeedRunCreations } from './SeedRunCreations.js';
import { seedInsertCalls } from './seedRunCalls.js';

const PROBE = resolve(__dirname, '..', '..', '..', 'cli', 'testing', 'writeAheadProbe.ts');
/** Long enough for tsx to start the probe on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;
/** The run, target and job the probe writes, as it names them. */
const RUN = 'write-ahead-run';
const TARGET = '00D000000000002AAA';
const JOB = '750000000000001AAA';

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'seed-write-ahead-'));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Run the probe's seed, which kills itself at `gesture`: how it ended. */
function killedAt(gesture: 'call' | 'create' | 'close') {
  const ran = spawnSync(process.execPath, ['--import', 'tsx', PROBE, 'seed', gesture, folder], {
    cwd: resolve(__dirname, '..', '..', '..'),
    encoding: 'utf8',
    timeout: STARTS_WITHIN,
  });
  return { signal: ran.signal, status: ran.status, stderr: ran.stderr };
}

/**
 * That the probe was killed at its gesture: by SIGKILL, as the platform says
 * it — Windows ends it outright, with an exit code and no signal —, never
 * having gone past it.
 */
function expectKilled(ended: {
  signal: NodeJS.Signals | null;
  status: number | null;
  stderr: string;
}) {
  expect(ended.stderr).not.toContain('never reached');
  if (process.platform === 'win32') expect(ended.status).not.toBe(0);
  else expect(ended.signal, ended.stderr).toBe('SIGKILL');
}

/** The run as a new store reads it from the folder, as its removal reads it. */
async function readBack() {
  const run = await nodeSeedRunCreations(folder).get(RUN);
  if (!run) throw new Error(`no run ${RUN} in ${folder}`);
  return run;
}

describe('a seed killed the moment its insert sends', () => {
  it('names the REST call it was killed in, every time: what its removal lists', async () => {
    for (let time = 1; time <= 2; time++) {
      rmSync(folder, { recursive: true, force: true });
      const ended = killedAt('call');
      expectKilled(ended);

      const run = await readBack();
      expect(run.created).toEqual([{ objectApiName: 'Contact', ids: expect.any(Array) }]);
      expect(restCallsOpen(run)).toEqual([
        { objectApiName: 'Contact', rows: 2, at: run.inFlight?.at },
      ]);
      // And what tells the records of that call, were the org to write them.
      expect(run[CALL_PRINTS]).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', at: run.inFlight?.at }),
      ]);
    }
  });

  it('names the Bulk API job it was killed creating', async () => {
    const ended = killedAt('create');
    expectKilled(ended);

    const run = await readBack();
    expect(restCallsOpen(run)).toEqual([
      { objectApiName: 'Contact', rows: 3, at: run.inFlight?.at },
    ]);
  });

  it('names by its id the Bulk API job it was killed closing, which its removal reads back', async () => {
    const ended = killedAt('close');
    expectKilled(ended);

    const run = await readBack();
    expect(run.jobs).toEqual([expect.objectContaining({ objectApiName: 'Contact', job: JOB })]);
  });
});

/** A disk in memory whose writes of a line the test names wait until it lets them go. */
function heldDisk(holds: (line: string) => boolean) {
  const files = new Map<string, string>();
  const held: Array<() => void> = [];
  const deps: SyncRunCreationsDeps = {
    storagePath: path.join(path.sep, 'storage'),
    runsDir: SEED_RUNS_DIR,
    readFile: async (filePath) => {
      const text = files.get(filePath);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (filePath, content) => {
      files.set(filePath, content);
    },
    appendFile: async (filePath, content) => {
      if (holds(content)) await new Promise<void>((resolve) => held.push(resolve));
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  };
  /** Let the writes held so far go, and wait for the insert to come to what it does next. */
  const release = async (): Promise<void> => {
    for (const go of held.splice(0)) go();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const lines = (): string[] => [...files.values()].join('').trim().split('\n');
  return { deps, release, lines };
}

/** Let the insert come to its next gesture: a few turns of the loop. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** An org that answers each REST call, its first try refused for a lock when told. */
function orgAnswering(lockedFirst = false) {
  const gestures: string[] = [];
  let made = 0;
  let tries = 0;
  const conn = {
    sobject: () => ({
      create: async (rows: unknown[]) => {
        gestures.push(`create ${rows.length}`);
        if (lockedFirst && tries++ === 0) {
          throw Object.assign(new Error('unable to obtain exclusive access to this record'), {
            errorCode: 'UNABLE_TO_LOCK_ROW',
          });
        }
        return rows.map(() => ({
          id: `003${String(++made).padStart(12, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
    }),
    // No duplicate rule watches the contacts.
    query: async () => ({ records: [] }),
    bulk2: {
      createJob: () => {
        gestures.push('createJob');
        let id: string | undefined;
        return {
          get id() {
            return id;
          },
          open: async () => {
            id = JOB;
            gestures.push('open');
          },
          uploadData: async () => {
            gestures.push('upload');
          },
          close: async () => {
            gestures.push('close');
          },
          abort: async () => {
            gestures.push('abort');
          },
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: 3 }),
          getAllResults: async () =>
            [1, 2, 3].map((n) => ({ success: true, id: `003${String(n).padStart(12, '0')}AAA` })),
        };
      },
    },
  };
  return { conn: conn as unknown as SeedInsertConnection, gestures };
}

const recorderOver = (disk: ReturnType<typeof heldDisk>) =>
  new SeedRunCreations(new SyncRunCreations(disk.deps)).recorder({
    runId: RUN,
    targetOrgId: TARGET,
  });

function insertOver(
  org: ReturnType<typeof orgAnswering>,
  disk: ReturnType<typeof heldDisk>,
  threshold = 10_000,
  recorder = recorderOver(disk),
) {
  const stop = new AbortController();
  return seedInsert({
    conn: org.conn,
    bulkThreshold: threshold,
    bulkManager: new BulkApiManager(),
    retry: new RetryableOperation({
      retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
      signal: stop.signal,
    }),
    signal: stop.signal,
    label: 'seed:execute op-1',
    log: () => undefined,
    onProgress: () => undefined,
    calls: seedInsertCalls(recorder),
  });
}

const contacts = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ LastName: `Contact ${n + 1}` }));

describe("a seed's call waits for its line in the run's file", () => {
  it('sends no REST call before its line is written, each call and each try', async () => {
    const disk = heldDisk((line) => line.includes('"sending"'));
    const org = orgAnswering(true);
    const inserting = insertOver(org, disk)('org', 'Contact', contacts(3), 2);

    await settle();
    expect(org.gestures).toEqual([]);
    await disk.release();
    // The first try, refused for a lock; the second waits for its own line.
    expect(org.gestures).toEqual(['create 2']);
    await disk.release();
    expect(org.gestures).toEqual(['create 2', 'create 2']);
    await disk.release();
    expect(org.gestures).toEqual(['create 2', 'create 2', 'create 1']);
    const result = await inserting;

    expect(result.successIds).toHaveLength(3);
    expect(disk.lines().filter((line) => line.includes('"sending"'))).toHaveLength(3);
  });

  it('creates no Bulk API job before its line is written, and closes none before the line naming it by its id is', async () => {
    const disk = heldDisk((line) => line.includes('"sending"'));
    const org = orgAnswering();
    const inserting = insertOver(org, disk, 2)('org', 'Contact', contacts(3), 200);

    await settle();
    expect(org.gestures).toEqual([]);
    await disk.release();
    expect(org.gestures).toEqual(['createJob', 'open', 'upload']);
    expect(disk.lines().some((line) => line.includes(JOB))).toBe(false);
    await disk.release();
    expect(org.gestures).toEqual(['createJob', 'open', 'upload', 'close']);
    await inserting;

    expect(disk.lines().filter((line) => line.includes('"sending"'))).toEqual([
      expect.not.stringContaining(JOB),
      expect.stringContaining(`"job":"${JOB}"`),
    ]);
  });
});

/** A disk in memory that refuses, as a full one does, each write `refuses` names. */
function refusingDisk(refuses: (line: string) => boolean) {
  const disk = heldDisk(() => false);
  const append = disk.deps.appendFile;
  disk.deps.appendFile = async (filePath, content) => {
    if (refuses(content)) {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    await append(filePath, content);
  };
  return disk;
}

const NOTE =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';

describe('a seed whose file refuses the line of a call', () => {
  it('sends neither that call nor any after it, stopped with what it wrote before and why', async () => {
    let sendings = 0;
    const disk = refusingDisk((line) => line.includes('"sending"') && ++sendings === 2);
    const org = orgAnswering();
    const insert = insertOver(org, disk);

    const result = await insert('org', 'Contact', contacts(5), 2);

    expect(org.gestures).toEqual(['create 2']);
    expect(result).toMatchObject({ stopped: true, stoppedBecause: NOTE });
    expect(result.successIds).toHaveLength(2);
    // The next insert sends nothing either.
    expect(await insert('org', 'Contact', contacts(1), 2)).toMatchObject({
      successIds: [],
      stopped: true,
    });
    expect(org.gestures).toEqual(['create 2']);
  });

  it('creates no Bulk API job whose line the disk refused', async () => {
    const disk = refusingDisk((line) => line.includes('"sending"'));
    const org = orgAnswering();

    const result = await insertOver(org, disk, 2)('org', 'Contact', contacts(3), 200);

    expect(org.gestures).toEqual([]);
    expect(result).toMatchObject({ successIds: [], stopped: true, stoppedBecause: NOTE });
  });

  it('aborts, never closed, a Bulk API job whose line naming it by its id the disk refused', async () => {
    const disk = refusingDisk((line) => line.includes(JOB));
    const org = orgAnswering();

    const result = await insertOver(org, disk, 2)('org', 'Contact', contacts(3), 200);

    expect(org.gestures).toEqual(['createJob', 'open', 'upload', 'abort']);
    expect(result).toMatchObject({ successIds: [], stopped: true, stoppedBecause: NOTE });
  });
});

/** Rows past every bound the write goes through: some 130,000 items are what a spread `push` takes. */
const VOLUME = 200_000;
const A_CALL = 200;
/** The most rows a write sends through REST: past them it opens a Bulk API job, one call. */
const A_WRITE = 10_000;

/** A disk whose write takes a turn of the loop, as a real one does, counting the calls' lines it holds. */
function countingDisk() {
  const disk = heldDisk(() => false);
  const append = disk.deps.appendFile;
  let sendings = 0;
  disk.deps.appendFile = async (filePath, content) => {
    await new Promise((resolve) => setImmediate(resolve));
    await append(filePath, content);
    sendings += content.split('"sending"').length - 1;
  };
  return { disk, sendings: () => sendings };
}

describe('a seed of 200,000 records', () => {
  it('has the line of each of its 1,000 calls on the disk before the call leaves, and names every record it created', async () => {
    const { disk, sendings } = countingDisk();
    const org = orgAnswering();
    /** What the disk held as each call left. */
    const heldAtCall: number[] = [];
    const conn: SeedInsertConnection = {
      ...org.conn,
      sobject: (name) => ({
        create: (rows, options) => {
          heldAtCall.push(sendings());
          return org.conn.sobject(name).create(rows, options);
        },
      }),
    };

    const recorder = recorderOver(disk);
    const insert = insertOver({ ...org, conn }, disk, 10_000, recorder);
    let created = 0;
    for (let written = 0; written < VOLUME; written += A_WRITE) {
      created += (await insert('org', 'Contact', contacts(A_WRITE), A_CALL)).successIds.length;
    }

    // The run's end waits for the last line, as the seed's does.
    if (!recorder.unwritten) throw new Error('the recorder says nothing of its last line');
    expect(await recorder.unwritten()).toBeUndefined();

    expect(created).toBe(VOLUME);
    expect(heldAtCall).toEqual(Array.from({ length: VOLUME / A_CALL }, (_, call) => call + 1));
    // Read as its removal reads it: every record named, no call left open.
    const run = await new SeedRunCreations(new SyncRunCreations(disk.deps)).get(RUN);
    if (!run) throw new Error(`no run ${RUN} on the disk`);
    const ids = run.created.flatMap((object) => object.ids);
    expect(ids).toHaveLength(VOLUME);
    expect(new Set(ids).size).toBe(VOLUME);
    expect(restCallsOpen(run)).toEqual([]);
  });
});
