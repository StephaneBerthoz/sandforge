import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SasReferenceIdMappingStore } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  FROZEN_EARLIER_LOAD_OPEN,
  earlierLoadOpenBefore,
  refuseOnEarlierLoadOpen,
} from '../src/modules/frozendataset/earlierLoadOpen.js';
import { readLoadJobs } from '../src/modules/frozendataset/loadJobs.js';
import { updateRowsOf } from '../src/modules/forge/updatesSent.js';

/**
 * A Frozen load killed outright as one of its calls goes, in a process of its
 * own (`testing/frozenLoadKilled.ts`): the real loader, journal, adapter and
 * batch writer. Put in the journal's queue and left there, the line of the
 * call was still on its way to the disk as the call went; killed then, the
 * load left a call no journal named, whose records the next load wrote a
 * second time. A kill is no exception: it runs none of the `finally` that a
 * thrown error runs, and a test that throws proves nothing of it.
 */

/** The org the child's load writes to, as the sas names its files. */
const ORG = 'org-dev';

/** The folder of the command lines, the child's working folder inside the repository. */
const EXTENSION = resolve(__dirname, '..');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The id the child's org gives the job it opens. */
const JOB = '750000000000001AAA';

/** The child's load into a sas of its own, killed at `gesture`, its `n`-th call: how it ended, and the sas. */
function killedAt(
  gesture: number | 'create' | 'close' | 'break' | 'update',
): Promise<{ code: number | null; sasDir: string; stderr: string }> {
  const sasDir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-killed-'));
  dirs.push(sasDir);
  return new Promise((done, failed) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        join(__dirname, 'testing', 'frozenLoadKilled.ts'),
        sasDir,
        String(gesture),
      ],
      { cwd: EXTENSION, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', failed);
    child.once('close', (code) => done({ code, sasDir, stderr }));
  });
}

describe('a Frozen load killed as a call goes', () => {
  it.each([
    ['its first, before it named a record', 1, 'Account', 1, false],
    ['a later one, once its account answered', 2, 'Contact', 2, true],
  ])(
    'leaves its journal naming the call, %s, and the next load of the sas is refused for it',
    async (_name, n, objectApiName, rows, named) => {
      const { code, sasDir, stderr } = await killedAt(n);

      // Killed, not ended: no line of its own end, and no exit 0.
      expect(code).not.toBe(0);
      expect(stderr).not.toContain('Error');
      const store = new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
      const [stopped, ...more] = await store.stoppedCalls();
      expect(more).toEqual([]);
      expect(stopped?.call).toMatchObject({ objectApiName, rows });
      expect(stopped?.loadedAt !== undefined).toBe(named);

      const refused: unknown = await refuseOnEarlierLoadOpen(store, 'TGT').catch(
        (err: unknown) => err,
      );
      expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN });
    },
  );

  it('names a job the load closed as it was killed, which a removal or a reload reads back by its id', async () => {
    const { code, sasDir, stderr } = await killedAt('close');

    expect(code).not.toBe(0);
    expect(stderr).not.toContain('Error');
    const storeOf = () => new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
    const [stopped, ...more] = await storeOf().stoppedCalls();
    expect(more).toEqual([]);
    expect(stopped?.call).toMatchObject({ objectApiName: 'Contact', rows: 201, job: JOB });

    // The org ran the job on to its end.
    const ids = Array.from({ length: 201 }, (_, n) => `003${String(n + 1).padStart(12, '0')}AAA`);
    const conn = {
      bulk2: {
        job: () => ({
          check: async () => ({ state: 'JobComplete' }),
          getSuccessfulResults: async () => ids.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
          abort: async () => undefined,
        }),
      },
    };
    const jobs = await readLoadJobs(storeOf(), await storeOf().stoppedCalls(), conn);
    expect(jobs).toMatchObject([{ job: JOB, answered: true }]);

    // Named with its load: the removal takes them, and no load is refused for the job.
    const [load] = await storeOf().recordedLoads();
    expect([...(load?.mapping.values() ?? [])]).toEqual(expect.arrayContaining(ids));
    expect(load?.mapping.size).toBe(202);
    await expect(storeOf().stoppedCalls()).resolves.toEqual([]);
    await expect(earlierLoadOpenBefore(storeOf, 'TGT')).resolves.toBeUndefined();
  });

  it('names no call of a load killed as its job was created: the org writes nothing of a job never closed', async () => {
    const { code, sasDir } = await killedAt('create');

    expect(code).not.toBe(0);
    const store = new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
    await expect(store.stoppedCalls()).resolves.toEqual([]);
    // Its account is named all the same, for a removal to take.
    const [load] = await store.recordedLoads();
    expect(load?.created).toEqual([{ objectApiName: 'Account', referenceIds: ['Account-000001'] }]);
  });
});

describe('a Frozen load killed as it filled in a lookup of its records', () => {
  it('leaves its journal naming what it was sending them, for its removal to know them by', async () => {
    const { code, sasDir, stderr } = await killedAt('update');

    expect(code).not.toBe(0);
    expect(stderr).not.toContain('Error');
    const store = new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
    const [load] = await store.recordedLoads();
    const contacts = load?.created?.find((object) => object.objectApiName === 'Contact');
    expect(contacts?.referenceIds).toHaveLength(3);
    const [first, second] = ['Contact-000001', 'Contact-000002'].map((key) =>
      load?.mapping.get(key),
    );
    expect(load?.updatesSent).toEqual([
      {
        objectApiName: 'Contact',
        at: expect.any(String),
        rows: updateRowsOf([{ Id: first, ReportsToId: second }]),
      },
    ]);
    // It made no record no answer names: no load after it is refused for it.
    await expect(store.stoppedCalls()).resolves.toEqual([]);
  });
});

describe('a Frozen load whose connection dropped once a call was out', () => {
  it('goes on to its end, the call named with it, and the next load of the sas is refused until it is settled', async () => {
    const { code, sasDir, stderr } = await killedAt('break');

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    const storeOf = () => new SasReferenceIdMappingStore(sasDir, { orgId: ORG });
    const [stopped, ...more] = await storeOf().stoppedCalls();
    expect(more).toEqual([]);
    expect(stopped?.call).toMatchObject({ objectApiName: 'Contact', rows: 2, broke: true });
    // Two rows of three went in the call; the third was created by the one after it.
    const [load] = await storeOf().recordedLoads();
    expect(load?.created).toEqual([
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      { objectApiName: 'Contact', referenceIds: ['Contact-000003'] },
    ]);

    const refused = await earlierLoadOpenBefore(storeOf, 'TGT');
    expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN });
    expect(refused?.error.message).toContain(
      'sent a call that broke once it was out, of 2 Contact',
    );

    await storeOf().settleCall(stopped.call, stopped.loadedAt, 'sweep', new Date().toISOString());
    await expect(earlierLoadOpenBefore(storeOf, 'TGT')).resolves.toBeUndefined();
  });
});
