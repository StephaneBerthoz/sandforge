import { describe, it, expect, vi } from 'vitest';
import type { RunCheckpointTaken, SyncExecutionResult } from '@sandforge/shared';
import * as path from 'node:path';
import type { Connection } from 'jsforce';
import type { BulkApiExecutor } from '../../core/engine/BulkApiExecutor';
import type { BulkApiManager } from '../../core/engine/BulkApiManager';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter';
import {
  IDS_PER_LINE,
  SCENARIO_COMPANION_SUFFIX,
  SYNC_RUNS_DIR,
  SyncRunCreations,
  configOrgsOf,
  configTargetOf,
  readRemovalState,
  createdCount,
  deletedCount,
  earlierRunsOf,
  madeAgainCount,
  notComingBackCount,
  overwrittenCount,
  readRunFile,
  settled,
  syncMatchFieldsOf,
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  writtenAgainBy,
  type SyncRunCreationsDeps,
  type SyncRunKept,
  afterTheLines,
  fileStoppedResult,
} from './SyncRunCreations';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const JOB = fakeId('750', 1);
const JOB2 = fakeId('750', 2);

const STORAGE = path.join(path.sep, 'storage');
const DIR = path.join(STORAGE, SYNC_RUNS_DIR);

/** A disk in memory, keyed as the platform writes paths. */
function memoryDisk(overrides: Partial<SyncRunCreationsDeps> = {}) {
  const files = new Map<string, string>();
  const deps: SyncRunCreationsDeps = {
    storagePath: STORAGE,
    readFile: vi.fn(async (filePath: string) => {
      const text = files.get(filePath);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    }),
    writeFile: vi.fn(async (filePath: string, content: string) => {
      files.set(filePath, content);
    }),
    appendFile: vi.fn(async (filePath: string, content: string) => {
      files.set(filePath, (files.get(filePath) ?? '') + content);
    }),
    rename: vi.fn(async (from: string, to: string) => {
      const text = files.get(from);
      if (text === undefined) throw new Error('ENOENT');
      files.set(to, text);
      files.delete(from);
    }),
    mkdir: vi.fn(async () => undefined),
    rm: vi.fn(async (filePath: string) => {
      files.delete(filePath);
    }),
    listFiles: vi.fn(async (dirPath: string) =>
      [...files]
        .filter(([filePath]) => path.dirname(filePath) === dirPath)
        .map(([filePath, text]) => ({ name: path.basename(filePath), size: text.length })),
    ),
    ...overrides,
  };
  return { files, deps };
}

const start = (runId: string, startedAt = '2026-10-14T08:00:00.000Z') => ({
  runId,
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  startedAt,
});

