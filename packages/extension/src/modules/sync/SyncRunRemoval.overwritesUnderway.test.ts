/**
 * The removal of a run stopped while it was writing records of the target
 * over, asked while the org still runs that write, or after a connection that
 * broke during it.
 *
 * Given back their values from before while the run's Bulk API job had yet to
 * reach them, the records were written over a moment later: the removal had
 * counted each given back, and no later one looked for them. And a call whose
 * answer was lost read as one that wrote nothing: what it had written over
 * was never offered.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor';
import { BulkApiManager } from '../../core/engine/BulkApiManager';
import type { IngestJobReading } from '../../core/engine/ingestJobRead';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter';
import { nodeSyncRunCreations, settled, type SyncRunCreations } from './SyncRunCreations';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval';
import { syncOverwriteKeeper } from './syncOverwrites';
import { runCallsNow } from './unansweredCalls';

const JOB = '750000000000001AAA';
const RUN = 'run-stopped';
const COLLEAGUE = '005000000000077AAA';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const contacts = (count: number): string[] => Array.from({ length: count }, (_, n) => idOf(n + 1));

type Row = Record<string, unknown>;

/** A target that holds `ids`, whose one job is in `state`, and that answers no update but through `rest`. */
function target(ids: readonly string[], rest: (rows: Row[]) => Promise<unknown>) {
  const org = new MemoryRestoreOrg({}, { now: () => Date.now() });
  for (const id of ids) org.add('Contact', { Id: id, LastName: 'Before' });
  const state = { job: 'InProgress', closed: false, endedAt: '' };
  const ingestJobs: IngestJobReading = {
    bulk2: {
      job: () => ({
        check: async () => ({
          state: state.job,
          createdDate: new Date().toISOString(),
          ...(state.endedAt ? { systemModstamp: state.endedAt } : {}),
        }),
        getSuccessfulResults: async () => [],
        abort: async () => undefined,
      }),
    },
  };
  const never = new Promise<never>(() => undefined);
  const sent: Row[][] = [];
  const connection = {
    sobject: () => ({
      update: (rows: Row[]) => {
        sent.push(rows);
        return rest(rows);
      },
    }),
    bulk2: {
      createJob: () => ({
        id: JOB,
        open: async () => undefined,
        uploadData: async () => undefined,
        close: async () => {
          state.closed = true;
        },
        abort: async () => undefined,
        check: () => never,
        getAllResults: () => never,
      }),
    },
  } as unknown as Connection;
  /** The run's write reaches `reached` in the org. */
  const writes = async (reached: readonly string[]): Promise<void> => {
    await org.update(
      'Contact',
      reached.map((id) => ({ Id: id, LastName: 'After' })),
    );
  };
  const names = (): unknown[] => org.all('Contact').map((row) => row.LastName);
  return { org: Object.assign(org, { ingestJobs }), connection, state, sent, writes, names };
}

type Target = ReturnType<typeof target>;

