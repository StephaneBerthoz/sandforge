/**
 * A Sync call goes once its line is on the disk.
 *
 * The run's recorder put each line in its file's queue and the writer sent the
 * call at once: a run killed in between left a call its file did not name,
 * and the next run of the configuration, refused only for a call it named,
 * copied its rows a second time. Here the writer waits for the line: each try
 * of a REST call, the creation of a Bulk API job, and its close once the line
 * naming it by its id is written.
 *
 * Killed for real: a process of its own (`cli/testing/writeAheadProbe.ts`)
 * mounts the real store of the runs and the real writer on an org that sends
 * itself SIGKILL the moment the gesture is entered, which runs no `finally`
 * and lets no queued write go. Then a new store reads the folder, as the next
 * run reads it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join, resolve } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { CALL_PRINTS } from '../../core/common/callPrints.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { MAY_HAVE_BEEN_DONE } from '../../core/engine/brokenCall.js';
import { sendUntilAnswered } from '../../core/engine/sameSentTwice.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { answeredInOrder } from './callPlaces.js';
import { earlierRunsOpen } from './earlierRunOpen.js';
import { restCallsOpen } from './inFlightCall.js';
import {
  nodeSyncRunCreations,
  SyncRunCreations,
  type SyncRunCreationsDeps,
  type SyncRunKept,
} from './SyncRunCreations.js';
import { syncOverwriteKeeper, type SyncOverwriteKeeper } from './syncOverwrites.js';
import { WriteCancelledError } from './WriteCancelledError.js';

const PROBE = resolve(__dirname, '..', '..', '..', 'cli', 'testing', 'writeAheadProbe.ts');
/** Long enough for tsx to start the probe on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;
/** The run, configuration, orgs and job the probe writes, as it names them. */
const RUN = 'write-ahead-run';
const CONFIGURATION = 'write-ahead';
const SOURCE = '00D000000000001AAA';
const TARGET = '00D000000000002AAA';
const JOB = '750000000000001AAA';

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sync-write-ahead-'));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Run the probe, which kills itself at `gesture`: how it ended. */
function killedAt(writer: 'sync' | 'seed' | 'sync-line', gesture: 'call' | 'create' | 'close') {
  const ran = spawnSync(process.execPath, ['--import', 'tsx', PROBE, writer, gesture, folder], {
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

/** The run as a new store reads it from the folder: the next run's reading. */
async function readBack() {
  const run = await nodeSyncRunCreations(folder).get(RUN);
  if (!run) throw new Error(`no run ${RUN} in ${folder}`);
  return run;
}

/** What the next run of the configuration finds open in `runs`, of the contacts it inserts. */
function openIn(runs: readonly SyncRunKept[]) {
  return earlierRunsOpen({
    runs,
    configId: CONFIGURATION,
    sourceOrgId: SOURCE,
    target: { targetOrgId: TARGET, targetOrganizationId: TARGET },
    inserts: ['Contact'],
    pairs: new Map(),
    pathOf: (runId) => runId,
  }).map(({ objectApiName, rows, why }) => ({ objectApiName, rows, why }));
}

/** {@link openIn} of the runs kept in the folder. */
const openForTheNextRun = async () => openIn(await nodeSyncRunCreations(folder).list());

describe('a Sync run killed the moment its writer sends', () => {
  it('names the REST call it was killed in, every time, and the next run of the configuration finds it open', async () => {
    for (let time = 1; time <= 2; time++) {
      rmSync(folder, { recursive: true, force: true });
      const ended = killedAt('sync', 'call');
      expectKilled(ended);

      const run = await readBack();
      // The first call of two answered, the second named, under way.
      expect(run.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 2 });
      expect(restCallsOpen(run)).toEqual([
        { objectApiName: 'Contact', rows: 2, at: run.inFlight?.at },
      ]);
      // And what tells the records of that call, were the org to write them.
      expect(run[CALL_PRINTS]).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', at: run.inFlight?.at }),
      ]);
      expect(run.created).toEqual([{ objectApiName: 'Contact', ids: expect.any(Array) }]);
      expect(await openForTheNextRun()).toEqual([
        { objectApiName: 'Contact', rows: 2, why: 'call' },
        { objectApiName: 'Contact', rows: 2, why: 'unpaired' },
      ]);
    }
  });

  it('names the Bulk API job it was killed creating', async () => {
    const ended = killedAt('sync', 'create');
    expectKilled(ended);

    const run = await readBack();
    expect(run.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 3 });
    expect(run.inFlight?.job).toBeUndefined();
    expect(await openForTheNextRun()).toEqual([{ objectApiName: 'Contact', rows: 3, why: 'call' }]);
  });

  it('names by its id the Bulk API job it was killed closing, which the org then writes', async () => {
    const ended = killedAt('sync', 'close');
    expectKilled(ended);

    const run = await readBack();
    expect(run.jobs).toEqual([expect.objectContaining({ objectApiName: 'Contact', job: JOB })]);
    expect(await openForTheNextRun()).toEqual([{ objectApiName: 'Contact', rows: 3, why: 'job' }]);
  });
});