describe('SyncRunCreations — what a run created, kept as it writes it', () => {
  it('writes nothing for a run that creates nothing', async () => {
    const { files, deps } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    recorder.note('Account', []);
    await recorder.end({ status: 'success' });

    expect(await recorder.flush()).toBeUndefined();
    expect(files.size).toBe(0);
  });

  it('writes each write as it is noted, so a run a closed window stopped stays removable', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', [fakeId('001', 1), fakeId('001', 2)]);
    await recorder.flush();

    // No end line: the run never ended, and what it created is there.
    expect(files.get(path.join(DIR, 'run-1.ndjson'))?.split('\n').filter(Boolean)).toHaveLength(2);
    expect(await store.get('run-1')).toEqual({
      ...start('run-1'),
      writer: { pid: process.pid, hostStartedAt: expect.any(String) },
      lastWrittenAt: expect.any(String),
      firstWrittenAt: expect.any(String),
      lastWriteAt: expect.any(String),
      created: [{ objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] }],
      notAsRead: {},
    });
  });

  it('names in its first line the process writing the run, which every window reads back', async () => {
    const { deps } = memoryDisk({
      host: { pid: ANOTHER_PID, startedAt: '2026-10-14T07:00:00.000Z' },
    });
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.flush();

    expect((await store.get('run-1'))?.writer).toEqual({
      pid: ANOTHER_PID,
      hostStartedAt: '2026-10-14T07:00:00.000Z',
    });
  });

  it('names in its first line the field each object’s writes matched on, which its verification does not count, and reads a run whose value does not read without it', async () => {
    const { deps, files } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder({
      ...start('run-1'),
      matchFields: syncMatchFieldsOf([
        { objectApiName: 'Contact', externalIdField: 'Email_Key__c' },
        { objectApiName: 'Account' },
        // No API name: left out, never written.
        { objectApiName: 'Case', externalIdField: 'Key; DROP' },
      ]),
    });

    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.flush();

    expect((await store.get('run-1'))?.matchFields).toEqual({ Contact: 'Email_Key__c' });

    // Written otherwise by hand, the run is still read, and still removable.
    const file = path.join(DIR, 'run-1.ndjson');
    const [head, ...rest] = (files.get(file) ?? '').split('\n');
    const run = (JSON.parse(head) as { run: Record<string, unknown> }).run;
    files.set(
      file,
      [JSON.stringify({ run: { ...run, matchFields: { Contact: 'not a field' } } }), ...rest].join(
        '\n',
      ),
    );
    const read = await store.get('run-1');
    expect(read?.created).toEqual([{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }]);
    expect(read?.matchFields).toBeUndefined();
  });

  it('names every field of an object matched on fields, and still reads a file that names one', async () => {
    const { deps, files } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const matchFields = syncMatchFieldsOf([
      {
        objectApiName: 'Contact',
        operation: 'upsert',
        matchKey: ['Email', 'LastName'],
      },
      { objectApiName: 'Lead', operation: 'upsert', externalIdField: 'Key_Email__c' },
      // A key of an insert is none: refused before any run, never kept.
      { objectApiName: 'Case', operation: 'insert', matchKey: ['Subject'] },
    ]);
    expect(matchFields).toEqual({ Contact: ['Email', 'LastName'], Lead: 'Key_Email__c' });

    const recorder = store.recorder({ ...start('run-2'), matchFields });
    recorder.note('Contact', [fakeId('003', 2)]);
    await recorder.flush();
    expect((await store.get('run-2'))?.matchFields).toEqual({
      Contact: ['Email', 'LastName'],
      Lead: 'Key_Email__c',
    });

    // A file written before keys of fields, one field an object, reads as it did.
    const file = path.join(DIR, 'run-2.ndjson');
    const [head, ...rest] = (files.get(file) ?? '').split('\n');
    const run = (JSON.parse(head) as { run: Record<string, unknown> }).run;
    files.set(
      file,
      [JSON.stringify({ run: { ...run, matchFields: { Contact: 'Email_Key__c' } } }), ...rest].join(
        '\n',
      ),
    );
    expect((await store.get('run-2'))?.matchFields).toEqual({ Contact: 'Email_Key__c' });
  });

  it('reads back each object once, in the order first written, each id once, and how the run ended', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', [fakeId('001', 1)]);
    recorder.note('Contact', [fakeId('003', 1)]);
    // The same record by its 15-character id: kept once.
    recorder.note('Account', [fakeId('001', 2), fakeId('001', 1).slice(0, 15)]);
    recorder.note('ContentDocument', [fakeId('069', 1)]);
    await recorder.end({ status: 'partial', cancelled: true });

    const run = await store.get('run-1');
    expect(run?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      { objectApiName: 'ContentDocument', ids: [fakeId('069', 1)] },
    ]);
    expect(run?.end).toEqual({ at: expect.any(String), status: 'partial', cancelled: true });
    expect(run && createdCount(run)).toBe(4);
  });

  it('keeps which source record each record a write copied came from, the last copy of one written twice, and no id that is not one', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', [fakeId('001', 1), fakeId('001', 2)]);
    recorder.copies?.('Account', [
      [fakeId('001', 91), fakeId('001', 1)],
      [fakeId('001', 92), fakeId('001', 2)],
      ['not an id', fakeId('001', 3)],
    ]);
    // An upsert of the same source record later in the run found another copy.
    recorder.copies?.('Account', [[fakeId('001', 92), fakeId('001', 4)]]);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    expect(run?.copies).toEqual({
      [fakeId('001', 91)]: fakeId('001', 1),
      [fakeId('001', 92)]: fakeId('001', 4),
    });
    expect(run?.copiedOf).toEqual(['Account']);
    // What it created is as the run noted it: the copies name no creation.
    expect(run?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
    ]);
  });

  it('begins no file with the copies of a write: a run that wrote nothing else keeps none', async () => {
    const { files, deps } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    recorder.copies?.('Account', [[fakeId('001', 91), fakeId('001', 1)]]);
    await recorder.end({ status: 'success' });

    expect(files.size).toBe(0);
    // A file kept before runs named their copies reads with none.
    expect(
      readRunFile(
        `${JSON.stringify({ run: start('run-2') })}\n` +
          `${JSON.stringify({ object: 'Account', created: [fakeId('001', 1)] })}\n`,
      )?.copies,
    ).toBeUndefined();
  });

  it('writes what a call answered once, and of what the write created what no call answered', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [one, two, three] = [1, 2, 3].map((n) => fakeId('001', n));

    recorder.sending?.('Account', 2);
    recorder.answered?.('Account', [one, two]);
    recorder.noteUnanswered?.('Account', [one, two.slice(0, 15), three]);
    await recorder.end({ status: 'success' });

    const created = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { created?: string[] }).created)
      .filter((ids) => ids !== undefined);
    expect(created).toEqual([[one, two], [three]]);
    expect((await store.get('run-1'))?.created).toEqual([
      { objectApiName: 'Account', ids: [one, two, three] },
    ]);
  });

  it('notes every id again when the write dates records it wrote again, as a seed’s second pass does', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const id = fakeId('001', 1);

    recorder.answered?.('Account', [id]);
    recorder.note('Account', [id]);
    await recorder.flush();

    const lines = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '').split('\n').filter(Boolean);
    expect(lines).toHaveLength(3);
  });

  it('keeps every id of a call past what a line holds, its job answered', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const ids = Array.from({ length: IDS_PER_LINE + 2 }, (_, n) => fakeId('001', n));

    recorder.sending?.('Account', ids.length, { job: JOB });
    recorder.answered?.('Account', ids);
    recorder.noteUnanswered?.('Account', ids);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    expect(run?.created).toEqual([{ objectApiName: 'Account', ids }]);
    expect(run?.jobs ?? []).toEqual([]);
    // The run's first line, the call's, two of its answer, the end.
    expect(files.get(path.join(DIR, 'run-1.ndjson'))?.split('\n').filter(Boolean)).toHaveLength(5);
  });

  it('keeps every id noted past what a line holds', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const ids = Array.from({ length: IDS_PER_LINE + 2 }, (_, n) => fakeId('001', n));

    recorder.note('Account', ids);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.created).toEqual([{ objectApiName: 'Account', ids }]);
  });

  it('keeps no value that is not an id, nor an object name that is not one', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', ["x' OR Id != '", fakeId('001', 1)]);
    recorder.note('Account; DELETE', [fakeId('001', 2)]);
    await recorder.flush();

    expect((await store.get('run-1'))?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ]);
  });

  it('names the call a run had under way when its window closed, and none once the call answered', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const cut = store.recorder(start('run-cut'));
    cut.sending?.('Account', 2);
    cut.answered?.('Account', [fakeId('001', 1), fakeId('001', 2)]);
    cut.sending?.('Contact', 10_000);
    await cut.flush();
    const answered = store.recorder(start('run-answered'));
    answered.sending?.('Contact', 200);
    // A call that created nothing answers it all the same.
    answered.answered?.('Contact', []);
    await answered.flush();

    const run = await store.get('run-cut');
    expect(run?.inFlight).toEqual({
      objectApiName: 'Contact',
      rows: 10_000,
      at: expect.any(String),
    });
    expect(run?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
    ]);
    const other = await store.get('run-answered');
    expect(other?.inFlight).toBeUndefined();
    expect(other?.created).toEqual([]);
    // It wrote nothing, so it has no date of a last write.
    expect(other?.lastWrittenAt).toBeUndefined();
  });

  describe('the REST call a run stopped during, once a sweep looked through its window', () => {
    /** A run that created an account, then stopped during a call of three contacts. */
    async function cutDuringACall() {
      const disk = memoryDisk();
      const store = new SyncRunCreations(disk.deps);
      const cut = store.recorder(start('run-cut'));
      cut.sending?.('Account', 1);
      cut.answered?.('Account', [fakeId('001', 1)]);
      cut.sending?.('Contact', 3);
      await cut.flush();
      const call = (await store.get('run-cut'))?.inFlight;
      if (!call) throw new Error('the run names no call under way');
      return { ...disk, store, call };
    }

    it('is settled by a line of its own, and the run then names no call under way', async () => {
      const { files, store, call } = await cutDuringACall();
      const lastWriteAt = (await store.get('run-cut'))?.lastWriteAt;

      expect(
        await store.settleInFlight('run-cut', call, 'sweep-list', '2026-10-14T09:00:00.000Z'),
      ).toBe(true);

      const lines = (files.get(path.join(DIR, 'run-cut.ndjson')) ?? '').trim().split('\n');
      expect(JSON.parse(lines.at(-1) ?? '')).toEqual({
        callSettled: {
          object: 'Contact',
          at: call.at,
          by: 'sweep-list',
          settledAt: '2026-10-14T09:00:00.000Z',
        },
      });
      const run = await store.get('run-cut');
      expect(run?.inFlight).toBeUndefined();
      // Settling writes nothing to the org: the run's dates stay its own.
      expect(run?.lastWriteAt).toBe(lastWriteAt);
      expect(run?.created).toEqual([{ objectApiName: 'Account', ids: [fakeId('001', 1)] }]);
    });

    it('settles only the call of its object and its date, never another', () => {
      const text = [
        JSON.stringify({ run: start('run-other') }),
        JSON.stringify({ sending: { object: 'Contact', rows: 3, at: '2026-10-14T08:00:06.000Z' } }),
        // Of another object, and of the same object at another date.
        JSON.stringify({
          callSettled: {
            object: 'Lead',
            at: '2026-10-14T08:00:06.000Z',
            by: 'sweep',
            settledAt: '2026-10-14T09:00:00.000Z',
          },
        }),
        JSON.stringify({
          callSettled: {
            object: 'Contact',
            at: '2026-10-14T08:00:05.000Z',
            by: 'sweep',
            settledAt: '2026-10-14T09:00:00.000Z',
          },
        }),
      ].join('\n');

      expect(readRunFile(text)?.inFlight).toEqual({
        objectApiName: 'Contact',
        rows: 3,
        at: '2026-10-14T08:00:06.000Z',
      });
    });

    it('never settles a Bulk API job, which is read back by its id', () => {
      const text = [
        JSON.stringify({ run: { ...start('run-job'), answersNameJobs: true } }),
        JSON.stringify({
          sending: { object: 'Contact', rows: 300, at: '2026-10-14T08:00:06.000Z', job: JOB },
        }),
        JSON.stringify({
          callSettled: {
            object: 'Contact',
            at: '2026-10-14T08:00:06.000Z',
            by: 'sweep',
            settledAt: '2026-10-14T09:00:00.000Z',
          },
        }),
      ].join('\n');

      const run = readRunFile(text);
      expect(run?.inFlight).toMatchObject({ objectApiName: 'Contact', job: JOB });
      expect(run?.jobs?.map((job) => job.job)).toEqual([JOB]);
    });

    it('is settled for good once each record of an upsert was found, and named with those gone otherwise', async () => {
      const { files, store, call } = await cutDuringACall();
      const lastOf = () =>
        JSON.parse(files.get(path.join(DIR, 'run-cut.ndjson'))?.trim().split('\n').pop() ?? '');
      const readAt = '2026-10-14T09:00:00.000Z';

      expect(await store.keepUpsertLookedFor('run-cut', call, 2, readAt)).toBe(true);
      expect(lastOf()).toEqual({
        callReopened: { object: 'Contact', at: call.at, gone: 2, readAt },
      });
      expect((await store.get('run-cut'))?.inFlight).toMatchObject({ rows: 3, gone: 2 });

      expect(await store.keepUpsertLookedFor('run-cut', call, 0, readAt)).toBe(true);
      expect(lastOf()).toEqual({
        callSettled: { object: 'Contact', at: call.at, by: 'found', settledAt: readAt },
      });
      expect((await store.get('run-cut'))?.inFlight).toBeUndefined();

      expect(await store.keepUpsertLookedFor('run-cut', call, 1, '')).toBe(false);
      files.delete(path.join(DIR, 'run-cut.ndjson'));
      expect(await store.keepUpsertLookedFor('run-cut', call, 1, readAt)).toBe(false);
    });

    it('is not written for a run whose file is gone', async () => {
      const { files, store, call } = await cutDuringACall();
      files.delete(path.join(DIR, 'run-cut.ndjson'));

      expect(await store.settleInFlight('run-cut', call, 'sweep', '2026-10-14T09:00:00.000Z')).toBe(
        false,
      );
      expect(files.has(path.join(DIR, 'run-cut.ndjson'))).toBe(false);
    });
  });

  it('dates its last write by the records it wrote again after its last creation, creating nothing more', () => {
    // The accounts of a cycle are given their contacts' copies once the
    // contacts are in: dated by the creation alone, the removal read them as
    // changed since the run, and kept them.
    const text = [
      JSON.stringify({ run: start('run-cycle') }),
      JSON.stringify({
        object: 'Account',
        created: [fakeId('001', 1)],
        at: '2026-10-14T08:00:05.000Z',
      }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:09.000Z',
      }),
      JSON.stringify({ touched: { object: 'Account', rows: 1, at: '2026-10-14T08:00:40.000Z' } }),
      // Cut short by a closed window: left out.
      '{"touched": {"object": "Acc',
    ].join('\n');

    const run = readRunFile(text);

    expect(run?.lastWrittenAt).toBe('2026-10-14T08:00:40.000Z');
    expect(run?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
    ]);
  });

  it('writes a line for the records a run wrote again, which a later read dates its last write by', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-touched'));
    recorder.note('Account', [fakeId('001', 1)], '2026-10-14T08:00:05.000Z');
    recorder.touched?.('Account', 1);
    recorder.touched?.('Account', 0);
    await recorder.flush();

    const run = await store.get('run-touched');

    expect(Date.parse(run?.lastWrittenAt ?? '')).toBeGreaterThan(
      Date.parse('2026-10-14T08:00:05.000Z'),
    );
    expect(createdCount(run ?? { created: [] })).toBe(1);
  });

  it('dates its first write by its first call, an update before anything was created included', () => {
    // The sweep of its removal starts there: the tasks the target's flows
    // opened on the accounts it updated first were left out of a window that
    // began at its first creation.
    const text = [
      JSON.stringify({ run: start('run-update-first') }),
      JSON.stringify({ writing: { object: 'Account', rows: 3, at: '2026-10-14T08:00:02.000Z' } }),
      JSON.stringify({ sending: { object: 'Contact', rows: 2, at: '2026-10-14T08:00:06.000Z' } }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:09.000Z',
      }),
    ].join('\n');

    const run = readRunFile(text);

    expect(run?.firstWrittenAt).toBe('2026-10-14T08:00:02.000Z');
    // An update names no call under way, and creates nothing of the run's.
    expect(run?.inFlight).toBeUndefined();
    expect(run?.created).toEqual([{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }]);
    expect(run?.lastWrittenAt).toBe('2026-10-14T08:00:09.000Z');
    // A run kept before lines dated its updates: its first call, or what it first created.
    expect(
      readRunFile(
        text
          .split('\n')
          .filter((l) => !l.includes('writing'))
          .join('\n'),
      ),
    ).toEqual(expect.objectContaining({ firstWrittenAt: '2026-10-14T08:00:06.000Z' }));
  });

  it('writes the line of a first write that creates nothing with its file’s first line, each later one as it comes, and no file for a run that only updates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { files, deps } = memoryDisk();
      const store = new SyncRunCreations(deps);
      vi.setSystemTime(new Date('2026-10-14T08:00:02.000Z'));
      const updating = store.recorder(start('run-updates'));
      updating.writing?.('Account', 3);
      await updating.end({ status: 'success' });
      expect(files.size).toBe(0);

      const recorder = store.recorder(start('run-update-first'));
      recorder.writing?.('Account', 3);
      vi.setSystemTime(new Date('2026-10-14T08:00:05.000Z'));
      recorder.writing?.('Account', 2);
      vi.setSystemTime(new Date('2026-10-14T08:00:06.000Z'));
      recorder.sending?.('Contact', 2);
      recorder.answered?.('Contact', [fakeId('003', 1)]);
      vi.setSystemTime(new Date('2026-10-14T08:00:20.000Z'));
      // An update after the file began is no first write, but it is the
      // run's last: the sweep of its removal stops a minute after it.
      recorder.writing?.('Contact', 1);
      await recorder.end({ status: 'success' });

      const lines = [...files.values()][0].trim().split('\n');
      // The update before the file began, after the first, is earlier than
      // the line that began it: not kept.
      expect(lines.filter((line) => line.includes('"writing"'))).toEqual([
        JSON.stringify({ writing: { object: 'Account', rows: 3, at: '2026-10-14T08:00:02.000Z' } }),
        JSON.stringify({ writing: { object: 'Contact', rows: 1, at: '2026-10-14T08:00:20.000Z' } }),
      ]);
      expect(lines[1]).toContain('"writing"');
      const run = await store.get('run-update-first');
      expect(run?.firstWrittenAt).toBe('2026-10-14T08:00:02.000Z');
      expect(run?.lastWriteAt).toBe('2026-10-14T08:00:20.000Z');
      expect(run?.lastWrittenAt).toBe('2026-10-14T08:00:06.000Z');
      expect(run?.created).toEqual([{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names no call under way for a run that ended', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1)]);
    recorder.sending?.('Contact', 5);
    await recorder.end({ status: 'partial', cancelled: true });

    expect((await store.get('run-1'))?.inFlight).toBeUndefined();
  });

  it('keeps the Bulk API job of a write that failed after the org opened it, the run ended in failure', async () => {
    // The job ran on to its end in the target while the run failed polling
    // it: the run's end, written all the same, left the job's records with
    // no line of them and its removal took none of them.
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-failed'));
    const bulkExecutor = {
      shouldUseBulkApi: () => true,
      executeBulk: vi.fn(async (bulk: { onOpened?: (jobId: string) => void }) => {
        bulk.onOpened?.(JOB);
        throw new Error('INVALID_SESSION_ID: the poll of the job was refused');
      }),
    };
    const writer = new BulkDataWriter({
      connection: {} as unknown as Connection,
      bulkExecutor: bulkExecutor as unknown as BulkApiExecutor,
      bulkManager: {} as unknown as BulkApiManager,
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: vi.fn(),
      log: vi.fn(),
      calls: syncWriterCalls(recorder),
    });
    recorder.note('Account', [fakeId('001', 1)]);

    await expect(
      writer.insert(
        'Contact',
        Array.from({ length: 300 }, (_, n) => ({ LastName: `C${n}` })),
        200,
      ),
    ).rejects.toThrow('INVALID_SESSION_ID');
    await recorder.end({ status: 'failure' });

    const run = await store.get('run-failed');
    expect(run?.end?.status).toBe('failure');
    expect(run?.jobs).toEqual([
      { objectApiName: 'Contact', rows: 300, at: expect.any(String), job: JOB },
    ]);
    expect(run?.created).toEqual([{ objectApiName: 'Account', ids: [fakeId('001', 1)] }]);
  });

  it('keeps every job no line answers, whatever call of the same object came after it', () => {
    const text = [
      JSON.stringify({ run: { ...start('run-jobs'), answersNameJobs: true } }),
      JSON.stringify({ sending: { object: 'Contact', rows: 300, at: '2026-10-14T08:00:01.000Z' } }),
      JSON.stringify({
        sending: { object: 'Contact', rows: 300, at: '2026-10-14T08:00:02.000Z', job: JOB },
      }),
      // The job failed while it was polled; a REST call of the same object,
      // and its answer, which answers it and not the job.
      JSON.stringify({ sending: { object: 'Contact', rows: 2, at: '2026-10-14T08:00:30.000Z' } }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:31.000Z',
      }),
      JSON.stringify({ sending: { object: 'Lead', rows: 400, at: '2026-10-14T08:00:40.000Z' } }),
      JSON.stringify({
        sending: { object: 'Lead', rows: 400, at: '2026-10-14T08:00:41.000Z', job: JOB2 },
      }),
      JSON.stringify({
        object: 'Lead',
        created: [fakeId('00Q', 1)],
        at: '2026-10-14T08:01:10.000Z',
        job: JOB2,
      }),
      JSON.stringify({ end: { at: '2026-10-14T08:01:11.000Z', status: 'failure' } }),
    ].join('\n');

    const run = readRunFile(text);

    expect(run?.jobs).toEqual([
      { objectApiName: 'Contact', rows: 300, at: '2026-10-14T08:00:02.000Z', job: JOB },
    ]);
    expect(run?.inFlight).toBeUndefined();
    expect(run).not.toHaveProperty('answersNameJobs');
  });

  it('reads a file written before answers named their job: the next line of its object answers it', () => {
    const text = [
      JSON.stringify({ run: start('run-before') }),
      JSON.stringify({
        sending: { object: 'Contact', rows: 300, at: '2026-10-14T08:00:02.000Z', job: JOB },
      }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:31.000Z',
      }),
      JSON.stringify({
        sending: { object: 'Lead', rows: 400, at: '2026-10-14T08:00:41.000Z', job: JOB2 },
      }),
      JSON.stringify({ end: { at: '2026-10-14T08:01:11.000Z', status: 'failure' } }),
    ].join('\n');

    expect(readRunFile(text)?.jobs).toEqual([
      { objectApiName: 'Lead', rows: 400, at: '2026-10-14T08:00:41.000Z', job: JOB2 },
    ]);
  });

  it('names the job an answer answers, and an answer read back from the org answers it', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.sending?.('Contact', 300);
    recorder.sending?.('Contact', 300, { job: JOB });
    recorder.answered?.('Contact', [fakeId('003', 1)]);
    recorder.sending?.('Lead', 400);
    recorder.sending?.('Lead', 400, { job: JOB2 });
    await recorder.end({ status: 'failure' });

    const lines = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '').trim().split('\n');
    expect(JSON.parse(lines[0])).toMatchObject({ run: { answersNameJobs: true } });
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({ object: 'Contact', created: [fakeId('003', 1)], job: JOB }),
    );
    expect((await store.get('run-1'))?.jobs?.map((call) => call.job)).toEqual([JOB2]);

    expect(
      await store.answerInFlight(
        'run-1',
        'Lead',
        [fakeId('00Q', 1)],
        '2026-10-14T08:02:00.000Z',
        JOB2,
      ),
    ).toBe(true);
    const run = await store.get('run-1');
    expect(run?.jobs).toBeUndefined();
    expect(run?.created).toEqual([
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      { objectApiName: 'Lead', ids: [fakeId('00Q', 1)] },
    ]);
  });

  it('leaves to the next removal what a job created after one that took the run back while it ran', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const [ACCOUNT, LEAD] = [fakeId('001', 1), fakeId('00Q', 1)];
    files.set(
      path.join(DIR, 'run-taken.ndjson'),
      [
        JSON.stringify({ run: { ...start('run-taken'), answersNameJobs: true } }),
        JSON.stringify({ object: 'Account', created: [ACCOUNT], at: '2026-10-14T08:00:05.000Z' }),
        JSON.stringify({
          sending: { object: 'Lead', rows: 1, at: '2026-10-14T08:00:06.000Z', job: JOB },
        }),
        '',
      ].join('\n'),
    );
    await store.updateRemoval('run-taken', () => ({
      undo: {
        removedAt: '2026-10-14T08:01:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    }));
    const taken = await store.get('run-taken');
    expect(taken && syncRemovalPlan(taken)).toEqual([]);

    await store.answerInFlight('run-taken', 'Lead', [LEAD], '2026-10-14T08:02:00.000Z', JOB);

    const run = await store.get('run-taken');
    expect(run?.removal).toMatchObject({ undo: { notReached: 1 }, removalLeft: [LEAD] });
    expect(run && syncRemovalPlan(run)).toEqual([{ objectApiName: 'Lead', ids: [LEAD] }]);
  });

  it('dates apart the last write the run made itself from an answer a removal read back from the org since', async () => {
    // A removal dates the answer of a job by when the org ended it, which may
    // be long after the run stopped: the run's own writes stop at its own
    // last line, where the sweep of a run cut short stops looking.
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const text = [
      JSON.stringify({ run: { ...start('run-cut'), answersNameJobs: true } }),
      JSON.stringify({ sending: { object: 'Contact', rows: 2, at: '2026-10-14T08:00:06.000Z' } }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:09.000Z',
      }),
      JSON.stringify({
        sending: { object: 'Lead', rows: 400, at: '2026-10-14T08:00:20.000Z', job: JOB },
      }),
    ].join('\n');
    files.set(path.join(DIR, 'run-cut.ndjson'), `${text}\n`);

    await store.answerInFlight(
      'run-cut',
      'Lead',
      [fakeId('00Q', 1)],
      '2026-10-14T09:30:00.000Z',
      JOB,
    );

    const lines = (files.get(path.join(DIR, 'run-cut.ndjson')) ?? '').trim().split('\n');
    expect(JSON.parse(lines.at(-1) ?? '')).toMatchObject({ job: JOB, readBack: true });
    const run = await store.get('run-cut');
    expect(run?.lastWriteAt).toBe('2026-10-14T09:30:00.000Z');
    expect(run?.lastOwnWriteAt).toBe('2026-10-14T08:00:20.000Z');
    // A run no removal read anything back for names no other date.
    expect(readRunFile(text)?.lastOwnWriteAt).toBeUndefined();
  });

  it('dates its last write by the latest line, an update or the answer of a call that created nothing included', () => {
    const text = [
      JSON.stringify({ run: start('run-last') }),
      JSON.stringify({ sending: { object: 'Contact', rows: 2, at: '2026-10-14T08:00:06.000Z' } }),
      JSON.stringify({
        object: 'Contact',
        created: [fakeId('003', 1)],
        at: '2026-10-14T08:00:09.000Z',
      }),
      JSON.stringify({ writing: { object: 'Account', rows: 30, at: '2026-10-14T08:03:00.000Z' } }),
      JSON.stringify({ writing: { object: 'Account', rows: 30, at: '2026-10-14T08:04:30.000Z' } }),
      // An upsert whose rows all matched: it created nothing, and updated them.
      JSON.stringify({ sending: { object: 'Lead', rows: 5, at: '2026-10-14T08:05:00.000Z' } }),
      JSON.stringify({ object: 'Lead', created: [], at: '2026-10-14T08:05:20.000Z' }),
      JSON.stringify({ end: { at: '2026-10-14T08:09:00.000Z', status: 'success' } }),
    ].join('\n');

    const run = readRunFile(text);

    expect(run?.lastWriteAt).toBe('2026-10-14T08:05:20.000Z');
    // What it created, as its removal reads changes since against.
    expect(run?.lastWrittenAt).toBe('2026-10-14T08:00:09.000Z');
    expect(run?.firstWrittenAt).toBe('2026-10-14T08:00:06.000Z');
  });

  it('leaves out a line a closed window cut short, and reads the rest', () => {
    const text =
      `${JSON.stringify({ run: start('run-1') })}\n` +
      `${JSON.stringify({ object: 'Account', created: [fakeId('001', 1)] })}\n` +
      '{"object":"Account","created":["001000';

    expect(readRunFile(text)?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ]);
  });

  it('says once why what was noted could not be written, and never throws', async () => {
    const { deps } = memoryDisk({
      appendFile: vi.fn(async () => {
        throw new Error('ENOSPC: no space left on device');
      }),
    });
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    expect(() => recorder.note('Account', [fakeId('001', 1)])).not.toThrow();
    expect(await recorder.flush()).toBe('ENOSPC: no space left on device');
    recorder.note('Account', [fakeId('001', 2)]);
    expect(await recorder.flush()).toBe('ENOSPC: no space left on device');
    expect(deps.appendFile).toHaveBeenCalledTimes(1);
  });

  it('keeps what a run creates when room cannot be made for it', async () => {
    const { deps } = memoryDisk({
      listFiles: vi.fn(async () => {
        throw new Error('EACCES: permission denied');
      }),
    });
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Account', [fakeId('001', 1)]);

    expect(await recorder.flush()).toBeUndefined();
    expect((await store.get('run-1'))?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ]);
  });

  it('lists every run kept, newest first, and leaves out a file that names none', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const older = store.recorder(start('run-1', '2026-10-13T08:00:00.000Z'));
    const newer = store.recorder(start('run-2', '2026-10-14T08:00:00.000Z'));
    older.note('Account', [fakeId('001', 1)]);
    newer.note('Account', [fakeId('001', 2)]);
    await Promise.all([older.flush(), newer.flush()]);
    files.set(path.join(DIR, 'stray.ndjson'), 'not a run\n');

    expect((await store.list()).map((run) => run.runId)).toEqual(['run-2', 'run-1']);
  });

  it('tells without reading a file that a run was added or went on since, but for the one left out', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const noted = async (runId: string, n: number): Promise<void> => {
      const recorder = store.recorder(start(runId));
      recorder.note('Account', [fakeId('001', n)]);
      await recorder.flush();
    };
    const none = await store.stamp();
    await noted('session-1', 1);
    expect(await store.stamp('session-1')).toBe(none);

    await noted('run-1', 2);
    const added = await store.stamp('session-1');
    expect(added).not.toBe(none);
    expect(await store.stamp('session-1')).toBe(added);
    expect(await store.stamp()).not.toBe(added);

    await noted('run-1', 3);
    expect(await store.stamp('session-1')).not.toBe(added);
    expect(deps.readFile).not.toHaveBeenCalled();
  });

  it('keeps what the removals of a run did beside it, read back with it', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1), fakeId('001', 2)]);
    await recorder.end({ status: 'success' });

    await store.updateRemoval('run-1', (state) => ({
      ...state,
      undo: {
        removedAt: '2026-10-14T09:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 1,
        refused: 0,
      },
      removalLeft: [fakeId('001', 2)],
    }));

    expect((await store.get('run-1'))?.removal).toEqual({
      undo: {
        removedAt: '2026-10-14T09:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 1,
        refused: 0,
      },
      removalLeft: [fakeId('001', 2)],
    });
    // Written through a file renamed over it.
    expect(deps.rename).toHaveBeenCalledWith(
      expect.stringMatching(/run-1\.removal\.json\.\d+\.tmp$/),
      path.join(DIR, 'run-1.removal.json'),
    );
  });

  it('keeps with when a removal ran the records someone changed as it waited for the connection', async () => {
    const store = new SyncRunCreations(memoryDisk().deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Account', [fakeId('001', 1), fakeId('001', 2)]);
    await recorder.end({ status: 'success' });
    const span = {
      first: '2026-10-14T09:00:00.000Z',
      last: '2026-10-14T09:01:00.000Z',
      userId: fakeId('005', 1),
    };
    const told = { ...span, changedAsItWrote: [fakeId('001', 2)] };
    await store.updateRemoval('run-1', () => ({ removalSpans: [told] }));
    expect((await store.get('run-1'))?.removal?.removalSpans).toEqual([told]);

    // Read as anything else, it is left out alone.
    expect(
      readRemovalState({ version: 1, removalSpans: [{ ...told, changedAsItWrote: [7] }] }),
    ).toEqual({ removalSpans: [span] });
  });

  describe('within their bounds', () => {
    /** A run of `count` accounts, its removal settled or not. */
    async function seedRun(
      store: SyncRunCreations,
      runId: string,
      startedAt: string,
      count: number,
      settled: boolean,
    ): Promise<void> {
      const recorder = store.recorder(start(runId, startedAt));
      recorder.note(
        'Account',
        Array.from({ length: count }, (_, n) => fakeId('001', n + 1)),
      );
      await recorder.end({ status: 'success' });
      if (settled) {
        await store.updateRemoval(runId, () => ({
          undo: {
            removedAt: '2026-10-14T09:00:00.000Z',
            deleted: count,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        }));
      }
    }

    it('drops the runs removed with nothing left first, oldest first, past the soft bound', async () => {
      const { deps } = memoryDisk();
      const seeding = new SyncRunCreations(deps);
      await seedRun(seeding, 'old-settled', '2026-10-01T00:00:00.000Z', 40, true);
      await seedRun(seeding, 'old-kept', '2026-10-02T00:00:00.000Z', 40, false);
      const store = new SyncRunCreations({ ...deps, maxBytes: 1_500, hardMaxBytes: 100_000 });

      const recorder = store.recorder(start('new', '2026-10-14T00:00:00.000Z'));
      recorder.note('Account', [fakeId('001', 1)]);
      await recorder.flush();

      expect((await store.list()).map((run) => run.runId)).toEqual(['new', 'old-kept']);
    });

    it('tells of a run removed with nothing left before the soft bound drops it, its file still there', async () => {
      const { files, deps } = memoryDisk();
      const seeding = new SyncRunCreations(deps);
      await seedRun(seeding, 'old-settled', '2026-10-01T00:00:00.000Z', 40, true);
      await seedRun(seeding, 'old-kept', '2026-10-02T00:00:00.000Z', 40, false);
      const told: Array<{ runId: string; filed: boolean }> = [];
      const onDropped = vi.fn();
      const store = new SyncRunCreations({
        ...deps,
        maxBytes: 1_500,
        hardMaxBytes: 100_000,
        onDropped,
        onSettled: async ({ runId }) => {
          told.push({ runId, filed: [...files.keys()].some((file) => file.includes(runId)) });
        },
      });

      const recorder = store.recorder(start('new', '2026-10-14T00:00:00.000Z'));
      recorder.note('Account', [fakeId('001', 1)]);
      await recorder.flush();

      expect(told).toEqual([{ runId: 'old-settled', filed: true }]);
      expect(onDropped).not.toHaveBeenCalled();
      expect((await store.list()).map((run) => run.runId)).toEqual(['new', 'old-kept']);
    });

    it('drops the oldest runs whatever they hold past the hard bound, never the one beginning', async () => {
      const { deps } = memoryDisk();
      const seeding = new SyncRunCreations(deps);
      await seedRun(seeding, 'oldest', '2026-10-01T00:00:00.000Z', 40, false);
      await seedRun(seeding, 'older', '2026-10-02T00:00:00.000Z', 40, false);
      const store = new SyncRunCreations({ ...deps, maxBytes: 1_000, hardMaxBytes: 1_500 });

      const recorder = store.recorder(start('new', '2026-10-14T00:00:00.000Z'));
      recorder.note('Account', [fakeId('001', 1)]);
      await recorder.flush();

      expect((await store.list()).map((run) => run.runId)).toEqual(['new', 'older']);
    });

    it('says which run the hard bound dropped though its records were still in its org', async () => {
      const { deps } = memoryDisk();
      const seeding = new SyncRunCreations(deps);
      await seedRun(seeding, 'oldest', '2026-10-01T00:00:00.000Z', 40, false);
      await seedRun(seeding, 'older', '2026-10-02T00:00:00.000Z', 40, false);
      const dropped: Array<{ runId: string; created: number }> = [];
      const store = new SyncRunCreations({
        ...deps,
        maxBytes: 1_000,
        hardMaxBytes: 1_500,
        onDropped: (run) => dropped.push({ runId: run.runId, created: createdCount(run) }),
      });

      const recorder = store.recorder(start('new', '2026-10-14T00:00:00.000Z'));
      recorder.note('Account', [fakeId('001', 1)]);
      await recorder.flush();

      expect(dropped).toEqual([{ runId: 'oldest', created: 40 }]);
    });

    it("drops a scenario's companion file with the run the bound drops, and keeps the others'", async () => {
      const { files, deps } = memoryDisk();
      const seeding = new SyncRunCreations(deps);
      await seedRun(seeding, 'old-settled', '2026-10-01T00:00:00.000Z', 40, true);
      await seedRun(seeding, 'old-kept', '2026-10-02T00:00:00.000Z', 40, false);
      files.set(path.join(DIR, `old-settled${SCENARIO_COMPANION_SUFFIX}`), '{"version":1}');
      files.set(path.join(DIR, `old-kept${SCENARIO_COMPANION_SUFFIX}`), '{"version":1}');
      const store = new SyncRunCreations({ ...deps, maxBytes: 1_500, hardMaxBytes: 100_000 });

      const recorder = store.recorder(start('new', '2026-10-14T00:00:00.000Z'));
      recorder.note('Account', [fakeId('001', 1)]);
      await recorder.flush();

      expect(files.has(path.join(DIR, `old-settled${SCENARIO_COMPANION_SUFFIX}`))).toBe(false);
      expect(files.has(path.join(DIR, `old-kept${SCENARIO_COMPANION_SUFFIX}`))).toBe(true);
    });
  });

  it("forgets a scenario's companion file with its run, named as the run's file is", async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run:1'));
    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.end({ status: 'success' });
    files.set(path.join(DIR, `run_1${SCENARIO_COMPANION_SUFFIX}`), '{"version":1}');

    await store.forget('run:1');

    expect([...files.keys()]).toEqual([]);
  });
});

