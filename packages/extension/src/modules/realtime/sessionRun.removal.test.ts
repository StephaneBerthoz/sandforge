/**
 * Taking back what a Real-Time session created, from the file the session
 * kept: it writes the same records again as the source changes them, for as
 * long as it lasts, and someone may change them in between, signed in as the
 * session's own user or not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncObjectConfig } from '@sandforge/shared';
import type { BulkApiExecutor } from '../../core/engine/BulkApiExecutor';
import type { BulkApiManager } from '../../core/engine/BulkApiManager';
import { BulkDataWriter } from '../sync/BulkDataWriter';
import { SyncRunCreations, type SyncRunKept } from '../sync/SyncRunCreations';
import { previewSyncRun, removeSyncRun } from '../sync/SyncRunRemoval';
import type { BackupReader } from '../sync/SyncRunRestore';
import { runCallsNow } from '../sync/unansweredCalls';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { openSessionRun } from './sessionRun';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const COLLEAGUE = fakeId('005', 77);
/** The user the target's own integration logs in as, and the one the platform works as. */
const INTEGRATION = fakeId('005', 78);
const PLATFORM = fakeId('005', 79);
/** The lead the target held before the session, under the key `K0`. */
const HELD = fakeId('00Q', 900);

const LEAD: SyncObjectConfig = {
  objectApiName: 'Lead',
  operation: 'upsert',
  externalIdField: 'Ext__c',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
};

/** When the session starts: a whole second, as the org dates its records. */
const STARTED = Date.parse('2026-03-02T09:00:00.000Z');

/** Move this machine's clock, and the target's, to `minute` of the session. */
const at = (minute: number): void => void vi.setSystemTime(STARTED + minute * 60_000);