/** A disk in memory whose writes of a line the test names wait until it lets them go. */
function heldDisk(holds: (line: string) => boolean) {
  const files = new Map<string, string>();
  const held: Array<() => void> = [];
  const deps: SyncRunCreationsDeps = {
    storagePath: path.join(path.sep, 'storage'),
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
  /** Let the writes held so far go, and wait for the writer to come to what it does next. */
  const release = async (): Promise<void> => {
    for (const go of held.splice(0)) go();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const lines = (): string[] => [...files.values()].join('').trim().split('\n');
  return { deps, held, release, lines };
}

/** Let the writer come to its next gesture: a few turns of the loop. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/**
 * An org that answers each REST call, its first try refused for a lock when
 * told, and keeps what it was sent; a job's upload or close breaks when told.
 */
function orgAnswering(lockedFirst = false, breaksAt?: 'upload' | 'close') {
  const gestures: string[] = [];
  const jobGesture = async (gesture: string): Promise<void> => {
    gestures.push(gesture);
    if (gesture === breaksAt) throw new Error('read ECONNRESET');
  };
  let made = 0;
  let tries = 0;
  const connection = {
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
      update: async (rows: Array<{ Id: string }>) => {
        gestures.push(`update ${rows.length}`);
        return rows.map((row) => ({ id: row.Id, success: true, errors: [] }));
      },
    }),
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
          uploadData: () => jobGesture('upload'),
          close: () => jobGesture('close'),
          abort: async () => {
            gestures.push('abort');
          },
          check: async () => ({ id: JOB, state: 'JobComplete', numberRecordsProcessed: 3 }),
          getAllResults: async () => ({
            successfulResults: [1, 2, 3].map((n) => ({
              sf__Id: `003${String(n).padStart(12, '0')}AAA`,
              sf__Created: 'true',
              LastName: `Contact ${n}`,
            })),
            failedResults: [],
            unprocessedRecords: [],
          }),
        };
      },
    },
  };
  return { connection: connection as unknown as Connection, gestures };
}

const recorderOver = (disk: ReturnType<typeof heldDisk>) =>
  new SyncRunCreations(disk.deps).recorder({
    runId: RUN,
    configId: CONFIGURATION,
    configName: 'Write ahead',
    sourceOrgId: SOURCE,
    targetOrgId: TARGET,
  });

function writerOver(
  org: ReturnType<typeof orgAnswering>,
  disk: ReturnType<typeof heldDisk>,
  threshold = 10_000,
  recorder = recorderOver(disk),
  overwrites?: SyncOverwriteKeeper,
) {
  return new BulkDataWriter({
    connection: org.connection,
    bulkExecutor: new BulkApiExecutor(threshold),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    calls: syncWriterCalls(recorder, overwrites),
  });
}

const contacts = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ LastName: `Contact ${n + 1}` }));