describe('earlierRunsOf and writtenAgainBy — the runs of the same target', () => {
  /** The org both runs wrote to, by its Organization id, 18 and 15 characters. */
  const ORG = fakeId('00D', 1);
  const OTHER_ORG = fakeId('00D', 2);

  /** Two runs that created the same account, the second a day after the first. */
  async function twoRuns(
    first: { targetOrgId: string; targetAlias?: string; targetOrganizationId?: string },
    second: { targetOrgId: string; targetAlias?: string; targetOrganizationId?: string },
  ) {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const older = store.recorder({ ...start('run-1', '2026-10-13T08:00:00.000Z'), ...first });
    const newer = store.recorder({ ...start('run-2', '2026-10-14T08:00:00.000Z'), ...second });
    older.note('Account', [fakeId('001', 1)]);
    newer.note('Account', [fakeId('001', 1)]);
    await Promise.all([older.end({ status: 'success' }), newer.end({ status: 'success' })]);
    const runs = await store.list();
    const byId = (runId: string) => runs.find((run) => run.runId === runId) as SyncRunKept;
    return { runs, older: byId('run-1'), newer: byId('run-2') };
  }

  it('takes two command-line runs of one org under two aliases for runs of the same target', async () => {
    // A run of the command line names the org by the alias it was given,
    // and by its Organization id beside it: two aliases of one org were two
    // targets, and the older run's removal read as changed since it what the
    // newer one's had given back.
    const { runs, older, newer } = await twoRuns(
      { targetOrgId: 'dev-a', targetOrganizationId: ORG },
      { targetOrgId: 'dev-b', targetOrganizationId: ORG.slice(0, 15) },
    );

    expect(earlierRunsOf(newer, runs).map((run) => run.runId)).toEqual(['run-1']);
    expect(writtenAgainBy(older, runs).map((run) => run.runId)).toEqual(['run-2']);
  });

  it('takes two runs under one alias that named two orgs for runs of two targets', async () => {
    const { runs, older, newer } = await twoRuns(
      { targetOrgId: 'dev', targetOrganizationId: ORG },
      { targetOrgId: 'dev', targetOrganizationId: OTHER_ORG },
    );

    expect(earlierRunsOf(newer, runs)).toEqual([]);
    expect(writtenAgainBy(older, runs)).toEqual([]);
  });

  it('takes a command-line run that names its target by the org’s id and one written before under its alias for runs of the same target', async () => {
    const { runs, older, newer } = await twoRuns(
      { targetOrgId: 'dev-a', targetOrganizationId: ORG },
      { targetOrgId: ORG, targetAlias: 'dev-b', targetOrganizationId: ORG },
    );

    expect(earlierRunsOf(newer, runs).map((run) => run.runId)).toEqual(['run-1']);
    expect(writtenAgainBy(older, runs).map((run) => run.runId)).toEqual(['run-2']);
  });

  it('takes the panel’s runs into a sandbox refreshed since it was registered for runs of the same target', async () => {
    // A run of the panel names the org by the id it was registered under, and
    // the one it answers with beside it: before, a pipeline's alone, which
    // named the registered id twice.
    const now = { targetOrgId: ORG, targetOrganizationId: OTHER_ORG };
    for (const before of [{ targetOrgId: ORG }, { targetOrgId: ORG, targetOrganizationId: ORG }]) {
      const { runs, newer } = await twoRuns(before, now);
      expect(earlierRunsOf(newer, runs).map((run) => run.runId)).toEqual(['run-1']);
    }
    // And one of the command line, which knows the org by that id alone.
    const both = await twoRuns(
      { targetOrgId: OTHER_ORG, targetAlias: 'dev', targetOrganizationId: OTHER_ORG },
      now,
    );
    expect(earlierRunsOf(both.newer, both.runs).map((run) => run.runId)).toEqual(['run-1']);
    // A second refresh makes it another org.
    const later = await twoRuns(now, { targetOrgId: ORG, targetOrganizationId: fakeId('00D', 3) });
    expect(earlierRunsOf(later.newer, later.runs)).toEqual([]);
  });

  it('reads the target by the name the runs give it when one names no Organization id, as the panel’s do', async () => {
    const same = await twoRuns({ targetOrgId: 'tgt-org' }, { targetOrgId: 'tgt-org' });
    expect(earlierRunsOf(same.newer, same.runs).map((run) => run.runId)).toEqual(['run-1']);

    const other = await twoRuns(
      { targetOrgId: 'dev-a', targetOrganizationId: ORG },
      { targetOrgId: 'dev-b' },
    );
    expect(earlierRunsOf(other.newer, other.runs)).toEqual([]);
  });
});