/** A session on a target that takes every row, and the removal of what it created. */
function session() {
  const org = new MemoryRestoreOrg(
    { Lead: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }] },
    { now: () => Date.now() },
  );
  org.add('User', { Id: MEMORY_ORG_USER, UserType: 'Standard', Name: 'Session' });
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard', Name: 'Colleague' });
  org.add('User', { Id: INTEGRATION, UserType: 'Standard', Name: 'Integration' });
  org.add('User', { Id: PLATFORM, UserType: 'AutomatedProcess', Name: 'Automated Process' });
  org.add('Lead', { Id: HELD, Ext__c: 'K0', Title: 'Before', LastModifiedById: COLLEAGUE });
  const files = new Map<string, string>();
  const store = new SyncRunCreations({
    storagePath: path.join(path.sep, 'storage'),
    readFile: async (file) => {
      const text = files.get(file);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (file, content) => void files.set(file, content),
    appendFile: async (file, content) => void files.set(file, (files.get(file) ?? '') + content),
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (file) => void files.delete(file),
    listFiles: async (dir) =>
      [...files]
        .filter(([file]) => path.dirname(file) === dir)
        .map(([file, text]) => ({ name: path.basename(file), size: text.length })),
  });
  const kept: Array<{ backup: string; objectApiName: string; records: unknown[] }> = [];
  const run = openSessionRun({
    sessionId: 'session-1',
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    store,
    backups: {
      begin: async () => undefined,
      append: async (backup: string, objectApiName: string, records: readonly unknown[]) =>
        void kept.push({ backup, objectApiName, records: [...records] }),
    },
    meta: { set: vi.fn() },
    target: {
      query: async (soql) => {
        if (soql.includes('UserPermissionAccess')) return [{ PermissionsViewEncryptedData: true }];
        return (await org.query(soql)).records as Array<Record<string, unknown>>;
      },
      describe: async () => ({
        fields: [
          { name: 'Id', type: 'id', createable: false },
          { name: 'Ext__c', type: 'string', createable: true },
          { name: 'Title', type: 'string', createable: true },
        ],
      }),
    },
    identity: async () => ({ user_id: MEMORY_ORG_USER }),
    clocked: async () => ({
      soap: { getServerTimestamp: async () => ({ timestamp: await org.serverTime() }) },
    }),
    log: vi.fn(),
  });
  let made = 0;
  /** What the target has yet to run of a call whose connection broke. */
  let cut: (() => void) | undefined;
  let breaking = false;
  /** What the target answers the next call in place of taking it, and what someone does then. */
  let refusing: (() => void) | undefined;
  const upsert = async (rows: Array<Record<string, unknown>>) => {
    if (refusing) {
      const meanwhile = refusing;
      refusing = undefined;
      meanwhile();
      return rows.map(() => ({
        success: false,
        errors: [
          { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to obtain exclusive access' },
        ],
      }));
    }
    if (breaking) {
      cut = () => void runs(rows);
      throw new Error('socket hang up');
    }
    return runs(rows);
  };
  const runs = (rows: Array<Record<string, unknown>>) =>
    rows.map((row) => {
      const found = org.all('Lead').find((lead) => lead.Ext__c === row.Ext__c);
      if (found) {
        org.edit('Lead', found.Id, row);
        return { id: found.Id, success: true, created: false };
      }
      const id = fakeId('00Q', ++made);
      org.add('Lead', {
        ...row,
        Id: id,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });
      return { id, success: true, created: true };
    });
  const writer = new BulkDataWriter({
    connection: { sobject: () => ({ upsert }) } as unknown as Connection,
    bulkExecutor: { shouldUseBulkApi: () => false } as unknown as BulkApiExecutor,
    bulkManager: {} as unknown as BulkApiManager,
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    wait: async () => undefined,
    onProgress: vi.fn(),
    log: vi.fn(),
    calls: run.calls,
  });
  const write = run.write(async (config, records) => ({
    outcomes: await writer.upsert(config.objectApiName, 'Ext__c', records, 200),
    notes: [],
  }));
  const backups: BackupReader = {
    batches: async (operationId, objectApiName) => {
      const pages = kept.filter(
        (page) => page.backup === operationId && page.objectApiName === objectApiName,
      );
      if (pages.length === 0) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for (const page of pages) yield page.records as Array<Record<string, unknown>>;
        },
      };
    },
  };
  const keptRun = async (): Promise<SyncRunKept> => {
    const read = await store.get('session-1');
    if (!read) throw new Error('the session left no file');
    return read;
  };
  return {
    org,
    /** Write the leads under `keys` as the source holds them at `minute`. */
    burst: async (minute: number, keys: readonly number[]) => {
      at(minute);
      await write(
        LEAD,
        keys.map((key) => ({ Ext__c: `K${key}`, Title: `At ${minute}` })),
      );
    },
    /** The same, the first call refused for a lock, and `meanwhile` done before it goes again. */
    burstRefused: async (minute: number, keys: readonly number[], meanwhile: () => void) => {
      at(minute);
      refusing = meanwhile;
      await write(
        LEAD,
        keys.map((key) => ({ Ext__c: `K${key}`, Title: `At ${minute}` })),
      );
    },
    /** The same, the connection broken once the call is out: the target runs it at `lands`. */
    burstCut: async (minute: number, keys: readonly number[], lands: number) => {
      at(minute);
      breaking = true;
      await write(
        LEAD,
        keys.map((key) => ({ Ext__c: `K${key}`, Title: `At ${minute}` })),
      );
      breaking = false;
      at(lands);
      cut?.();
    },
    stop: async (minute: number) => {
      at(minute);
      await run.end({ status: 'success' });
    },
    preview: async () => {
      const { run, overwrote, landing } = await runCallsNow(await keptRun(), org);
      return previewSyncRun({
        run,
        overwrote,
        landing,
        org,
        includeChanged: false,
        runUserId: MEMORY_ORG_USER,
        givesBack: [{ objectApiName: 'Lead', ids: [HELD] }],
      });
    },
    remove: async () => {
      const { result } = await removeSyncRun({
        run: await keptRun(),
        org,
        includeChanged: false,
        runUserId: MEMORY_ORG_USER,
        store,
        backups,
      });
      return result;
    },
  };
}

/** The keys from 1 to `n`. */
const keys = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