describe("a Sync call waits for its line in the run's file", () => {
  it('sends no REST call before its line is written, each call and each try', async () => {
    const disk = heldDisk((line) => line.includes('"sending"'));
    const org = orgAnswering(true);
    // With the write's own hooks beside the run's, as a Sync write hands
    // them (`callsAtPlaces`): the call waits for the run's line all the same.
    const writing = writerOver(org, disk).insert(
      'Contact',
      contacts(3),
      2,
      answeredInOrder(() => undefined),
    );

    await settle();
    expect(org.gestures).toEqual([]);
    await disk.release();
    // The first try, refused for a lock; the second waits for its own line.
    expect(org.gestures).toEqual(['create 2']);
    await disk.release();
    expect(org.gestures).toEqual(['create 2', 'create 2']);
    await disk.release();
    expect(org.gestures).toEqual(['create 2', 'create 2', 'create 1']);
    const outcomes = await writing;

    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    expect(disk.lines().filter((line) => line.includes('"sending"'))).toHaveLength(3);
  });

  it('creates no Bulk API job before its line is written, and closes none before the line naming it by its id is', async () => {
    const disk = heldDisk((line) => line.includes('"sending"'));
    const org = orgAnswering();
    const writing = writerOver(org, disk, 2).insert('Contact', contacts(3), 200);

    await settle();
    expect(org.gestures).toEqual([]);
    await disk.release();
    // Opened and uploaded: nothing of it is written until it is closed.
    expect(org.gestures).toEqual(['createJob', 'open', 'upload']);
    expect(disk.lines().some((line) => line.includes(JOB))).toBe(false);
    await disk.release();
    expect(org.gestures).toEqual(['createJob', 'open', 'upload', 'close']);
    await writing;

    expect(disk.lines().filter((line) => line.includes('"sending"'))).toEqual([
      expect.not.stringContaining(JOB),
      expect.stringContaining(`"job":"${JOB}"`),
    ]);
  });
});