describe('configTargetOf — the target as a run’s configuration keeps it', () => {
  const ORG = fakeId('00D', 1);

  it('keeps the alias a command line was given beside the org’s own id, and names the target by it, which its configuration keeps its watermarks, files and links under', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder({
      ...start('run-1'),
      targetOrgId: ORG,
      targetAlias: 'dev',
      targetOrganizationId: ORG,
    });
    recorder.note('Account', [fakeId('001', 1)]);
    await recorder.end({ status: 'success' });

    const [run] = await store.list();
    expect(run).toMatchObject({ targetOrgId: ORG, targetAlias: 'dev', targetOrganizationId: ORG });
    expect(configTargetOf(run)).toBe('dev');
  });

  it('names the target as the run names it where it keeps no alias: the panel’s registered id, or the alias a command line’s file written before kept there', () => {
    expect(configTargetOf({ targetOrgId: 'tgt-org' })).toBe('tgt-org');
    expect(configTargetOf({ targetOrgId: 'dev' })).toBe('dev');
  });
});

describe('configOrgsOf — the two orgs of a run as its configuration keeps them', () => {
  const [SOURCE, TARGET, LIVE] = [1, 2, 3].map((n) => fakeId('00D', n));

  it('are the aliases of a command line, each with the org’s own id, one its file names the target by among them', () => {
    const line = { sourceOrgId: 'prod', sourceOrganizationId: SOURCE, targetAlias: 'dev' };
    const orgs = {
      sourceOrgId: 'prod',
      sourceOrganizationId: SOURCE,
      targetOrgId: 'dev',
      targetOrganizationId: TARGET,
    };
    expect(configOrgsOf({ ...line, targetOrgId: TARGET, targetOrganizationId: TARGET })).toEqual(
      orgs,
    );
    expect(configOrgsOf({ ...line, targetOrgId: TARGET })).toEqual(orgs);
  });

  it('are the names of the panel’s registry, none of them given for the id of the org that answers', () => {
    const panel = { sourceOrgId: SOURCE, targetOrgId: TARGET };
    expect(configOrgsOf(panel)).toEqual(panel);
    // A pipeline's run says the id its target answered with.
    expect(configOrgsOf({ ...panel, targetOrganizationId: LIVE })).toEqual({
      ...panel,
      targetOrganizationId: LIVE,
    });
  });
});

