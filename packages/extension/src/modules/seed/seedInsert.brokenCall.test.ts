/**
 * A REST call that broke once it was out — a connection reset — named in the
 * run's file past the calls after it and the run's end, through the real
 * insert and the real store of the runs: its `sending` line alone named it,
 * which the next call's line took the place of, and the run's end hid. Its
 * removal named no call and ended on 0, the org holding up to its rows.
 */
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedInsert } from './seedInsert.js';
import { nodeSeedRunCreations, SEED_RUNS_DIR, type SeedRunRecorder } from './SeedRunCreations.js';
import { nodeSyncRunCreations } from '../sync/SyncRunCreations.js';
import {
  orgClock,
  restCallUnderWay,
  restCallsOpen,
  sweepInputOfRun,
} from '../sync/inFlightCall.js';
import type { SweepInput } from '../forge/ForgeRunSweep.js';
import { seedInsertCalls, seedWriterCalls } from './seedRunCalls.js';
import { BulkDataWriter } from '../sync/BulkDataWriter.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';

/** `count` records, each a name of its own. */
function records(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({ LastName: `Row ${i}` }));
}

/** A socket error as node-fetch hands it on, with the system error's code. */
function fetchError(code: string): Error {
  return Object.assign(new Error(`request to the org failed, reason: ${code}`), {
    name: 'FetchError',
    type: 'system',
    code,
    errno: code,
  });
}

/**
 * The run's insert into an org whose calls, counted from 1, break once out
 * when `breaks` says so, and create every record otherwise.
 */
function insertBreaking(recorder: SeedRunRecorder, breaks: (call: number) => boolean) {
  let calls = 0;
  let made = 0;
  return seedInsert({
    conn: {
      sobject: () => ({
        create: async (rows) => {
          calls++;
          if (breaks(calls)) throw fetchError('ECONNRESET');
          return rows.map(() => ({
            success: true,
            id: `003${String(++made).padStart(12, '0')}AAA`,
          }));
        },
      }),
      query: async () => ({ records: [] }),
      bulk2: {
        createJob: () => {
          throw new Error('a seed under the threshold opens no job');
        },
      },
    },
    bulkThreshold: 200,
    bulkManager: new BulkApiManager(5),
    retry: new RetryableOperation({ retryConfig: { maxRetries: 0 } }),
    signal: new AbortController().signal,
    label: 'seed:execute op-1',
    log: () => {},
    onProgress: () => {},
    // As the panel's run and the command line's hand the recorder on.
    calls: seedInsertCalls(recorder),
  });
}

