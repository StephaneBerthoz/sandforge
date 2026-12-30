import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { fillingIn } from '../../core/engine/sameSentTwice.js';
import {
  changedOn,
  COLLEAGUE,
  connectionTo,
  DroppingOrg,
  RUN_USER,
  shortWaits,
  type Drop,
  type Row,
} from '../../test/droppingOrg.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { removalOrg } from '../forge/ForgeRunRemoval.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { nodeSyncRunCreations, type SyncRunKept } from './SyncRunCreations.js';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval.js';
import { syncOverwriteKeeper } from './syncOverwrites.js';
import { syncRunOfBackup } from './syncRunOfBackup.js';

/*
 * The connection of a run is cut as it writes, and the run's own user edits a
 * record in another window before the call goes again: the org dates the edit
 * within the run, by the run's user, and only the run was told of it.
 */

const A = '001000000000001AAA';
const B = '001000000000002AAA';
const HELD: Row[] = [A, B].map((Id) => ({ Id, Phone: 'before the run', Description: 'Old' }));
const BACKUP = 'sync-before-run-cut';

let dir: string;
let close: (() => void) | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sync-told-'));
  vi.stubGlobal('setTimeout', shortWaits());
});
afterEach(() => {
  vi.unstubAllGlobals();
  close?.();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A run of `rows`, whose first update drops as `drop` says, and what its own
 * user does to B meanwhile; `took` says whether the run holds B written.
 */
async function cutRun(drop: Drop, byHand: Row, took = false) {
  const org = new DroppingOrg(...HELD);
  org.drops = [drop];
  org.meanwhile = (records) =>
    void records.set(B, { ...records.get(B), ...byHand, ...changedOn(2_000, RUN_USER) });
  const to = await connectionTo(org);
  ({ close } = to);
  await inItsOwnRun(async () => {
    const recorder = nodeSyncRunCreations(dir).recorder({
      runId: 'run-cut',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      runUserId: RUN_USER,
    });
    const keeper = syncOverwriteKeeper({
      query: async () => HELD.map((row) => ({ ...row })),
      backup: { id: BACKUP, keep: async () => undefined },
      recorder,
    });
    const writer = new BulkDataWriter({
      connection: to.conn,
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder, keeper),
    });
    const outcomes = await writer.update(
      'Account',
      [A, B].map((Id) => ({ Id, Phone: 'from the source', Description: 'New' })),
      200,
    );
    expect(outcomes.map(({ success }) => success)).toEqual([true, took]);
    await recorder.end({ status: 'partial' });
    await recorder.flush();
  });
  const run = await nodeSyncRunCreations(dir).get('run-cut');
  if (!run) throw new Error('The run left no file');
  const target = {
    ...removalOrg(to.conn, 'a removal'),
    serverTime: async () => new Date().toISOString(),
  };
  const values = (id: string) => {
    const { Phone, Description } = org.records.get(id) ?? {};
    return { Phone, Description };
  };
  return { conn: to.conn, run, target, values };
}

const backups = {
  batches: async () =>
    (async function* () {
      yield HELD.map((row) => ({ ...row }));
    })(),
};
const EMPTIED = { Phone: null, Description: null };
const BEFORE = { Phone: 'before the run', Description: 'Old' };

describe('the removal of a run cut as its own user edited what it wrote over', () => {
  it('leaves empty the phone and the description they emptied, counts the record and names it', async () => {
    const { run, target, values } = await cutRun('after', EMPTIED);
    expect(run.changedAsItWrote).toEqual([B]);

    const { result } = await removeSyncRun({
      run,
      org: target,
      includeChanged: false,
      runUserId: RUN_USER,
      backups,
      store: nodeSyncRunCreations(dir),
    });

    expect(values(B)).toEqual(EMPTIED);
    expect(values(A)).toEqual(BEFORE);
    expect(result.status).toBe('partial');
    expect(result.restored).toMatchObject([
      { objectApiName: 'Account', planned: 2, restored: 1, keptChanged: 1 },
    ]);
  });

  it('gives it back its values from before once told to take what changed', async () => {
    const { run, target, values } = await cutRun('after', EMPTIED);

    const { result } = await removeSyncRun({
      run,
      org: target,
      includeChanged: true,
      runUserId: RUN_USER,
      backups,
      store: nodeSyncRunCreations(dir),
    });

    expect([values(A), values(B)]).toEqual([BEFORE, BEFORE]);
    expect(result.restored).toMatchObject([{ restored: 2, keptChanged: 0 }]);
  });

  it('leaves one it wrote over whose fax they typed since, a field no call of the run carried', async () => {
    const { run, target, values } = await cutRun('after', { Fax: 'By hand' }, true);
    expect(run.changedAsItWrote).toEqual([B]);

    const { result } = await removeSyncRun({
      run,
      org: target,
      includeChanged: false,
      runUserId: RUN_USER,
      backups,
      store: nodeSyncRunCreations(dir),
    });

    expect([values(A), values(B)]).toEqual([
      BEFORE,
      { Phone: 'from the source', Description: 'New' },
    ]);
    expect(result.status).toBe('partial');
    expect(result.restored).toMatchObject([{ restored: 1, keptChanged: 1 }]);
  });

  it('says so before it writes anything', async () => {
    const { run, target } = await cutRun('after', EMPTIED);

    const { givenBack } = await previewSyncRun({
      run,
      org: target,
      includeChanged: false,
      runUserId: RUN_USER,
      givesBack: [{ objectApiName: 'Account', ids: [A, B] }],
    });

    expect(givenBack).toMatchObject([{ objectApiName: 'Account', toGiveBack: 1, keptChanged: 1 }]);
  });

  it('tells it to the restore of the run’s backup too', async () => {
    const { conn } = await cutRun('after', EMPTIED);

    const { wroteOver } = await syncRunOfBackup(
      nodeSyncRunCreations(dir),
      { origin: 'sync', runId: 'run-cut' },
      conn as unknown as Parameters<typeof syncRunOfBackup>[2],
    );

    expect([A, B].map((id) => wroteOver?.whose(id))).toEqual([undefined, { by: 'hand' }]);
  });
});

describe('the removal of a run cut as it gave the accounts it created their parent', () => {
  const PARENT = '001000000000009AAA';

  it.each([
    ['a colleague', COLLEAGUE],
    ['the run’s own user', RUN_USER],
  ])('keeps the one %s renamed meanwhile, its parent set all the same', async (_, user) => {
    const org = new DroppingOrg();
    const to = await connectionTo(org);
    ({ close } = to);
    const creations = nodeSyncRunCreations(dir);
    const made = await inItsOwnRun(async () => {
      const recorder = creations.recorder({
        runId: 'run-cut',
        configId: 'cfg-1',
        configName: 'Accounts',
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        runUserId: RUN_USER,
      });
      const keeper = syncOverwriteKeeper({
        query: async () => [],
        backup: { id: BACKUP, keep: async () => undefined },
        recorder,
      });
      const writer = new BulkDataWriter({
        connection: to.conn,
        bulkExecutor: new BulkApiExecutor(10_000),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => undefined,
        log: () => undefined,
        calls: syncWriterCalls(recorder, keeper),
      });
      const ids = (await writer.insert('Account', [{ Name: 'One' }, { Name: 'Two' }], 200)).map(
        ({ id }) => String(id),
      );
      org.drops = ['before'];
      org.meanwhile = (records) =>
        void records.set(ids[0], {
          ...records.get(ids[0]),
          Name: 'By hand',
          ...changedOn(2_000, user),
        });
      const outcomes = await fillingIn(() =>
        writer.update(
          'Account',
          ids.map((Id) => ({ Id, ParentId: PARENT })),
          200,
        ),
      );
      expect(outcomes.map(({ success }) => success)).toEqual([true, true]);
      await recorder.end({ status: 'success' });
      await recorder.flush();
      return ids;
    });
    expect(made.map((id) => org.records.get(id)?.['ParentId'])).toEqual([PARENT, PARENT]);
    const run = await creations.get('run-cut');
    if (!run) throw new Error('The run left no file');
    expect(run.changedAsItWrote).toEqual([made[0]]);

    const left = new MemoryRemovalOrg({});
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    for (const Id of made) left.add('Account', { Id, ...by }, new Date().toISOString());
    const { result } = await removeSyncRun({
      run: { ...run, runUserId: MEMORY_ORG_USER },
      org: left,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store: { updateRemoval: async () => undefined },
    });

    expect(result.status).toBe('partial');
    expect(result.objects).toMatchObject([{ deleted: 1, keptChanged: 1 }]);
    expect(left.all('Account').map(({ Id }) => Id)).toEqual([made[0]]);
  });
});

describe('the removal of a run cut as its own user edited what it created', () => {
  const CREATED = [A, B];
  const at = (seconds: number): string =>
    new Date(Math.floor(Date.now() / 1_000) * 1_000 - 600_000 + seconds * 1_000).toISOString();
  const run = (changedAsItWrote?: string[]): SyncRunKept => ({
    runId: 'run-cut',
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: at(0),
    firstWrittenAt: at(5),
    lastWriteAt: at(60),
    lastWrittenAt: at(60),
    end: { at: at(61), status: 'partial' },
    runUserId: MEMORY_ORG_USER,
    created: [{ objectApiName: 'Account', ids: CREATED }],
    ...(changedAsItWrote ? { changedAsItWrote } : {}),
  });
  const target = (): MemoryRemovalOrg => {
    const org = new MemoryRemovalOrg({});
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    for (const Id of CREATED) org.add('Account', { Id, ...by }, at(5));
    return org;
  };
  const removed = async (org: MemoryRemovalOrg, includeChanged: boolean, told = [B]) => {
    const { result } = await removeSyncRun({
      run: run(told),
      org,
      includeChanged,
      runUserId: MEMORY_ORG_USER,
      store: { updateRemoval: async () => undefined },
    });
    return result;
  };

  it('keeps the record they changed, counted, and deletes it once told to', async () => {
    const org = target();

    const kept = await removed(org, false);
    expect(kept.objects).toMatchObject([{ deleted: 1, keptChanged: 1 }]);
    expect(kept.objects[0].keptChangedDuring).toBeUndefined();
    expect(org.all('Account').map((row) => row.Id)).toEqual([B]);

    expect((await removed(org, true)).objects).toMatchObject([{ keptChanged: 0 }]);
    expect(org.all('Account')).toEqual([]);
  });

  it('takes every record of a run told of none', async () => {
    const org = target();
    expect((await removed(org, false, [])).status).toBe('success');
    expect(org.all('Account')).toEqual([]);
  });
});
