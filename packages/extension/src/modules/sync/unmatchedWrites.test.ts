/**
 * What a Bulk API job wrote that no row was matched to, kept by the journals
 * of the runs that write through `BulkDataWriter`.
 */
import path from 'node:path';
import type { Connection } from 'jsforce';
import { describe, expect, it } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { createBulkDmlWriter } from '../frozendataset/BulkDmlWriterAdapter.js';
import { journalCallsOf } from '../frozendataset/loadJournalCalls.js';
import type { LoadJournal } from '../frozendataset/types.js';
import { seedWriterCalls } from '../seed/seedRunCalls.js';
import { BulkDataWriter, syncWriterCalls, type WriterCalls } from './BulkDataWriter.js';
import { SyncRunCreations, type SyncRunCreationsDeps } from './SyncRunCreations.js';
import { syncOverwriteKeeper } from './syncOverwrites.js';
import { unmatchedWritesOf } from './unmatchedWrites.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const JOB = fakeId('750', 1);

/**
 * An org whose Bulk API job answers with `results`: a row it wrote is echoed
 * with the values it holds, not always as they were sent.
 */
function orgWithAJob(results: Array<Record<string, unknown>>, held: Array<{ Id: string }> = []) {
  const connection = {
    query: async () => ({ records: held }),
    bulk2: {
      createJob: () => {
        let id: string | undefined;
        return {
          get id() {
            return id;
          },
          open: async () => {
            id = JOB;
          },
          uploadData: async () => undefined,
          close: async () => undefined,
          abort: async () => undefined,
          check: async () => ({ id: JOB, state: 'JobComplete', numberRecordsProcessed: 2 }),
          getAllResults: async () => ({
            successfulResults: results,
            failedResults: [],
            unprocessedRecords: [],
          }),
        };
      },
    },
  };
  return connection as unknown as Connection;
}

/** A writer of `connection` that sends every write as a job, its calls told to `calls`. */
function jobWriter(connection: Connection, calls?: WriterCalls): BulkDataWriter {
  return new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(1),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    ...(calls ? { calls } : {}),
  });
}