describe('syncRemovalPlan', () => {
  const created = [
    { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
    { objectApiName: 'Attachment', ids: [fakeId('00P', 1)] },
    { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
    { objectApiName: 'ContentDocument', ids: [fakeId('069', 1)] },
  ];

  it('takes the files first, then each object in the reverse of the order written, the last record first', () => {
    expect(syncRemovalPlan({ created })).toEqual([
      { objectApiName: 'ContentDocument', ids: [fakeId('069', 1)] },
      { objectApiName: 'Attachment', ids: [fakeId('00P', 1)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      { objectApiName: 'Account', ids: [fakeId('001', 2), fakeId('001', 1)] },
    ]);
  });

  it('takes only what earlier removals left', () => {
    expect(
      syncRemovalPlan({
        created,
        removal: {
          undo: {
            removedAt: '2026-10-14T09:00:00.000Z',
            deleted: 4,
            alreadyGone: 0,
            kept: 1,
            refused: 0,
          },
          removalLeft: [fakeId('001', 1)],
        },
      }),
    ).toEqual([{ objectApiName: 'Account', ids: [fakeId('001', 1)] }]);
  });

  it('takes nothing once a removal left none', () => {
    expect(
      syncRemovalPlan({
        created,
        removal: {
          undo: {
            removedAt: '2026-10-14T09:00:00.000Z',
            deleted: 5,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        },
      }),
    ).toEqual([]);
  });
});

describe('SyncRunCreations — what a run wrote over, named as it goes', () => {
  const HELD1 = fakeId('001', 11);
  const HELD2 = fakeId('001', 12);
  const BACKUP = 'sync-before-run-1';
  const head = JSON.stringify({ run: { ...start('run-1'), answersNameJobs: true } });
  const over = (ids: string[], at: string, backup = BACKUP): string =>
    JSON.stringify({ overwriting: { object: 'Account', backup, ids, at } });
  const answer = (notWritten: string[], at: string): string =>
    JSON.stringify({ overwrote: { object: 'Account', notWritten, at } });

  it('begins the file of a run that only writes over records, and reads back what it wrote over', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.writing?.('Account', 2);
    recorder.overwriting?.('Account', BACKUP, [HELD1, HELD2]);
    recorder.overwrote?.('Account', []);
    await recorder.end({ status: 'success' });

    const text = files.get(path.join(DIR, 'run-1.ndjson')) ?? '';
    expect(text.split('\n').filter(Boolean)).toHaveLength(5);
    const run = await store.get('run-1');
    expect(run?.overwritten).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [HELD1, HELD2] },
    ]);
    expect(run?.created).toEqual([]);
    expect(overwrittenCount(run ?? { overwritten: [] })).toBe(2);
    expect(recorder.overwrittenCount?.()).toBe(2);
  });

  it('takes back a record the call did not write, unless an earlier call wrote over it', () => {
    const lines = [
      head,
      over([HELD1], '2026-10-14T08:01:00.000Z'),
      answer([], '2026-10-14T08:01:01.000Z'),
      // A second call writes HELD1 again and HELD2 for the first time; it writes neither.
      over([HELD1, HELD2], '2026-10-14T08:02:00.000Z'),
      answer([HELD1, HELD2], '2026-10-14T08:02:01.000Z'),
    ];

    const run = readRunFile(`${lines.join('\n')}\n`);

    expect(run?.overwritten).toEqual([{ objectApiName: 'Account', backup: BACKUP, ids: [HELD1] }]);
    expect(run?.lastWriteAt).toBe('2026-10-14T08:02:01.000Z');
    expect(run?.firstWrittenAt).toBe('2026-10-14T08:01:00.000Z');
  });

  it('keeps when each record it wrote over was last modified before it first wrote it, and by whom', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const COLLEAGUE = fakeId('005', 42);

    recorder.overwriting?.(
      'Account',
      BACKUP,
      [HELD1, HELD2],
      [
        { id: HELD1, at: '2026-10-14T07:30:00.000+0000', by: COLLEAGUE },
        { id: HELD2, at: '2026-10-14T07:00:00.000+0000' },
        // Not an id: never written.
        { id: '../x', at: '2026-10-14T07:00:00.000+0000' },
      ],
    );
    recorder.overwrote?.('Account', []);
    // Written again by the run: the stamps from before its first write stay.
    recorder.overwriting?.(
      'Account',
      BACKUP,
      [HELD1],
      [{ id: HELD1, at: '2026-10-14T08:00:00.000+0000', by: fakeId('005', 1) }],
    );
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.heldBefore).toEqual({
      [HELD1.slice(0, 15)]: { at: '2026-10-14T07:30:00.000+0000', by: COLLEAGUE },
      [HELD2.slice(0, 15)]: { at: '2026-10-14T07:00:00.000+0000' },
    });
  });

  it('reads a file kept before the stamps were, with none of them', () => {
    const run = readRunFile(`${[head, over([HELD1], '2026-10-14T08:01:00.000Z')].join('\n')}\n`);

    expect(run?.overwritten).toHaveLength(1);
    expect(run).not.toHaveProperty('heldBefore');
  });

  it('keeps named what a call cut short wrote over, its answer never written', () => {
    const lines = [head, over([HELD1, HELD2], '2026-10-14T08:01:00.000Z')];

    expect(readRunFile(lines.join('\n'))?.overwritten).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [HELD1, HELD2], cut: true },
    ]);
    // Answered since, its last write is dated: nothing of it was cut.
    lines.push(answer([], '2026-10-14T08:01:01.000Z'));
    expect(readRunFile(lines.join('\n'))?.overwritten).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [HELD1, HELD2] },
    ]);
  });

  it('reads no backup the DataOps store could not name its files by', () => {
    const lines = [
      head,
      over([HELD1], '2026-10-14T08:01:00.000Z', '../escape'),
      over([HELD2], '2026-10-14T08:01:00.000Z', 'a__b'),
    ];

    expect(readRunFile(lines.join('\n'))?.overwritten).toBeUndefined();
  });

  it('keeps what its removals put back, and is settled once nothing is left to put back', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.overwriting?.('Account', BACKUP, [HELD1, HELD2]);
    recorder.overwrote?.('Account', []);
    await recorder.end({ status: 'success' });
    const run = await store.get('run-1');
    if (!run) throw new Error('kept no run');
    expect(settled(run)).toBe(false);

    await store.updateRemoval('run-1', () => ({ restoreLeft: [HELD2] }));
    const once = (await store.get('run-1')) ?? run;
    expect(once.removal).toEqual({ restoreLeft: [HELD2] });
    expect(syncRestorePlan(once)).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [HELD2] },
    ]);
    expect(settled(once)).toBe(false);

    await store.updateRemoval('run-1', () => ({
      restoreLeft: [],
      restoredAt: '2026-10-14T09:00:00.000Z',
    }));
    const twice = (await store.get('run-1')) ?? run;
    expect(syncRestorePlan(twice)).toEqual([]);
    expect(settled(twice)).toBe(true);
  });

  it('names as one, of the rows of both, two calls of an object that went in the same millisecond and broke', () => {
    const at = '2026-10-14T08:00:01.000Z';
    const lines = [
      { run: { ...start('run-1'), startedAt: at } },
      { sending: { object: 'Contact', rows: 3, at } },
      { broken: { object: 'Contact', rows: 3, at, brokeAt: '2026-10-14T08:00:02.000Z' } },
      { sending: { object: 'Contact', rows: 2, at } },
      { broken: { object: 'Contact', rows: 2, at, brokeAt: '2026-10-14T08:00:02.001Z' } },
    ].map((line) => JSON.stringify(line));

    expect(readRunFile(lines.join('\n'))?.brokenCalls).toEqual([
      { objectApiName: 'Contact', rows: 5, at },
    ]);
  });

  it('is not settled while a call that broke once out stays named, removed or not, and is once a sweep settled it', async () => {
    // Read as removed with nothing left, its file went at the next bound, and
    // the call's rows in the org with it.
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.sending?.('Contact', 3);
    recorder.broken?.('Contact', 3);
    await recorder.end({ status: 'partial' });
    await store.updateRemoval('run-1', () => ({
      undo: {
        removedAt: '2026-10-14T09:00:00.000Z',
        deleted: 0,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
    }));
    const removed = await store.get('run-1');
    if (!removed) throw new Error('kept no run');
    expect(removed.brokenCalls).toHaveLength(1);
    expect(settled(removed)).toBe(false);

    const [call] = removed.brokenCalls ?? [];
    await store.settleInFlight('run-1', call, 'sweep', '2026-10-14T09:01:00.000Z');
    const swept = await store.get('run-1');
    expect(swept?.brokenCalls).toBeUndefined();
    expect(settled(swept!)).toBe(true);
  });
});

