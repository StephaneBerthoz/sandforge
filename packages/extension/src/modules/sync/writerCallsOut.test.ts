import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SeedInsertCalls } from '../seed/seedInsert.js';
import { seedInsertCalls, seedWriterCalls } from '../seed/seedRunCalls.js';
import { nodeSeedRunCreations } from '../seed/SeedRunCreations.js';
import { CallsOut, callsOutIn, type CallOut } from './callsOut.js';
import {
  changesNoted,
  everyCallNoted,
  insertCallsNoted,
  writerCallsNoted,
} from './writerCallsOut.js';
import { syncWriterCalls, type WriterCalls } from './BulkDataWriter.js';
import { nodeSyncRunCreations } from './SyncRunCreations.js';

const ORG = '00D000000000001AAA';
const JOB = '750000000000001AAA';

describe('the calls of a writer', () => {
  let dir: string;
  let callsOut: CallsOut;
  const inner = {
    sending: vi.fn<WriterCalls['sending']>(),
    opened: vi.fn<NonNullable<WriterCalls['opened']>>(),
    broken: vi.fn<NonNullable<WriterCalls['broken']>>(),
    unsent: vi.fn<NonNullable<WriterCalls['unsent']>>(),
    answered: vi.fn<WriterCalls['answered']>(),
  };
  const left = (): Array<Partial<CallOut>> =>
    callsOutIn(ORG, { dir }).map(({ doing, objectApiName, rows, job }) => ({
      doing,
      objectApiName,
      rows,
      ...(job !== undefined ? { job } : {}),
    }));

  beforeEach(() => {
    vi.resetAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-writer-calls-'));
    callsOut = new CallsOut({ orgId: ORG, runId: 'run-1', by: 'sync' }, { dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['insert', 'insert'],
    ['update', 'update'],
    ['upsert', 'update'],
    ['delete', 'delete'],
  ] as const)('are noted, an %s among them, until each is answered', async (operation, doing) => {
    const calls = writerCallsNoted(inner, callsOut);

    calls.sending('Contact', operation, 200, ['a']);
    expect(left()).toEqual([{ doing, objectApiName: 'Contact', rows: 200 }]);
    calls.opened?.('Contact', operation, 200, JOB);
    expect(left()).toEqual([{ doing, objectApiName: 'Contact', rows: 200, job: JOB }]);
    calls.answered('Contact', operation, [], [1]);
    expect(left()).toEqual([]);

    expect(inner.sending).toHaveBeenCalledWith('Contact', operation, 200, ['a']);
    expect(inner.opened).toHaveBeenCalledWith('Contact', operation, 200, JOB);
    expect(inner.answered).toHaveBeenCalledWith('Contact', operation, [], [1]);
  });

  it('are its updates and its deletes alone, of a run whose journal notes its inserts', () => {
    const calls = changesNoted(callsOut);
    const told = (operation: 'insert' | 'update' | 'delete'): Array<Partial<CallOut>> => {
      calls.sending('Contact', operation, 2);
      calls.opened?.('Contact', operation, 2, JOB);
      const out = left();
      calls.answered('Contact', operation, []);
      return out;
    };

    expect(told('insert')).toEqual([]);
    expect(told('update')).toEqual([
      { doing: 'update', objectApiName: 'Contact', rows: 2, job: JOB },
    ]);
    expect(told('delete')).toEqual([
      { doing: 'delete', objectApiName: 'Contact', rows: 2, job: JOB },
    ]);
    expect(left()).toEqual([]);

    // What becomes of an insert says nothing of the update beside it.
    calls.sending('Contact', 'update', 2);
    calls.unsent?.('Contact', 'insert');
    calls.broken?.('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', []);
    expect(left()).toHaveLength(1);
    calls.broken?.('Contact', 'update', 2);
    calls.answered('Contact', 'update', []);
    expect(left()).toHaveLength(1);
  });

  it('are all of them, where no file of the run keeps any', () => {
    const calls = everyCallNoted(callsOut);
    calls.sending('Task', 'insert', 1);
    expect(left()).toEqual([{ doing: 'insert', objectApiName: 'Task', rows: 1 }]);
    calls.answered('Task', 'insert', []);
    expect(left()).toEqual([]);
  });

  it('are noted once the run’s own file has their line, never when the disk refused it', async () => {
    let write: () => void = () => undefined;
    inner.sending.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        write = resolve;
      }),
    );
    const calls = writerCallsNoted(inner, callsOut);
    const line = calls.sending('Contact', 'insert', 200);
    expect(left()).toEqual([]);
    write();
    await line;
    expect(left()).toHaveLength(1);
    calls.unsent?.('Contact', 'insert');
    expect(left()).toEqual([]);

    const full = new Error('no space left');
    inner.sending.mockReturnValueOnce(Promise.reject(full));
    await expect(calls.sending('Contact', 'insert', 200)).rejects.toBe(full);
    expect(left()).toEqual([]);
  });

  it('hand the run’s own file the rows they send, which it knows their records by', () => {
    const rows = [{ LastName: 'Lindqvist' }];
    writerCallsNoted(inner, callsOut).sending('Contact', 'insert', 1, undefined, undefined, rows);
    expect(inner.sending).toHaveBeenCalledWith('Contact', 'insert', 1, undefined, undefined, rows);

    const own: SeedInsertCalls = { sending: vi.fn(), answered: vi.fn() };
    insertCallsNoted(own, callsOut).sending('Lead', 1, { sent: rows });
    expect(own.sending).toHaveBeenCalledWith('Lead', 1, { sent: rows });
  });

  it('stay noted once broken, though the writer then answers their rows refused', () => {
    const calls = writerCallsNoted(inner, callsOut);
    calls.sending('Contact', 'update', 200);
    calls.broken?.('Contact', 'update', 200);
    calls.answered('Contact', 'update', []);
    expect(left()).toHaveLength(1);
    expect(inner.broken).toHaveBeenCalledWith('Contact', 'update', 200);
  });

  it('of a seed’s own insert are noted the same way', () => {
    const own: SeedInsertCalls = { sending: vi.fn(), answered: vi.fn(), broken: vi.fn() };
    const calls = insertCallsNoted(own, callsOut);
    calls.sending('Contact', 200);
    calls.sending('Contact', 200, { job: JOB });
    expect(left()).toEqual([{ doing: 'insert', objectApiName: 'Contact', rows: 200, job: JOB }]);
    calls.answered('Contact', ['003000000000001AAA']);
    expect(left()).toEqual([]);

    calls.sending('Contact', 10);
    calls.broken?.('Contact', 10);
    expect(left()).toHaveLength(1);
    expect(own.sending).toHaveBeenCalledTimes(3);
    expect(own.answered).toHaveBeenCalledWith('Contact', ['003000000000001AAA']);
    expect(own.broken).toHaveBeenCalledWith('Contact', 10);
  });

  it('are as they were for a run that notes none', () => {
    const own: SeedInsertCalls = { sending: vi.fn(), answered: vi.fn() };
    expect(writerCallsNoted(inner, undefined)).toBe(inner);
    expect(insertCallsNoted(own, undefined)).toBe(own);
  });

  it('of a Sync run, a Real-Time session and a Seed run are named by what sends them, under the Organization Id', async () => {
    const head = { configId: 'cfg-1', configName: '', sourceOrgId: 'src', targetOrgId: 'DEV-ED' };
    const runs = nodeSyncRunCreations(dir);
    const named = { ...head, targetOrganizationId: ORG };
    const sync = runs.recorder({ ...named, runId: 'run-1' });
    await syncWriterCalls(sync).sending('Contact', 'update', 1);
    const session = runs.recorder({ ...named, runId: 'run-2', realtime: true });
    await syncWriterCalls(session).sending('Contact', 'insert', 2);
    const seed = nodeSeedRunCreations(dir).recorder({
      runId: 'run-3',
      targetOrgId: 'DEV-ED',
      targetOrganizationId: ORG,
    });
    await seedInsertCalls(seed).sending('Contact', 3);
    await seedWriterCalls(seed).sending('Lead', 'insert', 4);

    const out = callsOutIn(ORG).map(({ by, rows }) => `${String(by)} ${String(rows)}`);
    expect(out.sort()).toEqual(['realtime 2', 'seed 3', 'seed 4', 'sync 1']);
  });
});