describe('a Seed run whose REST call broke once out', () => {
  /** The run of `runId` as a removal reads it: a store of its own, as a new process. */
  const readBack = (dir: string, runId: string) => nodeSeedRunCreations(dir).get(runId);

  it('names the call that broke past the calls after it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-then-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-broken',
        targetOrgId: 'org-target',
      });
      // Five contacts in calls of two: the first breaks, the two after it go.
      const insert = insertBreaking(recorder, (call) => call === 1);

      const result = await insert('org', 'Contact', records(5), 2);

      expect(result.successIds).toHaveLength(3);
      // Read as `sandforge seed --remove` reads the run, no end to it: its
      // lines are written as they come.
      const kept = await vi.waitFor(async () => {
        const read = await readBack(dir, 'op-broken');
        expect(read?.created.flatMap((object) => object.ids)).toHaveLength(3);
        return read;
      });
      // The call under way is the last, answered: none.
      expect(kept?.inFlight).toBeUndefined();
      // Dated as its own line dated it when it went, not when it broke.
      const [sent] = readFileSync(join(dir, SEED_RUNS_DIR, 'op-broken.ndjson'), 'utf8')
        .split('\n')
        .filter((line) => line.includes('"sending"'))
        .map((line) => (JSON.parse(line) as { sending: { at: string } }).sending.at);
      expect(kept?.brokenCalls).toEqual([{ objectApiName: 'Contact', rows: 2, at: sent }]);
      expect(restCallUnderWay(kept!)).toMatchObject({
        objectApiName: 'Contact',
        rows: 2,
        broke: true,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the call that broke last once the run has ended', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-last-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-broken-last',
        targetOrgId: 'org-target',
      });
      // Three contacts in calls of two: the second, of one, breaks.
      const insert = insertBreaking(recorder, (call) => call === 2);
      const result = await insert('org', 'Contact', records(3), 2);

      await recorder.end({
        finishedAt: new Date().toISOString(),
        status: 'partial',
        objectResults: [{ objectApiName: 'Contact', createdIds: result.successIds }],
      } as Parameters<SeedRunRecorder['end']>[0]);

      const kept = await readBack(dir, 'op-broken-last');
      expect(kept?.end).toMatchObject({ status: 'partial' });
      expect(restCallsOpen(kept!)).toEqual([
        { objectApiName: 'Contact', rows: 1, at: expect.any(String), broke: true },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the file of a run whose only call broke, which created nothing the org answered', async () => {
    // Created nothing, the run left no file: the call's rows in the org were
    // named nowhere.
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-only-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-broken-only',
        targetOrgId: 'org-target',
      });
      const insert = insertBreaking(recorder, () => true);
      await insert('org', 'Contact', records(2), 2);
      // No end yet: the call it broke during is the last it said, named once.
      const cut = await vi.waitFor(async () => {
        const read = await readBack(dir, 'op-broken-only');
        expect(read?.brokenCalls).toHaveLength(1);
        return read;
      });
      expect(cut?.inFlight).toBeUndefined();
      expect(restCallsOpen(cut!)).toHaveLength(1);

      await recorder.end({
        finishedAt: new Date().toISOString(),
        status: 'failure',
        objectResults: [{ objectApiName: 'Contact', createdIds: [] }],
      } as unknown as Parameters<SeedRunRecorder['end']>[0]);

      expect(existsSync(join(dir, SEED_RUNS_DIR, 'op-broken-only.ndjson'))).toBe(true);
      expect(restCallUnderWay((await readBack(dir, 'op-broken-only'))!)).toMatchObject({
        objectApiName: 'Contact',
        rows: 2,
        broke: true,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the call no more once a sweep settled it, the run ended', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-settled-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-broken-settled',
        targetOrgId: 'org-target',
      });
      const insert = insertBreaking(recorder, (call) => call === 1);
      const result = await insert('org', 'Contact', records(3), 2);
      await recorder.end({
        finishedAt: new Date().toISOString(),
        status: 'partial',
        objectResults: [{ objectApiName: 'Contact', createdIds: result.successIds }],
      } as Parameters<SeedRunRecorder['end']>[0]);
      const call = restCallUnderWay((await readBack(dir, 'op-broken-settled'))!)!;

      await nodeSyncRunCreations(dir, SEED_RUNS_DIR).settleInFlight(
        'op-broken-settled',
        call,
        'sweep',
        new Date().toISOString(),
      );

      const kept = await readBack(dir, 'op-broken-settled');
      expect(kept?.brokenCalls).toBeUndefined();
      expect(restCallUnderWay(kept!)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names, written by the writer of a CSV import or a clone, the call that broke past the calls after it', async () => {
    // Relayed by the Seed page's other writer (`seedWriterCalls`) as by its own.
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-writer-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-csv',
        targetOrgId: 'org-target',
      });
      let calls = 0;
      let made = 0;
      const writer = new BulkDataWriter({
        connection: {
          sobject: () => ({
            create: async (rows: Array<Record<string, unknown>>) => {
              if (++calls === 1) throw fetchError('ECONNRESET');
              return rows.map(() => ({
                id: `003${String(++made).padStart(12, '0')}AAA`,
                success: true,
                errors: [],
              }));
            },
          }),
        } as unknown as ConstructorParameters<typeof BulkDataWriter>[0]['connection'],
        bulkExecutor: new BulkApiExecutor(10_000),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => undefined,
        log: () => undefined,
        calls: seedWriterCalls(recorder),
      });

      await writer.insert('Contact', records(5), 2);

      const kept = await vi.waitFor(async () => {
        const read = await readBack(dir, 'op-csv');
        expect(read?.created.flatMap((object) => object.ids)).toHaveLength(3);
        return read;
      });
      expect(restCallsOpen(kept!)).toEqual([
        { objectApiName: 'Contact', rows: 2, at: expect.any(String), broke: true },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names each call that broke, of two objects, and the sweep looks at both', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-broken-two-'));
    try {
      const recorder = nodeSeedRunCreations(dir).recorder({
        runId: 'op-two',
        targetOrgId: 'org-target',
      });
      const insert = insertBreaking(recorder, (call) => call === 1 || call === 3);
      await insert('org', 'Account', records(3), 2);
      const result = await insert('org', 'Contact', records(3), 2);
      await recorder.end({
        finishedAt: new Date().toISOString(),
        status: 'partial',
        objectResults: [{ objectApiName: 'Contact', createdIds: result.successIds }],
      } as Parameters<SeedRunRecorder['end']>[0]);

      const kept = (await readBack(dir, 'op-two'))!;
      expect(restCallsOpen(kept).map((call) => [call.objectApiName, call.rows])).toEqual([
        ['Account', 2],
        ['Contact', 2],
      ]);
      const input = await sweepInputOfRun(
        kept,
        orgClock(),
        {
          queryDeleted: async () => ({ records: [] }),
          serverTime: async () => new Date().toISOString(),
          query: async () => ({ totalSize: 0, records: [] }),
        },
        async () => ({}) as SweepInput,
      );
      expect(input.calledObjects).toEqual(['Account', 'Contact']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