describe('SyncRunCreations — what a run deletes, named before each call', () => {
  const [G1, G2, G3] = [fakeId('001', 21), fakeId('001', 22), fakeId('001', 23)];
  const fileOf = (files: Map<string, string>): string =>
    files.get(path.join(DIR, 'run-1.ndjson')) ?? '';

  it('begins the file before the first call goes, and reads back what it deleted, those the org refused left out', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const COLLEAGUE = fakeId('005', 42);

    recorder.toDelete?.(
      'Account',
      [G1, G2],
      [{ id: G1, at: '2026-10-14T07:30:00.000+0000', by: COLLEAGUE }],
    );
    expect(files.size).toBe(0);
    await recorder.deleting?.('Account', [G1, G2]);

    expect(fileOf(files)).toContain(`{"deleting":{"object":"Account","ids":["${G1}","${G2}"]`);
    recorder.deleteAnswered?.('Account', [G2]);
    // Told once more by the write as it returned: named already.
    recorder.deleted?.('Account', [G1]);
    await recorder.end({ status: 'partial' });

    expect(fileOf(files)).not.toContain('"deleted"');
    const run = await store.get('run-1');
    expect(run?.deleted).toEqual([{ objectApiName: 'Account', ids: [G1] }]);
    expect(run?.heldBefore).toEqual({
      [G1.slice(0, 15)]: { at: '2026-10-14T07:30:00.000+0000', by: COLLEAGUE },
    });
    expect(run?.firstWrittenAt).toBeDefined();
  });

  it('keeps which of them the org brings back no more, whatever a line holds, and none where it was not told', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const many = Array.from({ length: IDS_PER_LINE + 10 }, (_, n) => fakeId('003', 1_000 + n));

    recorder.toDelete?.('Contact', many);
    await recorder.deleting?.('Contact', many);
    recorder.deleteAnswered?.('Contact', []);
    recorder.notComingBack?.('Contact', many);
    recorder.toDelete?.('Account', [G1]);
    await recorder.deleting?.('Account', [G1]);
    recorder.deleteAnswered?.('Account', []);
    await recorder.flush();

    const run = await store.get('run-1');
    expect(run?.notComingBack).toEqual([{ objectApiName: 'Contact', ids: many }]);
    // They stay among those it deleted, whose removal asks the org for each.
    expect(run?.deleted).toEqual([
      { objectApiName: 'Contact', ids: many },
      { objectApiName: 'Account', ids: [G1] },
    ]);

    const other = store.recorder(start('run-2'));
    other.toDelete?.('Account', [G2]);
    await other.deleting?.('Account', [G2]);
    await other.flush();
    expect(await store.get('run-2')).not.toHaveProperty('notComingBack');
  });

  it('names what the org deleted along with them, whatever a line holds, which comes back with those still to bring back', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [back, lost] = [fakeId('001', 61), fakeId('001', 62)];
    const tasks = Array.from({ length: IDS_PER_LINE + 10 }, (_, n) => ({
      id: fakeId('00T', 1_000 + n),
      under: back,
    }));
    const [withTheLost, itsOwn] = [fakeId('00T', 51), fakeId('07k', 51)];
    recorder.deleted?.('Account', [back, lost]);
    recorder.notComingBack?.('Account', [lost]);
    recorder.wentAlong?.('Task', [...tasks, { id: withTheLost, under: lost }]);
    // A relation the run deleted itself, counted with what it deleted.
    recorder.wentAlong?.('AccountContactRelation', [{ id: itsOwn, under: back }]);
    recorder.deleted?.('AccountContactRelation', [itsOwn]);
    recorder.wentAlong?.('Event', []);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    if (!run) throw new Error('kept no run');
    expect(run.wentAlong).toEqual([
      { objectApiName: 'Task', rows: [...tasks, { id: withTheLost, under: lost }] },
      { objectApiName: 'AccountContactRelation', rows: [{ id: itsOwn, under: back }] },
    ]);
    expect(syncUndeletePlan(run)[0]).toEqual({
      objectApiName: 'Account',
      ids: [back, lost],
      notComingBack: 1,
      along: [{ objectApiName: 'Task', ids: tasks.map(({ id }) => id) }],
    });

    // Brought back already, with what had gone along with it.
    await store.updateRemoval('run-1', () => ({ undeleteLeft: [lost] }));
    expect(syncUndeletePlan((await store.get('run-1')) ?? run)).toEqual([
      { objectApiName: 'Account', ids: [lost], notComingBack: 1 },
    ]);
  });

  it('counts apart, of what a removal still asks the org for, those it brings back no more', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [lost, back, lostToo] = [fakeId('003', 51), fakeId('003', 52), fakeId('003', 53)];
    recorder.deleted?.('Contact', [lost, back, lostToo]);
    recorder.notComingBack?.('Contact', [lost, lostToo]);
    recorder.deleted?.('Account', [G1]);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    if (!run) throw new Error('kept no run');
    // Each is asked for all the same: the org's answer is the one that counts.
    expect(syncUndeletePlan(run)).toEqual([
      { objectApiName: 'Contact', ids: [lost, back, lostToo], notComingBack: 2 },
      { objectApiName: 'Account', ids: [G1] },
    ]);
    expect(notComingBackCount(run)).toBe(2);

    // One the org said was gone for good is no longer asked for, nor counted.
    await store.updateRemoval('run-1', () => ({ undeleteLeft: [lostToo, back, G1] }));
    expect(syncUndeletePlan((await store.get('run-1')) ?? run)).toEqual([
      { objectApiName: 'Contact', ids: [back, lostToo], notComingBack: 1 },
      { objectApiName: 'Account', ids: [G1] },
    ]);
  });

  it('keeps which relations it kept what they hold of, told before its first delete, and in which backup', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const many = Array.from({ length: IDS_PER_LINE + 10 }, (_, n) => fakeId('07k', 1_000 + n));

    // Before any line of the file: it is begun by the first delete alone.
    recorder.relationsKept?.('sync-before-1', [...many, 'no id']);
    expect(await store.get('run-1')).toBeUndefined();
    recorder.toDelete?.('Account', [G1]);
    await recorder.deleting?.('Account', [G1]);
    recorder.deleteAnswered?.('Account', []);
    // Told again as an object after it takes some of them.
    recorder.relationsKept?.('sync-before-1', [many[0], fakeId('07k', 5)]);
    await recorder.flush();

    expect((await store.get('run-1'))?.relationsKept).toEqual({
      backup: 'sync-before-1',
      ids: [...many, fakeId('07k', 5)],
    });
  });

  it('counts those it kept what they hold of as made again by its removal, and none of them gone for good', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [made, lost, back] = [fakeId('07k', 1), fakeId('07k', 2), fakeId('07k', 3)];
    recorder.relationsKept?.('sync-before-1', [made, back]);
    recorder.deleted?.('AccountContactRelation', [made, lost, back]);
    recorder.notComingBack?.('AccountContactRelation', [made, lost]);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    if (!run) throw new Error('kept no run');
    expect(syncUndeletePlan(run)).toEqual([
      {
        objectApiName: 'AccountContactRelation',
        ids: [made, lost, back],
        notComingBack: 1,
        madeAgain: 1,
      },
    ]);
    expect(notComingBackCount(run)).toBe(1);
    expect(madeAgainCount(run)).toBe(1);
  });

  it('keeps what someone had changed before the run wrote to it again, under the id the record has now', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [was, now] = [fakeId('001', 1), fakeId('001', 9)];
    const change = { at: '2026-10-14T08:00:30.000+0000', by: fakeId('005', 42) };
    const found = (id: string) => [
      { objectApiName: 'Account', records: 0, by: [], before: [{ id, ...change }] },
    ];
    // Of a run that wrote nothing yet: no file begins on it.
    recorder.changedBefore?.(found(was)[0]);
    await recorder.flush();
    expect(files.size).toBe(0);

    recorder.note('Account', [was]);
    recorder.changedBefore?.(found(was)[0]);
    recorder.writing?.('Account', 1);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.changedBefore).toEqual(found(was));
    expect((await store.get('run-1'))?.linesUnread).toBeUndefined();
    await store.updateRemoval('run-1', (state) => ({ ...state, madeAgain: { [was]: now } }));
    expect((await store.get('run-1'))?.changedBefore).toEqual(found(now));
  });

  it('reads a run whose record the removal of a later one made again under the id it has now', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const [was, now, other] = [fakeId('07k', 1), fakeId('07k', 9), fakeId('07k', 2)];
    recorder.note('AccountContactRelation', [was, other]);
    await recorder.end({ status: 'success' });

    await store.updateRemoval('run-1', (state) => ({
      ...state,
      madeAgain: { [was]: now },
      removalLeft: [was],
    }));

    const run = await store.get('run-1');
    expect(run?.created).toEqual([{ objectApiName: 'AccountContactRelation', ids: [now, other] }]);
    expect(run?.removal?.removalLeft).toEqual([now]);
    expect((await store.list())[0].created).toEqual(run?.created);
  });

  it('keeps named the records of a call it never read the answer of, killed or broken once out', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.toDelete?.('Account', [G1, G2, G3]);
    await recorder.deleting?.('Account', [G1]);
    recorder.deleteAnswered?.('Account', []);
    await recorder.deleting?.('Account', [G2]);

    expect((await store.get('run-1'))?.deleted).toEqual([
      { objectApiName: 'Account', ids: [G1, G2] },
    ]);
    // The second broke, and the run went on: the third's answer takes back the third alone.
    recorder.deleteBroke?.('Account', 1);
    recorder.writing?.('Account', 1);
    await recorder.deleting?.('Account', [G3]);
    recorder.deleteAnswered?.('Account', [G3]);
    await recorder.flush();
    expect((await store.get('run-1'))?.deleted).toEqual([
      { objectApiName: 'Account', ids: [G1, G2] },
    ]);
  });

  it('says which calls no line answers, with the job each is once the org opened it', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const JOB = fakeId('750', 1);

    recorder.toDelete?.('Account', [G1, G2, G3]);
    await recorder.deleting?.('Account', [G1]);
    await recorder.deleteOpened?.('Account', JOB);
    expect(fileOf(files)).toContain(`{"deletingJob":{"object":"Account","job":"${JOB}"`);
    expect((await store.get('run-1'))?.deletesOpen).toEqual([
      { objectApiName: 'Account', ids: [G1], at: expect.any(String), job: JOB },
    ]);

    // Answered, it is open no more; the one that broke stays so, whatever answers after it.
    recorder.deleteAnswered?.('Account', []);
    await recorder.flush();
    expect((await store.get('run-1'))?.deletesOpen).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 2));
    await recorder.deleting?.('Account', [G2]);
    recorder.deleteBroke?.('Account', 1);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await recorder.deleting?.('Account', [G3]);
    recorder.deleteAnswered?.('Account', []);
    await recorder.end({ status: 'partial' });
    expect((await store.get('run-1'))?.deletesOpen).toEqual([
      { objectApiName: 'Account', ids: [G2], at: expect.any(String) },
    ]);
  });

  it('names the job an update is, and keeps open the one no line answers, and those that broke', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const JOB = '750000000000001AAA';
    const open = async () => {
      await recorder.flush();
      return (await store.get('run-1'))?.overwritesOpen;
    };
    const apart = () => new Promise((resolve) => setTimeout(resolve, 2));

    recorder.overwriting?.('Account', 'before-1', [G1]);
    // Named, and not yet sent.
    expect(await open()).toBeUndefined();
    await recorder.writing?.('Account', 1);
    await recorder.overwriteOpened?.('Account', JOB);
    expect(fileOf(files)).toContain(`{"overwritingJob":{"object":"Account","job":"${JOB}"`);
    expect(await open()).toEqual([
      { objectApiName: 'Account', ids: [G1], at: expect.any(String), job: JOB },
    ]);
    recorder.overwrote?.('Account', []);
    expect(await open()).toBeUndefined();

    // Written again, its values kept already: named all the same.
    await apart();
    recorder.overwriting?.('Account', 'before-1', [G2], undefined, [G1]);
    await recorder.writing?.('Account', 2);
    expect(await open()).toEqual([
      { objectApiName: 'Account', ids: [G2, G1], at: expect.any(String) },
    ]);
    recorder.overwriteBroke?.('Account');
    // The call after it is refused for a record the broken one may have written.
    await apart();
    recorder.overwriting?.('Account', 'before-1', [G2, G3]);
    await recorder.writing?.('Account', 2);
    recorder.overwrote?.('Account', [G2, G3]);
    expect(await open()).toEqual([
      { objectApiName: 'Account', ids: [G2, G1], at: expect.any(String) },
    ]);
    expect((await store.get('run-1'))?.overwritten).toEqual([
      { objectApiName: 'Account', backup: 'before-1', ids: [G1, G2] },
    ]);
    expect(recorder.overwrittenCount?.()).toBe(2);
  });

  it('tells an update of records the run created from one of records the target held', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.answered?.('Account', [G1]);
    recorder.overwriting?.('Account', 'before-1', [G2], undefined, [G1]);
    await recorder.writing?.('Account', 2);
    await recorder.flush();

    const run = await store.get('run-1');
    const at = expect.any(String);
    expect(run?.overwritesOpen).toEqual([{ objectApiName: 'Account', ids: [G2], at }]);
    expect(run?.updatesOpen).toEqual([{ objectApiName: 'Account', ids: [G1], at }]);
    expect(run?.overwritten).toEqual([expect.objectContaining({ ids: [G2] })]);

    recorder.overwrote?.('Account', []);
    await recorder.flush();
    expect((await store.get('run-1'))?.updatesOpen).toBeUndefined();
  });

  it('names none of a delete its removal does not bring back, dated as before', async () => {
    const { files, deps } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    recorder.toDelete?.('Account', [G1]);

    expect(recorder.deleting?.('Account', [G2])).toBeUndefined();
    expect(recorder.deleting?.('ContentDocumentLink', [G1])).toBeUndefined();
    await recorder.end({ status: 'success' });
    expect(files.size).toBe(0);
  });

  it('refuses the line of a call the disk does not take, and names every record of one past what a line holds', async () => {
    const full = memoryDisk({
      appendFile: async () => {
        throw new Error('ENOSPC: no space left on device, write');
      },
    });
    const refused = new SyncRunCreations(full.deps).recorder(start('run-1'));
    refused.toDelete?.('Account', [G1]);
    await expect(refused.deleting?.('Account', [G1])).rejects.toThrow('ENOSPC');

    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const many = Array.from({ length: IDS_PER_LINE + 10 }, (_, n) => fakeId('001', 1_000 + n));
    recorder.toDelete?.('Account', many);
    await recorder.deleting?.('Account', many);
    recorder.deleteAnswered?.('Account', many.slice(5));
    await recorder.flush();
    expect((await store.get('run-1'))?.deleted).toEqual([
      { objectApiName: 'Account', ids: many.slice(0, 5) },
    ]);
  });
});

