/**
 * The removal of a delta run killed while it was deleting, in the target, what
 * the source had deleted, asked while the org still runs that delete.
 *
 * Run between two orgs, 250 contacts were deleted by a Bulk API job the run
 * was killed during. Its removal, asked at once, found each of them still in
 * the org, counted 250 as back already and ended a success; the job then put
 * them all in the recycle bin, where no later removal looked for them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor';
import { BulkApiManager } from '../../core/engine/BulkApiManager';
import type { IngestJobReading } from '../../core/engine/ingestJobRead';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter';
import { nodeSyncRunCreations, settled, type SyncRunCreations } from './SyncRunCreations';
import { removeSyncRun } from './SyncRunRemoval';

const JOB = '750000000000001AAA';
const RUN = 'run-killed';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const contacts = (count: number): string[] => Array.from({ length: count }, (_, n) => idOf(n + 1));

/** A target that holds `ids`, whose one job is in `state`, and that never answers a delete. */
function target(ids: readonly string[]) {
  const org = new MemoryRemovalOrg();
  for (const id of ids) org.add('Contact', { Id: id, LastName: `Contact ${id.slice(10, 15)}` });
  const state = { job: 'InProgress', closed: false };
  const ingestJobs: IngestJobReading = {
    bulk2: {
      job: () => ({
        check: async () => ({ state: state.job, createdDate: new Date().toISOString() }),
        getSuccessfulResults: async () => [],
        abort: async () => undefined,
      }),
    },
  };
  const never = new Promise<never>(() => undefined);
  const sent: string[][] = [];
  const connection = {
    sobject: () => ({
      destroy: (batch: string[]) => {
        sent.push(batch);
        return never;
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
  /** The org ends what it was running: every contact in its recycle bin. */
  const ends = (): void => {
    state.job = 'JobComplete';
    for (const id of ids) org.trash('Contact', id);
  };
  return { org: Object.assign(org, { ingestJobs }), connection, state, sent, ends };
}

describe('removeSyncRun, of a run killed as it deleted', () => {
  let dir: string;
  let runs: SyncRunCreations;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-deleting-'));
    runs = nodeSyncRunCreations(dir);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The run, killed once the org has the delete of `ids`: nothing of it returns. */
  async function killed(to: ReturnType<typeof target>, ids: string[]): Promise<void> {
    const recorder = runs.recorder({
      runId: RUN,
      configId: 'cfg-1',
      configName: 'Contacts, deletions carried',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
    });
    const writer = new BulkDataWriter({
      connection: to.connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder),
    });
    recorder.toDelete?.('Contact', ids);
    void writer.delete('Contact', ids, 200).catch(() => undefined);
    await vi.waitFor(() => expect(to.state.closed || to.sent.length > 0).toBe(true));
  }

  /** One removal of the run, as its file and its earlier removals leave it. */
  async function remove(to: ReturnType<typeof target>) {
    const run = await runs.get(RUN);
    if (!run) throw new Error('the run kept no file');
    const { result } = await removeSyncRun({
      run,
      org: to.org,
      includeChanged: false,
      store: runs,
      undelete: (ids) => to.org.undelete(ids),
    });
    const after = await runs.get(RUN);
    return { result, open: after !== undefined && !settled(after) };
  }

  it('leaves what a Bulk API job still deletes to the next removal, which brings it back once the job has ended', async () => {
    const ids = contacts(250);
    const to = target(ids);
    await killed(to, ids);
    // Of the job's 250, the first chunk is through.
    for (const id of ids.slice(0, 200)) to.org.trash('Contact', id);

    const first = await remove(to);

    expect(first.result.status).toBe('partial');
    expect(first.result.undeleted).toEqual([
      expect.objectContaining({
        planned: 250,
        undeleted: 0,
        alreadyBack: 0,
        goneForGood: 0,
        underway: 250,
        reasons: [
          `Bulk API job ${JOB} is still deleting them in the org: ask again once it has ended`,
        ],
      }),
    ]);
    expect(first.open).toBe(true);

    for (const id of ids.slice(200)) to.org.trash('Contact', id);
    to.state.job = 'JobComplete';
    expect(to.org.all('Contact')).toEqual([]);
    const second = await remove(to);

    expect(second.result.status).toBe('success');
    expect(second.result.undeleted).toEqual([
      expect.objectContaining({ planned: 250, undeleted: 250, alreadyBack: 0 }),
    ]);
    expect(second.result.undeleted?.[0]).not.toHaveProperty('underway');
    expect(to.org.all('Contact')).toHaveLength(250);
    expect(second.open).toBe(false);
  });

  it('leaves what a REST delete may still take, with when to ask again, and brings it back once it is in the recycle bin', async () => {
    const ids = contacts(3);
    const to = target(ids);
    await killed(to, ids);

    const first = await remove(to);

    expect(first.result.status).toBe('partial');
    const [contact] = first.result.undeleted ?? [];
    expect(contact).toMatchObject({ undeleted: 0, alreadyBack: 0, underway: 3 });
    const left = Date.parse(contact.retryAt ?? '') - Date.now();
    expect(left).toBeGreaterThan(9 * 60_000);
    expect(left).toBeLessThanOrEqual(10 * 60_000 + 1_000);
    expect(contact.reasons).toEqual([expect.stringContaining('their delete got no answer')]);
    expect(first.open).toBe(true);

    // Landed a minute later: no need to wait for the ten to be over.
    to.ends();
    const second = await remove(to);

    expect(second.result.status).toBe('success');
    expect(second.result.undeleted).toEqual([expect.objectContaining({ undeleted: 3 })]);
    expect(to.org.all('Contact')).toHaveLength(3);
    expect(second.open).toBe(false);
  });

  it('counts back in the org what a REST delete can take no more, ten minutes after it went', async () => {
    const ids = contacts(3);
    const to = target(ids);
    await killed(to, ids);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });

    const { result, open } = await remove(to);

    expect(result.status).toBe('success');
    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 0, alreadyBack: 3 })]);
    expect(open).toBe(false);
  });

  it('counts back in the org what a job that has ended did not delete', async () => {
    const ids = contacts(250);
    const to = target(ids);
    await killed(to, ids);
    for (const id of ids.slice(0, 249)) to.org.trash('Contact', id);
    to.state.job = 'JobComplete';

    const { result, open } = await remove(to);

    expect(result.status).toBe('success');
    expect(result.undeleted).toEqual([
      expect.objectContaining({ planned: 250, undeleted: 249, alreadyBack: 1 }),
    ]);
    expect(open).toBe(false);
  });
});
