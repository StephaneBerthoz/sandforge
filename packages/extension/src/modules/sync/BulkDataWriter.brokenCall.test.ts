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
import { BulkDataWriter, syncWriterCalls, type BulkDataWriterDeps } from './BulkDataWriter.js';
import { nodeSyncRunCreations, syncRestorePlan } from './SyncRunCreations.js';
import { callsOutIn } from './callsOut.js';
import { syncOverwriteKeeper } from './syncOverwrites.js';
import { restCallsOpen } from './inFlightCall.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { MAY_HAVE_BEEN_DONE, MAY_HAVE_BEEN_WRITTEN } from '../../core/engine/brokenCall.js';
import { deleteBatch, deletionOrg } from '../../core/removal/deleteRecords.js';
import {
  changedOn,
  connectionTo,
  DroppingOrg,
  LATER,
  shortWaits,
  type Drop,
  type Row,
} from '../../test/droppingOrg.js';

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

  async function writerTo(org: DroppingOrg, calls?: BulkDataWriterDeps['calls']) {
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
      ...(calls ? { calls } : {}),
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

  describe('whose record a colleague changed meanwhile', () => {
    const held = [A, B].map((Id) => ({ Id, Phone: 'before the run', Description: 'Old' }));

    /** A run that writes both accounts over, whose call drops as `drop` says; and what its removal gives back. */
    async function written(drop: Drop, colleague: Row) {
      const org = new DroppingOrg(...held);
      org.drops = [drop];
      org.meanwhile = (records) =>
        void records.set(B, { ...records.get(B), ...colleague, ...changedOn(LATER) });
      const dir = mkdtempSync(join(tmpdir(), 'sync-changed-'));
      const recorder = nodeSyncRunCreations(dir).recorder({
        runId: 'run-changed',
        configId: 'cfg-1',
        configName: 'Accounts',
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
      });
      const overwrites = syncOverwriteKeeper({
        query: async () => held.map((row) => ({ ...row })),
        backup: { id: 'sync-before-run-changed', keep: async () => undefined },
        recorder,
      });
      const { writer } = await writerTo(org, syncWriterCalls(recorder, overwrites));
      const outcomes = await writer.update(
        'Account',
        [A, B].map((Id) => ({ Id, Phone: 'from the source', Description: 'New' })),
        200,
      );
      await recorder.end({ status: 'partial' });
      await recorder.flush();
      const kept = await nodeSyncRunCreations(dir).get('run-changed');
      rmSync(dir, { recursive: true, force: true });
      expect(outcomes.map(({ success }) => success)).toEqual([true, false]);
      expect(org.records.get(A)).toMatchObject({ Phone: 'from the source' });
      return { error: outcomes[1].errors[0], b: org.records.get(B), plan: syncRestorePlan(kept!) };
    }
    const backup = { objectApiName: 'Account', backup: 'sync-before-run-changed' };

    it('leaves empty the phone they emptied, which removing the run does not give back', async () => {
      const { error, b, plan } = await written('before', { Phone: null });
      expect(error).toContain('CHANGED_SINCE_SENT');
      expect(b).toMatchObject({ Phone: null, Description: 'Old' });
      expect(plan).toEqual([{ ...backup, ids: [A] }]);
    });

    it('keeps in the run a record it wrote before they changed it, the answer lost, for its removal', async () => {
      const { error, b, plan } = await written('after', { Phone: 'by hand' });
      expect(error).toContain('MAY_BE_WRITTEN_THEN_CHANGED');
      expect(b).toMatchObject({ Phone: 'by hand', Description: 'New' });
      expect(plan).toEqual([{ ...backup, ids: [A, B] }]);
    });
  });

  it('deletes no record that the write it waited for had changed', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    for (const id of [A, B]) org.locked.add(id);
    org.meanwhile = (records) =>
      void records.set(B, { Id: B, Name: 'By hand', ...changedOn(LATER) });
    const { writer } = await writerTo(org);
    const outcomes = await writer.delete('Account', [A, B], 200);
    expect(outcomes.map(({ success }) => success)).toEqual([true, false]);
    expect(outcomes[1].errors[0]).toContain('CHANGED_SINCE_SENT');
    expect([...org.records.keys()]).toEqual([B]);
  });

  it('says of an update never answered to run it again, and not that it is never sent again', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = Array<Drop>(9).fill('before');
    const { writer } = await writerTo(org);
    const [first] = await writer.update('Account', rows, 200);
    expect(first.errors[0]).toContain(MAY_HAVE_BEEN_DONE);
    expect(org.calls.filter((call) => call.startsWith('PATCH'))).toHaveLength(4);
  });

  /**
   * Send `write` through a writer whose calls the run's file and the notes
   * keep, every answer of the org lost, the clock going on with each wait:
   * what the file and the notes then hold, and when the call last went.
   */
  async function neverAnswered(write: (writer: BulkDataWriter) => Promise<unknown>) {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = Array<Drop>(9).fill('before');
    const to = await writerTo(org);
    const soon = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((then: () => void, ms = 0) => {
      if (ms >= 1_000 && ms <= 8_000) vi.setSystemTime(Date.now() + ms);
      return soon(then, ms);
    }) as typeof setTimeout);
    const dir = mkdtempSync(join(tmpdir(), 'sync-broken-'));
    const orgId = `00D${String(Date.now()).slice(-12)}AAA`;
    const runs = nodeSyncRunCreations(dir);
    const recorder = runs.recorder({
      runId: 'run-broken',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      targetOrganizationId: orgId,
    });
    recorder.note('Account', ['001000000000003AAA']);
    recorder.toDelete?.('Account', [A, B]);
    const keeper = syncOverwriteKeeper({
      query: async () => [A, B].map((Id) => ({ Id, ParentId: null })),
      backup: { id: 'sync-before-run-broken', keep: async () => undefined },
      recorder,
    });
    const writer = new BulkDataWriter({
      connection: to.conn,
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      calls: syncWriterCalls(recorder, keeper),
      onProgress: () => undefined,
      log: () => undefined,
    });
    const began = Date.now();
    try {
      await write(writer);
      await recorder.flush();
      const run = await runs.get('run-broken');
      const noted = callsOutIn(orgId);
      return { run, noted, waited: Date.now() - began, now: Date.now() };
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each([
    ['deletesOpen', (writer: BulkDataWriter) => writer.delete('Account', [A, B], 200)],
    ['overwritesOpen', (writer: BulkDataWriter) => writer.update('Account', rows, 200)],
  ] as const)(
    'dates a call never answered by its last send in the run’s file (%s) and in the notes',
    async (kept, write) => {
      const { run, noted, waited, now } = await neverAnswered(write);

      // Three times again, two seconds then four then eight apart, half of each left to chance.
      expect(waited).toBeGreaterThanOrEqual(7_000);
      expect(run?.[kept]).toEqual([
        { objectApiName: 'Account', ids: [A, B], at: expect.any(String) },
      ]);
      expect(noted).toHaveLength(1);
      for (const { at } of [...(run?.[kept] ?? []), ...noted]) {
        expect(now - Date.parse(at)).toBeLessThan(1_000);
      }
    },
  );

  it('counts deleted, for what takes them back, the records of a removal whose answer was lost', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['after'];
    const { conn } = await writerTo(org);
    const outcomes = await deleteBatch(deletionOrg(conn, 'removal'), 'Account', [A, B]);
    expect(outcomes).toEqual([{ kind: 'deleted' }, { kind: 'deleted' }]);
  });
});