describe('SyncRunCreations — the encrypted fields a run could not keep', () => {
  it('reads back, per object and once each, the encrypted fields whose values from before it read masked', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.overwriting?.('Account', 'sync-before-run-1', [fakeId('001', 41)]);
    recorder.unkept?.('Account', ['Tax__c']);
    recorder.unkept?.('Account', ['Tax__c', 'Ssn__c', 'not a field!']);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.unkept).toEqual([
      { objectApiName: 'Account', fields: ['Tax__c', 'Ssn__c'] },
    ]);
    expect(await store.get('run-1')).not.toHaveProperty('encryptedUnread');
  });

  it('reads back why the org would not say whether its user views them', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.overwriting?.('Account', 'sync-before-run-1', [fakeId('001', 41)]);
    recorder.unkept?.('Account', ['Tax__c'], 'ECONNRESET');
    await recorder.end({ status: 'success' });

    expect(await store.get('run-1')).toMatchObject({
      unkept: [{ objectApiName: 'Account', fields: ['Tax__c'] }],
      encryptedUnread: 'ECONNRESET',
    });
  });
});

describe('SyncRunCreations — the fields a run wrote otherwise than it read them', () => {
  it('reads back, per object, those it anonymized, the short texts it read, those it left out and those it left as read, by name', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    // Named before the first write: the file begins with them.
    recorder.notAsRead?.('Contact', { anonymized: ['Email', 'LastName'], shortTexts: ['Title'] });
    recorder.note('Contact', [fakeId('003', 1)]);
    recorder.notAsRead?.('Contact', { without: ['Fax', 'not a field!'] });
    recorder.notAsRead?.('Contact', { anonymized: ['Email'], without: ['Fax'] });
    recorder.notAsRead?.('Account', { anonymized: [], shortTexts: [] });
    recorder.notAsRead?.('Opportunity', { asRead: ['Name', 'not a field!'] });
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    expect(run?.notAsRead).toEqual({
      Contact: { anonymized: ['Email', 'LastName'], shortTexts: ['Title'], without: ['Fax'] },
      Opportunity: { asRead: ['Name'] },
    });
    expect(run).not.toHaveProperty('namesNotAsRead');
  });

  it('leaves no file of a run that names them and writes nothing', async () => {
    const { deps, files } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));
    recorder.notAsRead?.('Contact', { anonymized: ['Email'] });
    await recorder.end({ status: 'success' });

    expect([...files.keys()]).toEqual([]);
  });

  it('tells a run that names none from a file kept before files named them', async () => {
    const { deps, files } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.notAsRead).toEqual({});
    const [text] = files.values();
    const older = String(text).replace('"namesNotAsRead":true,', '');
    expect(older).not.toBe(text);
    expect(readRunFile(older)).not.toHaveProperty('notAsRead');
  });
});

describe('SyncRunCreations — what a run deleted, as the source had', () => {
  const GONE1 = fakeId('003', 31);
  const GONE2 = fakeId('003', 32);

  it('begins the file of a run that only deletes, reads back what it deleted, and is settled once it is brought back', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.deleted?.('Contact', [GONE1, GONE2, 'not an id']);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    if (!run) throw new Error('kept no run');
    expect(run.deleted).toEqual([{ objectApiName: 'Contact', ids: [GONE1, GONE2] }]);
    expect(deletedCount(run)).toBe(2);
    expect(syncUndeletePlan(run)).toEqual([{ objectApiName: 'Contact', ids: [GONE1, GONE2] }]);
    expect(settled(run)).toBe(false);

    await store.updateRemoval('run-1', () => ({ undeleteLeft: [GONE2] }));
    const once = (await store.get('run-1')) ?? run;
    expect(syncUndeletePlan(once)).toEqual([{ objectApiName: 'Contact', ids: [GONE2] }]);
    expect(settled(once)).toBe(false);

    await store.updateRemoval('run-1', () => ({
      undeleteLeft: [],
      undeletedAt: '2026-10-14T09:00:00.000Z',
    }));
    const twice = (await store.get('run-1')) ?? run;
    expect(syncUndeletePlan(twice)).toEqual([]);
    expect(settled(twice)).toBe(true);
  });
});

describe('SyncRunCreations — who had last modified what a run deleted', () => {
  const GONE = [fakeId('003', 41), fakeId('003', 42), fakeId('003', 43)];
  const COLLEAGUE = fakeId('005', 77);
  const AT = '2026-10-14T08:00:00.000Z';

  it('reads it back with what it found of the records it wrote over, as it first found each', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.overwriting?.('Contact', 'sync-before-run-1', [GONE[0]], [{ id: GONE[0], at: AT }]);
    recorder.deleted?.('Contact', GONE, [
      { id: GONE[0], at: '2026-10-14T09:00:00.000Z', by: COLLEAGUE },
      { id: GONE[1], at: AT, by: COLLEAGUE },
      { id: 'not an id', at: AT, by: COLLEAGUE },
    ]);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');

    expect(run?.deleted).toEqual([{ objectApiName: 'Contact', ids: GONE }]);
    expect(run?.heldBefore).toEqual({
      [GONE[0].slice(0, 15)]: { at: AT },
      [GONE[1].slice(0, 15)]: { at: AT, by: COLLEAGUE },
    });
  });
});

describe('SyncRunCreations — the records someone changed as a run wrote', () => {
  const [OURS, THEIRS] = [fakeId('001', 51), fakeId('001', 52)];

  it('are kept once each, said by the connection within the run, once a line of the run begins its file', async () => {
    const { deps, files } = memoryDisk();
    const store = new SyncRunCreations(deps);
    await inItsOwnRun(async () => {
      const recorder = store.recorder(start('run-1'));
      changedAsItWrote('Account', [THEIRS]);
      await recorder.flush();
      expect(files.size).toBe(0);

      recorder.note('Account', [OURS, THEIRS]);
      changedAsItWrote('Account', [THEIRS, 'not an id']);
      await recorder.end({ status: 'success' });
      changedAsItWrote('Account', [OURS]);
      await recorder.flush();
    });

    expect((await store.get('run-1'))?.changedAsItWrote).toEqual([THEIRS]);
  });

  it('are under their new id once a removal made them again, and none of a run told of none', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Account', [OURS, THEIRS]);
    await recorder.flush();
    expect(await store.get('run-1')).not.toHaveProperty('changedAsItWrote');

    recorder.changedAsItWrote?.('Account', [THEIRS]);
    await recorder.end({ status: 'success' });
    const again = fakeId('001', 59);
    await store.updateRemoval('run-1', () => ({ madeAgain: { [THEIRS]: again } }));

    expect((await store.get('run-1'))?.changedAsItWrote).toEqual([again]);
  });

  it('take as many lines as they need', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const ids = Array.from({ length: IDS_PER_LINE + 1 }, (_, n) => fakeId('001', n));
    recorder.note('Account', ids);
    recorder.changedAsItWrote?.('Account', ids);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.changedAsItWrote).toHaveLength(ids.length);
  });
});

describe('SyncRunCreations — the checkpoint a run took before its first write', () => {
  const TAKEN: RunCheckpointTaken = {
    state: 'taken',
    checkpointId: 'ck-20261101-101500-a1b2',
    name: 'Before Sync run 2026-11-01 10:15 UTC',
    takenAt: '2026-11-01T10:15:04.000Z',
    expiresAt: '2026-11-08T10:15:04.000Z',
    objects: ['Contact', 'Task', 'ContentDocument'],
    records: 38,
    bytes: 2_200_000,
    requests: 68,
    // With the codes a page says them by, which the file keeps: read without
    // them, the run's history named the checkpoint's objects in English.
    added: [
      {
        objectApiName: 'Task',
        code: 'createdByAutomation',
        reason:
          "The target's flow 'Contact follow-up' creates Task records as Contact records go in.",
        creators: [
          { kind: 'flow', name: 'Contact follow-up', objectApiName: 'Contact', write: 'insert' },
        ],
      },
    ],
    notHeld: [
      {
        objectApiName: 'FeedItem',
        code: 'chatter',
        reason: 'Chatter posts. A rewind leaves its records as they are.',
      },
      {
        objectApiName: 'Asset',
        code: 'pastTheLimit',
        reason: 'Asset has 900000 records. A rewind leaves its records as they are.',
        records: 900_000,
        limit: 500_000,
      },
    ],
  };

  it('writes it right after the line naming the run, with the first write, and reads it back', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.checkpoint?.(TAKEN);
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    const lines = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '').split('\n').filter(Boolean);
    expect(lines.map((line) => Object.keys(JSON.parse(line) as object)[0])).toEqual([
      'run',
      'checkpoint',
      'object',
      'end',
    ]);
    expect((await store.get('run-1'))?.checkpoint).toEqual(TAKEN);
  });

  it('leaves no file for a run that took a checkpoint and wrote nothing', async () => {
    // Its checkpoint is deleted: a file of it alone would list a run that
    // never wrote, with a rewind to offer.
    const { files, deps } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    recorder.checkpoint?.(TAKEN);
    await recorder.end({ status: 'failure' });

    expect(await recorder.flush()).toBeUndefined();
    expect(files.size).toBe(0);
  });

  it('writes one noted once the file has begun as it comes', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Contact', [fakeId('003', 1)]);
    recorder.checkpoint?.(TAKEN);
    await recorder.end({ status: 'success' });

    expect((await store.get('run-1'))?.checkpoint).toEqual(TAKEN);
  });

  it('keeps out a checkpoint that does not read as one, and reads a file without one as before', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    // An id that could name a folder elsewhere than the store's.
    recorder.checkpoint?.({ ...TAKEN, checkpointId: '../ck-20261101-101500-a1b2' });
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    const run = await store.get('run-1');
    expect(run?.created).toEqual([{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }]);
    expect(run).not.toHaveProperty('checkpoint');
  });
});