/** A disk in memory that refuses, as a full one does, each write `refuses` names, counted from 1. */
function refusingDisk(refuses: (line: string, write: number) => boolean) {
  const disk = heldDisk(() => false);
  let writes = 0;
  const append = disk.deps.appendFile;
  disk.deps.appendFile = async (filePath, content) => {
    if (refuses(content, ++writes)) {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    await append(filePath, content);
  };
  return disk;
}

/** The second call's line, the run's file begun: what a disk filled during the run refuses. */
const secondSending = () => {
  let sendings = 0;
  return (line: string) => line.includes('"sending"') && ++sendings === 2;
};

describe('the Bulk API job of a Sync run that ended', () => {
  /** What the next run of the configuration finds open of a run whose job broke at `breaksAt`, once it ended. */
  async function openAfter(breaksAt: 'upload' | 'close', rows: number) {
    const disk = heldDisk(() => false);
    const org = orgAnswering(false, breaksAt);
    const recorder = recorderOver(disk);
    await expect(
      writerOver(org, disk, 2, recorder).insert('Contact', contacts(rows), 200),
    ).rejects.toThrow('ECONNRESET');
    await recorder.end({ status: 'failure' });
    await recorder.flush();
    const run = await new SyncRunCreations(disk.deps).get(RUN);
    if (!run) throw new Error('kept no run');
    return { gestures: org.gestures, open: openIn([run]), run };
  }

  it.each([
    ['in one upload', 3],
    ['read in chunks', 10_001],
  ])(
    'is not named once its upload broke, sent %s: aborted, it wrote nothing',
    async (_how, rows) => {
      const { gestures, open, run } = await openAfter('upload', rows);

      expect(gestures).toEqual(['createJob', 'open', 'upload', 'abort']);
      expect(run.jobs).toBeUndefined();
      expect(open).toEqual([]);
    },
  );

  it('stays named when its close broke: the org may write it, and the next run is refused for it', async () => {
    const { gestures, open } = await openAfter('close', 3);

    expect(gestures).toEqual(['createJob', 'open', 'upload', 'close']);
    expect(open).toEqual([{ objectApiName: 'Contact', rows: 3, why: 'job' }]);
  });
});

describe('a Sync run whose file refuses the line of a call', () => {
  it('sends neither that call nor any after it, its write stopped with what it wrote before and why', async () => {
    const disk = refusingDisk(secondSending());
    const org = orgAnswering();
    const writer = writerOver(org, disk);

    const stopped = await writer.insert('Contact', contacts(5), 2).catch((err: unknown) => err);

    expect(org.gestures).toEqual(['create 2']);
    expect(stopped).toBeInstanceOf(WriteCancelledError);
    const cut = stopped as WriteCancelledError;
    expect(cut.written.map((outcome) => outcome.success)).toEqual([true, true]);
    expect(cut.notes).toEqual([
      "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
        'device, write): the call was not sent, nor any after it, and the run stopped there.',
    ]);
    // The next object's write sends nothing either.
    await expect(writer.insert('Account', contacts(1), 2)).rejects.toThrow(WriteCancelledError);
    expect(org.gestures).toEqual(['create 2']);
  });

  it('sends no update whose line the disk refused, once the file is begun', async () => {
    // An insert begins the file; the update's `writing` line is the one refused.
    const disk = refusingDisk((line) => line.includes('"writing"'));
    const org = orgAnswering();
    const writer = writerOver(org, disk);
    await writer.insert('Contact', contacts(1), 2);

    await expect(
      writer.update('Contact', [{ Id: '003000000000001AAA', LastName: 'Again' }], 2),
    ).rejects.toThrow("The run's file could not take the line of a call of Contact");

    expect(org.gestures).toEqual(['create 1']);
  });

  it.each([
    ['a REST call whose line is refused', '"writing"', 10_000],
    ['a REST call whose records could not be named', '"overwriting"', 10_000],
    ['a Bulk API job whose line is refused', '"writing"', 1],
  ])('counts no record written over by %s: none was sent', async (_what, refuses, threshold) => {
    const disk = refusingDisk((line) => line.includes(refuses));
    const org = orgAnswering();
    const recorder = recorderOver(disk);
    const ids = ['003000000000001AAA', '003000000000002AAA'];
    const writer = writerOver(
      org,
      disk,
      threshold,
      recorder,
      syncOverwriteKeeper({
        query: async () => ids.map((Id) => ({ Id, LastName: 'Before' })),
        backup: { id: 'sync-before-run-1', keep: async () => undefined },
        recorder,
      }),
    );
    // Begins the file, or the first line that writes over a record does.
    recorder.note('Account', ['001000000000001AAA']);

    await writer
      .update(
        'Contact',
        ids.map((Id) => ({ Id, LastName: 'After' })),
        200,
      )
      .catch(() => undefined);

    expect(org.gestures).toEqual([]);
    expect(recorder.overwrittenCount?.()).toBe(0);
  });

  it('sends no update again whose line the disk refused, and keeps its records for written over: its first send may have done it', async () => {
    let writings = 0;
    const disk = refusingDisk((line) => line.includes('"writing"') && ++writings > 1);
    const org = orgAnswering();
    const recorder = recorderOver(disk);
    const ids = ['003000000000001AAA', '003000000000002AAA'];
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    let sends = 0;
    const send = async (): Promise<never> => {
      sends++;
      throw lost;
    };
    const update = (): Promise<never> =>
      sendUntilAnswered(send, { sameTwice: true, wait: async () => undefined });
    const writer = writerOver(
      { ...org, connection: { sobject: () => ({ update }) } as unknown as Connection },
      disk,
      10_000,
      recorder,
      syncOverwriteKeeper({
        query: async () => ids.map((Id) => ({ Id, LastName: 'Before' })),
        backup: { id: 'sync-before-run-1', keep: async () => undefined },
        recorder,
      }),
    );
    recorder.note('Account', ['001000000000001AAA']);

    const rows = ids.map((Id) => ({ Id, LastName: 'After' }));
    const outcomes = await writer.update('Contact', rows, 200);

    expect(sends).toBe(1);
    expect(outcomes.map(({ errors }) => errors[0])).toEqual([
      expect.stringContaining(MAY_HAVE_BEEN_DONE),
      expect.stringContaining(MAY_HAVE_BEEN_DONE),
    ]);
    expect(recorder.overwrittenCount?.()).toBe(2);
    // Nor does any call go after it.
    await expect(writer.update('Contact', rows, 200)).rejects.toThrow(WriteCancelledError);
    expect(sends).toBe(1);
  });

  it('counts no record written over by a job aborted because its line naming it by its id was refused', async () => {
    const disk = refusingDisk((line) => line.includes(JOB));
    const org = orgAnswering();
    const recorder = recorderOver(disk);
    const held = [1, 2, 3].map((n) => ({
      Id: `003${String(n).padStart(12, '0')}AAA`,
      Ext__c: `k-${n}`,
      LastName: 'Before',
    }));
    const writer = writerOver(
      org,
      disk,
      2,
      recorder,
      syncOverwriteKeeper({
        query: async () => held.map((row) => ({ ...row })),
        backup: { id: 'sync-before-run-1', keep: async () => undefined },
        recorder,
      }),
    );

    await writer
      .upsert(
        'Contact',
        'Ext__c',
        held.map(({ Ext__c }) => ({ Ext__c, LastName: 'After' })),
        200,
      )
      .catch(() => undefined);

    expect(org.gestures).toEqual(['createJob', 'open', 'upload', 'abort']);
    expect(recorder.overwrittenCount?.()).toBe(0);
  });

  it('creates no Bulk API job whose line the disk refused', async () => {
    const disk = refusingDisk((line) => line.includes('"sending"'));
    const org = orgAnswering();

    await expect(writerOver(org, disk, 2).insert('Contact', contacts(3), 200)).rejects.toThrow(
      WriteCancelledError,
    );

    expect(org.gestures).toEqual([]);
  });

  it('aborts, never closed, a Bulk API job whose line naming it by its id the disk refused', async () => {
    const disk = refusingDisk((line) => line.includes(JOB));
    const org = orgAnswering();

    const stopped = await writerOver(org, disk, 2)
      .insert('Contact', contacts(3), 200)
      .catch((err: unknown) => err);

    expect(org.gestures).toEqual(['createJob', 'open', 'upload', 'abort']);
    expect((stopped as WriteCancelledError).written).toEqual([]);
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

describe('a Sync write of 200,000 records', () => {
  it('has the line of each of its 1,000 calls on the disk before the call leaves, and names every record it created', async () => {
    const { disk, sendings } = countingDisk();
    const org = orgAnswering();
    /** What the disk held as each call left. */
    const heldAtCall: number[] = [];
    const answering = org.connection.sobject('Contact');
    const connection = {
      sobject: () => ({
        create: (rows: Record<string, unknown>[]) => {
          heldAtCall.push(sendings());
          return answering.create(rows);
        },
      }),
    } as unknown as Connection;

    const recorder = recorderOver(disk);
    const writer = writerOver({ ...org, connection }, disk, 10_000, recorder);
    let created = 0;
    for (let written = 0; written < VOLUME; written += A_WRITE) {
      const outcomes = await writer.insert('Contact', contacts(A_WRITE), A_CALL);
      created += outcomes.filter((outcome) => outcome.success).length;
    }

    // The run's end waits for the last line, as Sync's does.
    expect(await recorder.flush()).toBeUndefined();

    expect(created).toBe(VOLUME);
    expect(heldAtCall).toEqual(Array.from({ length: VOLUME / A_CALL }, (_, call) => call + 1));
    // Read as the next run and its removal read it: every record named, no call left open.
    const run = await new SyncRunCreations(disk.deps).get(RUN);
    if (!run) throw new Error(`no run ${RUN} on the disk`);
    const ids = run.created.flatMap((object) => object.ids);
    expect(ids).toHaveLength(VOLUME);
    expect(new Set(ids).size).toBe(VOLUME);
    expect(restCallsOpen(run)).toEqual([]);
  });
});
