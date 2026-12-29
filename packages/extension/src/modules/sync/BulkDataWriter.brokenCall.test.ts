/**
 * A Sync REST call that broke once it was out — a connection reset — named in
 * the run's file past the calls after it and the run's end, through the real
 * writer and the real store of the runs. Answered failed, it read as a call
 * that created nothing: no line kept it, and the run's removal named no call.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { nodeSyncRunCreations } from './SyncRunCreations.js';
import { restCallsOpen } from './inFlightCall.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { MAY_HAVE_BEEN_DONE, MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { deleteBatch, deletionOrg } from '../../core/removal/deleteRecords.js';
import { connectionTo, DroppingOrg, shortWaits, type Drop } from '../../test/droppingOrg.js';

/** A socket error as node-fetch hands it on, with the system error's code. */
function fetchError(code: string): Error {
  return Object.assign(new Error(`request to the org failed, reason: ${code}`), {
    name: 'FetchError',
    type: 'system',
    code,
    errno: code,
  });
}

/** An org whose calls, counted from 1, throw `thrown` when `breaks` says so. */
function orgBreaking(breaks: (call: number) => boolean, thrown: () => Error) {
  let calls = 0;
  let made = 0;
  return {
    sobject: () => ({
      create: async (rows: Array<Record<string, unknown>>) => {
        calls++;
        if (breaks(calls)) throw thrown();
        return rows.map(() => ({
          id: `003${String(++made).padStart(12, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
    }),
  } as unknown as Connection;
}

describe('a Sync run whose REST call broke once out', () => {
  async function runOf(breaks: (call: number) => boolean, thrown: () => Error, end: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-broken-'));
    const runs = nodeSyncRunCreations(dir);
    const recorder = runs.recorder({
      runId: 'run-broken',
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    const told: string[] = [];
    const writer = new BulkDataWriter({
      connection: orgBreaking(breaks, thrown),
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder),
    });
    const outcomes = await writer.insert(
      'Contact',
      Array.from({ length: 5 }, (_, n) => ({ LastName: `Contact ${n}` })),
      2,
      {
        sending: (_object, _operation, rows) => {
          told.push(`sending ${rows}`);
        },
        broken: (_object, _operation, rows) => told.push(`broken ${rows}`),
        answered: (_object, _operation, answered) => told.push(`answered ${answered.length}`),
      },
    );
    if (end) await recorder.end({ status: 'partial' });
    await recorder.flush();
    // Read as a removal reads the run: a store of its own, as a new process.
    const kept = await nodeSyncRunCreations(dir).get('run-broken');
    rmSync(dir, { recursive: true, force: true });
    return { outcomes, told, kept };
  }

  it('names the call that broke past the calls after it, answered failed in its place', async () => {
    const { outcomes, told, kept } = await runOf(
      (call) => call === 1,
      () => fetchError('ECONNRESET'),
      false,
    );

    // Said broken before it is answered, the calls after it in their places.
    expect(told).toEqual([
      'sending 2',
      'broken 2',
      'answered 2',
      'sending 2',
      'answered 2',
      'sending 1',
      'answered 1',
    ]);
    expect(outcomes.map((outcome) => outcome.success)).toEqual([false, false, true, true, true]);
    // Each of its rows says it may have been written, as a seed's does.
    expect(outcomes.slice(0, 2).map((outcome) => outcome.errors)).toEqual([
      [`request to the org failed, reason: ECONNRESET — ${MAY_HAVE_BEEN_WRITTEN}`],
      [`request to the org failed, reason: ECONNRESET — ${MAY_HAVE_BEEN_WRITTEN}`],
    ]);
    expect(kept?.inFlight).toBeUndefined();
    expect(restCallsOpen(kept!)).toEqual([
      { objectApiName: 'Contact', rows: 2, at: expect.any(String), broke: true },
    ]);
  });

  it('names the call that broke last once the run has ended', async () => {
    const { kept } = await runOf(
      (call) => call === 3,
      () => fetchError('ETIMEDOUT'),
      true,
    );

    expect(kept?.end).toMatchObject({ status: 'partial' });
    expect(restCallsOpen(kept!)).toEqual([
      { objectApiName: 'Contact', rows: 1, at: expect.any(String), broke: true },
    ]);
  });

  it('names no call the org refused whole, which wrote nothing, nor says its rows may be there', async () => {
    const { outcomes, told, kept } = await runOf(
      (call) => call === 1,
      () =>
        Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
          errorCode: 'INVALID_SESSION_ID',
        }),
      true,
    );

    expect(told).not.toContain('broken 2');
    expect(restCallsOpen(kept!)).toEqual([]);
    expect(outcomes[0]?.errors).toEqual(['INVALID_SESSION_ID: Session expired or invalid']);
  });
});

describe('a run over a connection that drops', () => {
  const A = '001000000000001AAA';
  const B = '001000000000002AAA';
  let close: (() => void) | undefined;
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  async function writerTo(org: DroppingOrg) {
    vi.stubGlobal('setTimeout', shortWaits());
    const to = await connectionTo(org);
    ({ close } = to);
    const writer = new BulkDataWriter({
      connection: to.conn,
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
    });
    return { writer, conn: to.conn };
  }
  const rows = [A, B].map((Id) => ({ Id, ParentId: '001000000000009AAA' }));

  it.each<Drop>(['before', 'after'])('sets the lookups of a call dropped %s', async (drop) => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = [drop];
    const { writer } = await writerTo(org);
    const outcomes = await writer.update('Account', rows, 200);
    expect(outcomes.map(({ success }) => success)).toEqual([true, true]);
    expect([A, B].map((id) => org.records.get(id)?.['ParentId'])).toEqual([
      '001000000000009AAA',
      '001000000000009AAA',
    ]);
  });

  it('says of an update never answered to run it again, and not that it is never sent again', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = Array<Drop>(9).fill('before');
    const { writer } = await writerTo(org);
    const [first] = await writer.update('Account', rows, 200);
    expect(first.errors[0]).toContain(MAY_HAVE_BEEN_DONE);
    expect(org.calls.filter((call) => call.startsWith('PATCH'))).toHaveLength(4);
  });

  it('counts deleted, for what takes them back, the records of a removal whose answer was lost', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['after'];
    const { conn } = await writerTo(org);
    const outcomes = await deleteBatch(deletionOrg(conn, 'removal'), 'Account', [A, B]);
    expect(outcomes).toEqual([{ kind: 'deleted' }, { kind: 'deleted' }]);
  });
});