describe('removeSyncRun, of a run stopped as it wrote records over', () => {
  let dir: string;
  let runs: SyncRunCreations;
  /** What the run kept of the target before it wrote, as the backup store holds it. */
  let kept: Array<Row & { Id: string }>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-overwriting-'));
    runs = nodeSyncRunCreations(dir);
    kept = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The run's writer over `to`, and its recorder. */
  function run(to: Target) {
    const recorder = runs.recorder({
      runId: RUN,
      configId: 'cfg-1',
      configName: 'Contacts, updated',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    const keeper = syncOverwriteKeeper({
      query: async (soql) => (await to.org.query(soql)).records as Row[],
      backup: {
        id: 'sync-before-run-stopped',
        keep: async (_object, records) => {
          kept.push(...(records as Array<Row & { Id: string }>));
        },
      },
      recorder,
    });
    const calls = syncWriterCalls(recorder, keeper);
    const writer = new BulkDataWriter({
      connection: to.connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls,
    });
    /** The run creates `ids`, which the target holds from then on. */
    const creates = async (ids: readonly string[]): Promise<void> => {
      await calls.sending('Contact', 'insert', ids.length);
      const outcomes = ids.map((id) => ({ id, success: true, errors: [] }));
      const rows = ids.map((_, n) => n);
      calls.answered('Contact', 'insert', outcomes, rows);
    };
    return { recorder, writer, creates };
  }

  const after = (ids: readonly string[]): Row[] => ids.map((id) => ({ Id: id, LastName: 'After' }));

  /** The run, killed once the org has the update of `ids`: nothing of it returns. */
  async function killed(to: Target, ids: string[]): Promise<void> {
    void run(to)
      .writer.update('Contact', after(ids), 200)
      .catch(() => undefined);
    await vi.waitFor(() => expect(to.state.closed || to.sent.length > 0).toBe(true));
  }

  /** One removal of the run, as its file and its earlier removals leave it. */
  async function remove(to: Target) {
    const of = await runs.get(RUN);
    if (!of) throw new Error('the run kept no file');
    const { result, notes } = await removeSyncRun({
      run: of,
      org: to.org,
      includeChanged: false,
      store: runs,
      backups: {
        batches: async () =>
          (async function* () {
            yield kept;
          })(),
      },
    });
    const left = await runs.get(RUN);
    return { result, notes, open: left !== undefined && !settled(left) };
  }

  const never = () => new Promise<never>(() => undefined);

  it('leaves what a Bulk API job still writes to the next removal, which gives it back once the job has ended', async () => {
    const ids = contacts(250);
    const to = target(ids, never);
    await killed(to, ids);
    // Of the job's 250, the first chunk is through.
    await to.writes(ids.slice(0, 200));

    const first = await remove(to);

    expect(first.result.status).toBe('partial');
    expect(first.result.restored).toEqual([
      expect.objectContaining({
        planned: 250,
        restored: 0,
        keptChanged: 0,
        underway: 250,
        reasons: [
          `Bulk API job ${JOB} is still writing them in the org: ask again once it has ended`,
        ],
      }),
    ]);
    expect(first.open).toBe(true);
    expect(to.names().filter((name) => name === 'Before')).toHaveLength(50);

    // The job ends half an hour after the run's last line: no one else changed them.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 60_000 });
    await to.writes(ids.slice(200));
    to.state.job = 'JobComplete';
    to.state.endedAt = new Date(Date.now() + 1_000).toISOString();
    const second = await remove(to);

    expect(second.result.restored).toEqual([
      expect.objectContaining({ planned: 250, restored: 250, keptChanged: 0 }),
    ]);
    expect(second.result.restored?.[0]).not.toHaveProperty('underway');
    expect(second.result.status).toBe('success');
    expect(new Set(to.names())).toEqual(new Set(['Before']));
    expect(second.open).toBe(false);
  });

  it('leaves what a REST update may still write, with when to ask again', async () => {
    const ids = contacts(3);
    const to = target(ids, never);
    await killed(to, ids);

    const first = await remove(to);

    expect(first.result.status).toBe('partial');
    const [contact] = first.result.restored ?? [];
    expect(contact).toMatchObject({ planned: 3, restored: 0, underway: 3 });
    const left = Date.parse(contact.retryAt ?? '') - Date.now();
    expect(left).toBeGreaterThan(9 * 60_000);
    expect(left).toBeLessThanOrEqual(10 * 60_000 + 1_000);
    expect(contact.reasons).toEqual([expect.stringContaining('their update got no answer')]);
    expect(first.open).toBe(true);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    const second = await remove(to);
    expect(second.result.status).toBe('success');
    expect(second.result.restored).toEqual([expect.objectContaining({ restored: 3 })]);
    expect(second.open).toBe(false);
  });

  it('gives back what an update wrote whose answer was lost, which its run counted failed', async () => {
    const ids = contacts(3);
    const to: Target = target(ids, async () => {
      await to.writes(ids);
      throw new Error('socket hang up');
    });
    const { recorder, writer } = run(to);
    const outcomes = await writer.update('Contact', after(ids), 200);
    expect(outcomes.every((outcome) => !outcome.success)).toBe(true);
    await recorder.end({ status: 'partial' });
    expect(to.names()).toEqual(['After', 'After', 'After']);

    expect((await remove(to)).result.restored).toEqual([
      expect.objectContaining({ planned: 3, underway: 3 }),
    ]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    const { result, open } = await remove(to);

    expect(result.restored).toEqual([expect.objectContaining({ planned: 3, restored: 3 })]);
    expect(to.names()).toEqual(['Before', 'Before', 'Before']);
    expect(open).toBe(false);
  });

  it('gives back what an update wrote after the run had ended, its answer lost, and says so', async () => {
    const ids = contacts(3);
    const to: Target = target(ids, async () => {
      throw new Error('socket hang up');
    });
    const { recorder, writer } = run(to);
    await writer.update('Contact', after(ids), 200);
    await recorder.end({ status: 'partial' });
    const sent = Date.now();
    // The org was through with it four minutes later; a colleague then changed one.
    vi.useFakeTimers({ toFake: ['Date'], now: sent + 4 * 60_000 });
    await to.writes(ids);
    to.org.edit('Contact', ids[2], { LastName: 'By a colleague' }, COLLEAGUE);

    vi.setSystemTime(sent + 11 * 60_000);
    const { result, open, notes } = await remove(to);

    expect(result.restored).toEqual([
      expect.objectContaining({ planned: 3, restored: 2, keptChanged: 1 }),
    ]);
    expect(to.names()).toEqual(['Before', 'Before', 'By a colleague']);
    expect(notes).toEqual([
      "2 Contact record(s) the run's user last changed after an update of the run that got no " +
        'answer, while the org could still run it, were taken for what that update wrote, not ' +
        'for a change made since.',
    ]);
    expect(open).toBe(true);
  });

  describe('of records it had created, in a second pass whose answer was lost', () => {
    const ids = contacts(3);
    let to: Target;
    let sent: number;

    /** The run creates the contacts, then sets a field of theirs, and hears nothing of it. */
    beforeEach(async () => {
      to = target(ids, async () => {
        throw new Error('socket hang up');
      });
      const { recorder, writer, creates } = run(to);
      await creates(ids);
      sent = Date.now();
      await writer.update('Contact', after(ids), 200);
      await recorder.end({ status: 'partial' });
    });

    /** What a removal would do, nothing written, as the command line asks it. */
    async function preview() {
      const of = await runs.get(RUN);
      if (!of) throw new Error('the run kept no file');
      const now = await runCallsNow(of, to.org, { leaveOpen: true });
      const { outcome, notes } = await previewSyncRun({
        run: now.run,
        org: to.org,
        includeChanged: false,
        landing: now.landing,
      });
      return { objects: outcome.preview?.objects, notes };
    }

    it('deletes those the update reached after the run had ended, and keeps the one a colleague changed since', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: sent + 4 * 60_000 });
      await to.writes(ids);
      to.org.edit('Contact', ids[2], { LastName: 'By a colleague' }, COLLEAGUE);
      vi.setSystemTime(sent + 11 * 60_000);

      const previewed = await preview();
      expect(previewed.objects).toEqual([
        expect.objectContaining({ planned: 3, toDelete: 2, keptChanged: 1 }),
      ]);
      expect(previewed.notes).toEqual([expect.stringMatching(/^2 Contact record\(s\)/)]);

      const { result, notes } = await remove(to);

      expect(result.objects).toEqual([
        expect.objectContaining({ planned: 3, deleted: 2, keptChanged: 1 }),
      ]);
      expect(to.names()).toEqual(['By a colleague']);
      expect(notes).toEqual([
        "2 Contact record(s) the run's user last changed after an update of the run that got no " +
          'answer, while the org could still run it, were taken for what that update wrote, not ' +
          'for a change made since.',
      ]);
    });

    it('deletes them too while the org may still be running that update', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: sent + 4 * 60_000 });
      await to.writes(ids);
      vi.setSystemTime(sent + 5 * 60_000);

      const { result, open } = await remove(to);

      expect(result.status).toBe('success');
      expect(result.objects).toEqual([expect.objectContaining({ planned: 3, deleted: 3 })]);
      expect(result.restored).toBeUndefined();
      expect(to.names()).toEqual([]);
      expect(open).toBe(false);
    });

    it('keeps what its user changed once the update was over', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: sent + 20 * 60_000 });
      await to.writes(ids);
      vi.setSystemTime(sent + 30 * 60_000);

      const { result, notes } = await remove(to);

      expect(result.objects).toEqual([expect.objectContaining({ deleted: 0, keptChanged: 3 })]);
      expect(notes).toEqual([]);
    });
  });

  it('waits for no update of a run cancelled before it went', async () => {
    const ids = contacts(3);
    const to = target(ids, never);
    const { recorder } = run(to);
    // Named, its values kept, and the run stopped before the line that says it goes.
    kept.push(...ids.map((Id) => ({ Id, LastName: 'Before' })));
    recorder.overwriting?.('Contact', 'sync-before-run-stopped', ids);
    await recorder.end({ status: 'partial' });

    const { result, open } = await remove(to);

    expect(result.status).toBe('success');
    expect(result.restored).toEqual([expect.objectContaining({ planned: 3, restored: 3 })]);
    expect(open).toBe(false);
  });
});