/** The runs kept in a folder held in memory. */
function runsInMemory(): SyncRunCreations {
  const files = new Map<string, string>();
  const deps: SyncRunCreationsDeps = {
    storagePath: path.join(path.sep, 'storage'),
    readFile: async (file) => {
      const text = files.get(file);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (file, text) => void files.set(file, text),
    appendFile: async (file, text) => void files.set(file, (files.get(file) ?? '') + text),
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  };
  return new SyncRunCreations(deps);
}

const RUN = {
  runId: 'run-1',
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
};

/** Two accounts sent, the second echoed otherwise than it was sent. */
const SENT = [{ Name: 'Alpha' }, { Name: 'Beta' }];
const ECHOED = [
  { sf__Id: fakeId('001', 1), sf__Created: 'true', Name: 'Alpha' },
  { sf__Id: fakeId('001', 2), sf__Created: 'true', Name: 'Beta, as the org holds it' },
];

describe('unmatchedWritesOf', () => {
  const ids = [fakeId('001', 1), fakeId('001', 2)];

  it('takes every record of an insert for created, and of an upsert those the org says it created', () => {
    expect(unmatchedWritesOf('insert', { unmatchedIds: ids }, JOB)).toEqual({
      job: JOB,
      ids,
      created: ids,
    });
    expect(
      unmatchedWritesOf('upsert', { unmatchedIds: ids, unmatchedCreatedIds: [ids[1]] }),
    ).toEqual({ ids, created: [ids[1]] });
    expect(unmatchedWritesOf('upsert', { unmatchedIds: ids })).toEqual({ ids, created: [] });
  });

  it('takes no record of an update or a delete for created, and says nothing of a job whose rows all matched', () => {
    expect(unmatchedWritesOf('update', { unmatchedIds: ids })).toEqual({ ids, created: [] });
    expect(unmatchedWritesOf('delete', { unmatchedIds: ids })).toEqual({ ids, created: [] });
    expect(unmatchedWritesOf('insert', {})).toBeUndefined();
    expect(unmatchedWritesOf('insert', { unmatchedIds: [] })).toBeUndefined();
  });
});

describe('a record a job wrote that no row was matched to', () => {
  it('is in the file of the Sync run that wrote it, for its removal to take', async () => {
    const runs = runsInMemory();
    const recorder = runs.recorder(RUN);
    const writer = jobWriter(orgWithAJob(ECHOED), syncWriterCalls(recorder));

    const outcomes = await writer.insert('Account', SENT, 200);
    await recorder.flush();

    expect(outcomes.map(({ success }) => success)).toEqual([true, false]);
    expect((await runs.get('run-1'))?.created).toEqual([
      { objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] },
    ]);
    // Counted for the run's result: no outcome names it.
    expect([...(recorder.createdOfNoRow?.() ?? [])]).toEqual([['Account', 1]]);
  });

  it('is written over by an upsert, not created, when the org says so: given back, never deleted', async () => {
    const held = [
      { Id: fakeId('001', 1), Ext__c: 'k-1', Name: 'Before 1' },
      { Id: fakeId('001', 2), Ext__c: 'k-2', Name: 'Before 2' },
    ];
    const runs = runsInMemory();
    const recorder = runs.recorder(RUN);
    const keeper = syncOverwriteKeeper({
      query: async () => held.map((row) => ({ ...row })),
      backup: { id: 'sync-before-run-1', keep: async () => undefined },
      recorder,
    });
    const writer = jobWriter(
      orgWithAJob([
        { sf__Id: fakeId('001', 1), sf__Created: 'false', Ext__c: 'k-1' },
        { sf__Id: fakeId('001', 2), sf__Created: 'false', Ext__c: 'k-2, as the org holds it' },
        { sf__Id: fakeId('001', 3), sf__Created: 'true', Ext__c: 'k-3, as the org holds it' },
      ]),
      syncWriterCalls(recorder, keeper),
    );

    await writer.upsert(
      'Account',
      'Ext__c',
      ['k-1', 'k-2', 'k-3'].map((key) => ({ Ext__c: key, Name: `After ${key}` })),
      200,
    );
    await recorder.flush();

    const run = await runs.get('run-1');
    expect(run?.created).toEqual([{ objectApiName: 'Account', ids: [fakeId('001', 3)] }]);
    expect(run?.overwritten).toEqual([
      {
        objectApiName: 'Account',
        backup: 'sync-before-run-1',
        ids: [fakeId('001', 1), fakeId('001', 2)],
      },
    ]);
  });

  it('stays named deleted by the delete that took it', () => {
    const notDeleted: string[][] = [];
    const calls = syncWriterCalls({
      deleting: () => Promise.resolve(),
      deleteAnswered: (_object, ids) => void notDeleted.push([...ids]),
    });

    calls.sending('Account', 'delete', 2, [fakeId('001', 1), fakeId('001', 2)]);
    calls.answered(
      'Account',
      'delete',
      [
        { success: false, errors: ['No result returned by Bulk API job'] },
        { success: false, errors: ['No result returned by Bulk API job'] },
      ],
      undefined,
      { ids: [fakeId('001', 2)], created: [] },
    );

    expect(notDeleted).toEqual([[fakeId('001', 1)]]);
  });

  it('is in the file of the CSV import or the copy from another org that wrote it, and counted', async () => {
    const answered: string[][] = [];
    const counted: number[] = [];
    const writer = jobWriter(
      orgWithAJob(ECHOED),
      seedWriterCalls(
        {
          sending: () => undefined,
          answered: (_object, ids) => void answered.push([...ids]),
        },
        (count) => counted.push(count),
      ),
    );

    await writer.insert('Account', SENT, 200);

    expect(answered).toEqual([[fakeId('001', 1), fakeId('001', 2)]]);
    expect(counted).toEqual([2]);
  });

  it('is in the journal of the Frozen load that wrote it, keyed by the job, and handed to its mapping', async () => {
    const created: Array<[string, Array<readonly [string, string]>]> = [];
    const mapped: Array<readonly [string, string]> = [];
    const journal = {
      sending: async () => undefined,
      created: (object: string, records: ReadonlyArray<readonly [string, string]>) =>
        void created.push([object, [...records]]),
    } as unknown as LoadJournal;
    const writer = createBulkDmlWriter(jobWriter(orgWithAJob(ECHOED)));

    await writer.insert(
      'tgt-org',
      'Account',
      SENT,
      ...journalCallsOf(
        journal,
        'Account',
        [{ referenceId: 'Account-000001' }, { referenceId: 'Account-000002' }],
        (records) => mapped.push(...records),
      ),
    );

    const ofTheJob = [`job:${JOB}:${fakeId('001', 2)}`, fakeId('001', 2)] as const;
    expect(created).toEqual([['Account', [['Account-000001', fakeId('001', 1)], ofTheJob]]]);
    expect(mapped).toEqual([ofTheJob]);
  });
});