describe('taking back what a session created', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: STARTED });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes back the records it wrote again after it created them', async () => {
    const { org, burst, stop, preview, remove } = session();
    await burst(1, keys(130));
    await burst(6, keys(60));
    await burst(
      13,
      keys(130).filter((key) => key > 50),
    );
    await stop(20);
    at(30);

    const { outcome } = await preview();
    const result = await remove();

    expect(outcome.preview?.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', toDelete: 130, keptChanged: 0 }),
    ]);
    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted: 130, keptChanged: 0 }),
    ]);
    expect(org.all('Lead').map(({ Id }) => Id)).toEqual([HELD]);
  });

  it('keeps one a colleague changed after its last write of it, while it went on writing others', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, keys(4));
    await burst(6, keys(4));
    at(9);
    org.edit('Lead', fakeId('00Q', 2), { Title: 'By a colleague' }, COLLEAGUE);
    await burst(13, [3, 4]);
    at(15);
    org.edit('Lead', fakeId('00Q', 4), { Title: 'By a colleague' }, COLLEAGUE);
    await stop(20);
    at(30);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted: 2, keptChanged: 2 }),
    ]);
    expect(org.all('Lead').map(({ Id }) => Id)).toEqual([HELD, fakeId('00Q', 2), fakeId('00Q', 4)]);
  });

  /*
   * A user who changed nearly all a run created is read as the target's
   * automation. A session lasts all day: a team going through the leads it
   * brought in looks the same, but for when they do it.
   */
  it('keeps every record a colleague went through one by one while it wrote nothing', async () => {
    const { org, burst, stop, preview, remove } = session();
    await burst(1, keys(30));
    for (const key of keys(30)) {
      at(20 + 3 * key);
      org.edit('Lead', fakeId('00Q', key), { Title: 'By a colleague' }, COLLEAGUE);
    }
    await burst(150, [1]);
    await stop(160);
    at(170);

    const { outcome } = await preview();
    const result = await remove();

    // The first is the session's again: it wrote over the colleague's change.
    expect(outcome.preview?.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', toDelete: 1, keptChanged: 29 }),
    ]);
    expect(outcome.preview?.objects[0]).not.toHaveProperty('redatedByAutomation');
    expect(result.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Lead',
        deleted: 1,
        keptChanged: 29,
        keptChangedDuring: 29,
      }),
    ]);
    expect(org.all('Lead')).toHaveLength(30);
  });

  it.each([
    ['updated a record of the target', 0, 0],
    ['created another record', 21, 1],
  ])('keeps them all when what it wrote after them only %s', async (_, last, deleted) => {
    const { org, burst, stop, remove } = session();
    await burst(1, keys(20));
    for (const key of keys(20)) {
      at(20 + 3 * key);
      org.edit('Lead', fakeId('00Q', key), { Title: 'By a colleague' }, COLLEAGUE);
    }
    await burst(150, [last]);
    await stop(160);
    at(170);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted, keptChanged: 20 }),
    ]);
  });

  it('takes what the platform itself dated anew while it wrote nothing, every record of it', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, keys(30));
    at(20);
    for (const key of keys(30)) {
      org.edit('Lead', fakeId('00Q', key), { Title: 'By a flow' }, PLATFORM);
    }
    await burst(150, [0]);
    await stop(160);
    at(170);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted: 30, keptChanged: 0 }),
    ]);
  });

  it('takes the records an integration of the target dates anew right after each of its writes, and says so', async () => {
    const { org, burst, stop, remove } = session();
    const reacting = async (minute: number, written: readonly number[]) => {
      await burst(minute, written);
      vi.setSystemTime(STARTED + minute * 60_000 + 3_000);
      for (const key of written) {
        org.edit('Lead', fakeId('00Q', key), { Title: 'Scored' }, INTEGRATION);
      }
    };
    await reacting(1, keys(30));
    await reacting(60, keys(10));
    await stop(160);
    at(170);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Lead',
        deleted: 30,
        keptChanged: 0,
        redatedByAutomation: { count: 30, users: [INTEGRATION] },
      }),
    ]);
  });

  it('keeps one changed by hand between two of its writes, signed in as the user it writes as', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, keys(4));
    at(5);
    org.edit('Lead', fakeId('00Q', 1), { Title: 'By hand' });
    await burst(10, [5]);
    at(12);
    org.edit('Lead', fakeId('00Q', 2), { Title: 'By hand' });
    await burst(15, [3]);
    await stop(20);
    at(30);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted: 3, keptChanged: 2 }),
    ]);
    expect(org.all('Lead').map(({ Id }) => Id)).toEqual([HELD, fakeId('00Q', 1), fakeId('00Q', 2)]);
    // Said as a change since the run, not as someone else's.
    expect(result.objects[0]).not.toHaveProperty('keptChangedDuring');
  });

  it('keeps one a task was added under by hand between two of its writes', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, keys(3));
    at(5);
    org.add('Task', {
      Id: fakeId('00T', 1),
      WhoId: fakeId('00Q', 1),
      Subject: 'Call back',
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
    });
    await burst(10, [2]);
    await stop(20);
    at(30);

    const result = await remove();

    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', deleted: 2, keptDependents: 1 }),
    ]);
    expect(org.all('Task')).toHaveLength(1);
  });

  it('leaves as it is a record it wrote over that was changed by hand between two of its writes', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, [0, 1]);
    at(5);
    org.edit('Lead', HELD, { Title: 'By hand' });
    await burst(10, [1]);
    await stop(20);
    at(30);

    const result = await remove();

    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', restored: 0, keptChanged: 1 }),
    ]);
    expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'By hand' })]);
  });

  /*
   * The target goes on with a call whose connection broke, for ten minutes at
   * most: what it wrote then is dated between two of the session's writes, by
   * the session's user, as a change made by hand is.
   */
  it('gives back a record an update of it reached late, its answer lost, while it wrote nothing', async () => {
    const { org, burst, burstCut, stop, preview, remove } = session();
    await burst(1, [0, 1]);
    await burstCut(10, [0], 14);
    await burst(30, [1]);
    await stop(35);
    at(50);
    expect(org.all('Lead')).toContainEqual(expect.objectContaining({ Id: HELD, Title: 'At 10' }));

    const { givenBack, notes } = await preview();
    const result = await remove();

    expect(givenBack).toEqual([expect.objectContaining({ toGiveBack: 1, keptChanged: 0 })]);
    expect(notes).toEqual([
      expect.stringMatching(/^1 Lead record\(s\) the run's user last changed/),
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Lead', restored: 1, keptChanged: 0 }),
    ]);
    expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'Before' })]);
  });

  it('deletes a record it created that such an update wrote again, and keeps the one changed by hand since', async () => {
    const { org, burst, burstCut, stop, preview, remove } = session();
    await burst(1, [1, 2, 3]);
    await burstCut(10, [1, 3], 10.25);
    at(16);
    const third = org.all('Lead').find(({ Ext__c }) => Ext__c === 'K3')?.Id;
    org.edit('Lead', String(third), { Title: 'By hand' }, COLLEAGUE);
    await burst(30, [2]);
    await stop(35);
    at(50);

    const { outcome, notes } = await preview();
    const result = await remove();

    expect(outcome.preview?.objects).toEqual([
      expect.objectContaining({ toDelete: 2, keptChanged: 1 }),
    ]);
    expect(notes).toEqual([
      expect.stringMatching(/^1 Lead record\(s\) the run's user last changed/),
    ]);
    expect(result.objects).toEqual([expect.objectContaining({ deleted: 2, keptChanged: 1 })]);
    expect(org.all('Lead').map(({ Title }) => Title)).toEqual(['Before', 'By hand']);
  });

  it('keeps a record it created that its own user worked on minutes after such an update', async () => {
    const { org, burst, burstCut, stop, preview, remove } = session();
    await burst(1, [1, 2]);
    await burstCut(10, [1], 10.25);
    const first = org.all('Lead').find(({ Ext__c }) => Ext__c === 'K1')?.Id;
    at(14);
    org.edit('Lead', String(first), { Phone: '+33 1 99 00 10 20' }, MEMORY_ORG_USER);
    await burst(30, [2]);
    await stop(35);
    at(50);

    expect((await preview()).outcome.preview?.objects).toEqual([
      expect.objectContaining({ toDelete: 1, keptChanged: 1 }),
    ]);
    expect((await remove()).objects).toEqual([
      expect.objectContaining({ deleted: 1, keptChanged: 1 }),
    ]);
    expect(org.all('Lead').map(({ Ext__c }) => Ext__c)).toContain('K1');
  });

  it('leaves it as someone else made it after that update, or its own user more than ten minutes on', async () => {
    for (const [minute, by] of [
      [16, COLLEAGUE],
      [22, MEMORY_ORG_USER],
    ] as const) {
      const { org, burst, burstCut, stop, remove } = session();
      await burst(1, [0, 1]);
      await burstCut(10, [0], 14);
      at(minute);
      org.edit('Lead', HELD, { Title: 'By hand' }, by);
      await burst(30, [1]);
      await stop(35);
      at(50);

      const result = await remove();

      expect(result.restored).toEqual([expect.objectContaining({ restored: 0, keptChanged: 1 })]);
      expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'By hand' })]);
      at(0);
    }
  });

  it('gives back what someone typed before the call that wrote over it, one before having been refused', async () => {
    const { org, burst, burstRefused, stop, remove } = session();
    await burstRefused(1, [0], () => {
      org.edit('Lead', HELD, { Title: 'Typed' }, COLLEAGUE);
    });
    expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'At 1' })]);
    await burst(10, [0]);
    await stop(20);
    at(30);

    await remove();

    expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'Typed' })]);
  });

  it('gives back a record it wrote over, and wrote again', async () => {
    const { org, burst, stop, remove } = session();
    await burst(1, [0, 1]);
    await burst(10, [0]);
    await burst(15, [1]);
    await stop(20);
    at(30);

    await remove();

    expect(org.all('Lead')).toEqual([expect.objectContaining({ Id: HELD, Title: 'Before' })]);
  });
});