describe('SyncRunCreations — how far the target’s clock stood as a run wrote', () => {
  const BACKUP = 'sync-before-run-1';
  const linesOf = (files: Map<string, string>): string[] =>
    (files.get(path.join(DIR, 'run-1.ndjson')) ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => Object.keys(JSON.parse(line) as object)[0]);

  it('is read once the file has begun and again as the run ends, each a line of its own', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    const readings = [
      { at: '2026-09-20T10:00:00.000Z', ahead: 300_000 },
      { at: '2026-09-20T10:30:00.000Z', ahead: 299_000 },
    ];
    const read = vi.fn(async () => readings[read.mock.calls.length - 1]);

    recorder.orgClock?.(read);
    expect(read).not.toHaveBeenCalled();
    // A run that only writes over records: no date of the target's in its file.
    recorder.overwriting?.('Account', BACKUP, [fakeId('001', 1)]);
    recorder.overwrote?.('Account', []);
    await vi.waitFor(() => expect(linesOf(files)).toContain('clock'));
    expect(read).toHaveBeenCalledTimes(1);
    recorder.overwriting?.('Account', BACKUP, [fakeId('001', 2)]);
    recorder.overwrote?.('Account', []);
    await recorder.end({ status: 'success' });

    expect(read).toHaveBeenCalledTimes(2);
    expect(linesOf(files).filter((line) => line === 'clock')).toHaveLength(2);
    // After the end's own line, which a window closed under the read keeps.
    expect(linesOf(files).slice(-2)).toEqual(['end', 'clock']);
    expect((await store.get('run-1'))?.clock).toEqual(readings);
  });

  it('holds no write back, and goes in the file when it comes late', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    let answer: (reading: { at: string; ahead: number }) => void = () => undefined;
    recorder.orgClock?.(() => new Promise((resolve) => (answer = resolve)));

    await recorder.sending?.('Contact', 1);
    recorder.answered?.('Contact', [fakeId('003', 1)]);
    expect(await recorder.flush()).toBeUndefined();
    expect(await store.get('run-1')).not.toHaveProperty('clock');

    answer({ at: '2026-09-20T10:00:00.000Z', ahead: -2_000 });
    await vi.waitFor(async () =>
      expect((await store.get('run-1'))?.clock).toEqual([
        { at: '2026-09-20T10:00:00.000Z', ahead: -2_000 },
      ]),
    );
  });

  it('is asked of no target by a run that writes nothing, and says nothing of one that does not tell its time', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const idle = store.recorder(start('run-1'));
    const read = vi.fn(async () => undefined);
    idle.orgClock?.(read);
    await idle.end({ status: 'success' });
    expect(read).not.toHaveBeenCalled();
    expect(files.size).toBe(0);

    const recorder = store.recorder(start('run-1'));
    recorder.orgClock?.(read);
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    expect(linesOf(files)).toEqual(['run', 'object', 'end']);
    expect(await store.get('run-1')).not.toHaveProperty('clock');
  });

  it('leaves out a line of it that says no date or no gap', () => {
    const head = { run: { ...start('run-1'), startedAt: '2026-09-20T10:00:00.000Z' } };
    const file = [
      head,
      { object: 'Contact', created: [fakeId('003', 1)] },
      { clock: { at: 'soon', ahead: 1 } },
      { clock: { at: '2026-09-20T10:00:00.000Z', ahead: '1' } },
    ];
    expect(readRunFile(file.map((line) => JSON.stringify(line)).join('\n'))).not.toHaveProperty(
      'clock',
    );
  });
});

describe('SyncRunCreations — the user a run writes as', () => {
  const USER = fakeId('005', 1);

  it('goes in the line naming the run when it was read before the first write', async () => {
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.runUser?.(USER);
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    const lines = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '').split('\n').filter(Boolean);
    expect(lines.map((line) => Object.keys(JSON.parse(line) as object)[0])).toEqual([
      'run',
      'object',
      'end',
    ]);
    expect((await store.get('run-1'))?.runUserId).toBe(USER);
  });

  it('goes on a line of its own when it came once the run had begun writing, and reads back the same', async () => {
    // Nothing waits for the read: a slow target answers after the first write.
    const { files, deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.note('Contact', [fakeId('003', 1)]);
    recorder.runUser?.(USER);
    await recorder.end({ status: 'success' });

    const lines = (files.get(path.join(DIR, 'run-1.ndjson')) ?? '').split('\n').filter(Boolean);
    expect(lines.map((line) => Object.keys(JSON.parse(line) as object)[0])).toEqual([
      'run',
      'object',
      'runUser',
      'end',
    ]);
    expect((await store.get('run-1'))?.runUserId).toBe(USER);
    expect((await store.list())[0]?.runUserId).toBe(USER);
  });

  it('keeps out what does not read as an id', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));

    recorder.runUser?.('not an id');
    recorder.note('Contact', [fakeId('003', 1)]);
    recorder.runUser?.("005' OR 1=1");
    await recorder.end({ status: 'success' });

    expect(await store.get('run-1')).not.toHaveProperty('runUserId');
  });

  it('keeps one read after a short run ended: its file reads the same', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    recorder.runUser?.(USER);
    await recorder.flush();

    const run = await store.get('run-1');
    expect(run?.runUserId).toBe(USER);
    expect(run?.end?.status).toBe('success');
  });

  it('leaves no file for a run told its user that wrote nothing', async () => {
    const { files, deps } = memoryDisk();
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    recorder.runUser?.(USER);
    await recorder.end({ status: 'failure' });
    recorder.runUser?.(USER);

    expect(await recorder.flush()).toBeUndefined();
    expect(files.size).toBe(0);
  });
});

describe('readRemovalState — what the sweeps found made for the run', () => {
  const MADE = fakeId('00T', 1);

  it('keeps it beside what the removals did, read back with the run', async () => {
    const { deps } = memoryDisk();
    const store = new SyncRunCreations(deps);
    const recorder = store.recorder(start('run-1'));
    recorder.note('Contact', [fakeId('003', 1)]);
    await recorder.end({ status: 'success' });

    await store.updateRemoval('run-1', (state) => ({ ...state, madeEarlier: [MADE] }));

    expect((await store.get('run-1'))?.removal).toEqual({ madeEarlier: [MADE] });
  });

  it('leaves out a list that does not read, and keeps the rest of what the removals did', () => {
    // The rest is what the next removal sets out from: read as nothing, it
    // would set out to take records already gone.
    const rest = { removalLeft: [fakeId('003', 1)] };
    const read = (madeEarlier: unknown) => readRemovalState({ version: 1, ...rest, madeEarlier });

    expect(read(['not an id'])).toEqual(rest);
    expect(read('nothing')).toEqual(rest);
    expect(read(Array.from({ length: 1_000_001 }, () => MADE))).toEqual(rest);
    expect(read([MADE])).toEqual({ ...rest, madeEarlier: [MADE] });
  });
});

describe("the line of a call, as the run's file takes it", () => {
  it('is settled once the file has it, and refused, with every line after it, once the disk refused one', async () => {
    let refuse = false;
    const { files, deps } = memoryDisk({
      appendFile: vi.fn(async (filePath: string, content: string) => {
        if (refuse) throw new Error('ENOSPC: no space left on device, write');
        files.set(filePath, (files.get(filePath) ?? '') + content);
      }),
    });
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

    await expect(recorder.sending?.('Contact', 2)).resolves.toBeUndefined();
    expect(files.get(path.join(DIR, 'run-1.ndjson'))).toContain('"sending"');
    refuse = true;
    recorder.answered?.('Contact', []);
    expect(await recorder.flush()).toBe('ENOSPC: no space left on device, write');
    refuse = false;

    // The disk took nothing more once it refused a line: a call's line after it is refused too.
    await expect(recorder.sending?.('Contact', 2)).rejects.toMatchObject({
      name: 'RunFileLineError',
      code: 'RUN_FILE_UNWRITTEN',
      why: 'ENOSPC: no space left on device, write',
    });
    expect(await recorder.flush()).toBe('ENOSPC: no space left on device, write');
  });

  it('ends no process when a caller leaves a refused line it does not wait for', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      const { deps } = memoryDisk({
        appendFile: vi.fn(async () => {
          throw new Error('EROFS: read-only file system');
        }),
      });
      const recorder = new SyncRunCreations(deps).recorder(start('run-1'));

      void recorder.sending?.('Contact', 2);
      recorder.writing?.('Contact', 1);
      await recorder.flush();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

describe('afterTheLines', () => {
  it("keeps a pair once the lines the run's file was handed before it are on the disk", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { files, deps } = memoryDisk({
      appendFile: vi.fn(async (filePath: string, content: string) => {
        if (content.includes('"created"')) await held;
        files.set(filePath, (files.get(filePath) ?? '') + content);
      }),
    });
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));
    await recorder.sending?.('Contact', 1);
    recorder.answered?.('Contact', [fakeId('003', 1)]);
    const kept: string[] = [];

    const pairing = afterTheLines(recorder)(async () => {
      kept.push('pair');
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(kept).toEqual([]);
    release();
    await pairing;

    expect(kept).toEqual(['pair']);
    expect(files.get(path.join(DIR, 'run-1.ndjson'))).toContain('"created"');
  });

  it("keeps no pair once the run's file refused a line, and keeps one at once with no recorder", async () => {
    const { deps } = memoryDisk({
      appendFile: vi.fn(async () => {
        throw new Error('ENOSPC: no space left on device, write');
      }),
    });
    const recorder = new SyncRunCreations(deps).recorder(start('run-1'));
    recorder.answered?.('Contact', [fakeId('003', 1)]);
    const kept: string[] = [];

    await afterTheLines(recorder)(async () => {
      kept.push('refused');
    });
    await afterTheLines(undefined)(async () => {
      kept.push('none');
    });

    expect(kept).toEqual(['none']);
  });
});

/** What the disk said of the run's file. */
const FILE_REFUSED = 'ENOSPC: no space left on device, write';

const STOPPED: SyncExecutionResult = {
  configId: 'cfg-1',
  operationId: 'run-1',
  status: 'partial',
  objectResults: [],
  totalProcessed: 2,
  totalSuccess: 2,
  totalFailed: 0,
  totalSkipped: 0,
  duration: 5,
  timestamp: '2026-12-13T08:00:00.000Z',
  cancelled: true,
  error: 'Cancelled before Contact, Case were synced.',
};

describe('fileStoppedResult', () => {
  it('says why the run stopped, and the objects it never reached, with no cancel nobody asked for', () => {
    const told = fileStoppedResult(STOPPED, FILE_REFUSED, false, ['Contact', 'Case']);

    expect(told).not.toHaveProperty('cancelled');
    // Told apart from a run that reached its end short of a line (`unkeptResult`).
    expect(told.stoppedByFile).toBe(true);
    expect(told.error).toBe(
      `The run's file could not take the line of a call (${FILE_REFUSED}): the call was not sent, nor ` +
        'any after it, and the run stopped there. Stopped before Contact, Case were synced.',
    );
    expect(told.status).toBe('partial');
  });

  it('leaves a run the cancel stopped, or one whose file took every line, as it was', () => {
    expect(fileStoppedResult(STOPPED, FILE_REFUSED, true, ['Contact'])).toBe(STOPPED);
    expect(fileStoppedResult(STOPPED, undefined, false, ['Contact'])).toBe(STOPPED);
  });
});
