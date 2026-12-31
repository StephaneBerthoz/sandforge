import { describe, expect, it } from 'vitest';
import { changedAsItWrote } from '../src/core/engine/changedAsItWrote.js';
import type { SyncCreationRecorder } from '../src/modules/sync/SyncRunCreations.js';
import { syncWriterCalls } from '../src/modules/sync/BulkDataWriter.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import { bothRecorders, memoryCreations, syncWrites, watchingCalls } from './syncRecorders.js';

/** A file's recorder whose lines of a call wait until the test lets them go. */
function heldFile() {
  const told: string[] = [];
  let release: () => void = () => undefined;
  const written = new Promise<void>((resolve) => {
    release = resolve;
  });
  const file: SyncCreationRecorder = {
    runId: 'run-1',
    note: () => undefined,
    sending: (objectApiName, rows) => {
      told.push(`sending ${objectApiName} ${rows}`);
      return written;
    },
    writing: (objectApiName, rows) => {
      told.push(`writing ${objectApiName} ${rows}`);
      return written;
    },
    flush: async () => undefined,
  };
  return { file, told, release: () => release() };
}

describe('bothRecorders', () => {
  it('gives the notes of the calls that are out, which the run’s file keeps', () => {
    const callsOut = new CallsOut({ orgId: 'org-1', runId: 'run-1', by: 'sync' });
    const file = { ...memoryCreations('run-1'), callsOut };
    expect(bothRecorders(memoryCreations('run-1'), file).callsOut).toBe(callsOut);
    expect(bothRecorders(memoryCreations('run-1'), memoryCreations('run-1'))).not.toHaveProperty(
      'callsOut',
    );
  });

  it("hands back the run's file's line of a call, which the call waits for, the summary's kept at once", async () => {
    const kept = memoryCreations('run-1');
    const { file, told, release } = heldFile();
    const both = bothRecorders(kept, file);
    let settled = 0;

    void Promise.resolve(both.sending?.('Contact', 2))?.then(() => settled++);
    void Promise.resolve(both.writing?.('Contact', 3))?.then(() => settled++);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(told).toEqual(['sending Contact 2', 'writing Contact 3']);
    // Dated in the summary as it went, which nothing waits for.
    expect(kept.firstWrittenAt()).toEqual(expect.any(String));
    expect(settled).toBe(0);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(2);
  });

  it('hands back the summary alone when the run keeps no file', () => {
    const kept = memoryCreations('run-1');
    const both = bothRecorders(kept, undefined);

    expect(both).toBe(kept);
    expect(both.sending?.('Contact', 2)).toBeUndefined();
    expect(kept.firstWrittenAt()).toEqual(expect.any(String));
  });

  it("keeps in the run's file the fields it wrote otherwise than it read them, and those whose values from before it could not keep", () => {
    const named: unknown[] = [];
    const both = bothRecorders(memoryCreations('run-1'), {
      runId: 'run-1',
      note: () => undefined,
      unkept: (objectApiName, fields) => {
        named.push({ unkept: objectApiName, fields });
      },
      notAsRead: (objectApiName, fields) => {
        named.push({ notAsRead: objectApiName, fields });
      },
      flush: async () => undefined,
    });

    both.unkept?.('Account', ['Tax__c']);
    both.notAsRead?.('Contact', { anonymized: ['Email'] });

    expect(named).toEqual([
      { unkept: 'Account', fields: ['Tax__c'] },
      { notAsRead: 'Contact', fields: { anonymized: ['Email'] } },
    ]);
  });

  it('names in the summary and in the file the records of a job no row was matched to, once each', () => {
    const told: unknown[] = [];
    const kept = memoryCreations('run-1');
    const both = bothRecorders(kept, {
      runId: 'run-1',
      note: () => undefined,
      answered: (...call) => void told.push(call),
      flush: async () => undefined,
    });
    const [OF_A_ROW, OF_NONE] = ['003000000000001AAA', '003000000000002AAA'];

    both.answered?.('Contact', [OF_A_ROW, OF_NONE], [OF_NONE]);
    both.noteUnanswered?.('Contact', [OF_A_ROW, OF_NONE]);

    expect(told).toEqual([['Contact', [OF_A_ROW, OF_NONE], [OF_NONE]]]);
    expect(kept.created()).toEqual([{ objectApiName: 'Contact', ids: [OF_NONE, OF_A_ROW] }]);
    expect([...(both.createdOfNoRow?.() ?? [])]).toEqual([['Contact', 1]]);
  });

  it('counts in the summary each call answered or broken once out, either of which may have written', () => {
    const kept = memoryCreations('run-1');
    const both = bothRecorders(kept, {
      runId: 'run-1',
      note: () => undefined,
      flush: async () => undefined,
    });

    both.broken?.('Contact', 2);
    both.answered?.('Contact', []);

    expect(kept.callsSettled()).toBe(2);
  });
});

/** A run's file that takes no line, refusing each as a full disk does. */
function refusingFile(): SyncCreationRecorder {
  const refused = () => {
    const line = Promise.reject(new Error('ENOSPC: no space left on device, write'));
    line.catch(() => undefined);
    return line;
  };
  return {
    runId: 'run-1',
    note: () => undefined,
    sending: refused,
    writing: refused,
    flush: async () => 'ENOSPC: no space left on device, write',
  };
}

describe('bothRecorders, of a delete', () => {
  const ACCOUNT = '001000000000001AAA';
  const CONTACT = '003000000000001AAA';

  it("waits for the line of the run's file that names its records, and counts the call in the summary once answered or broken", async () => {
    const summary = memoryCreations('run-1');
    const told: string[] = [];
    let written!: () => void;
    const both = bothRecorders(summary, {
      ...memoryCreations('run-1'),
      toDelete: (_object, ids) => void told.push(`toDelete ${ids.join(',')}`),
      deleting: () => new Promise<void>((resolve) => (written = resolve)),
      deleteAnswered: (_object, notDeleted) => void told.push(`answered ${notDeleted.join(',')}`),
    });

    both.toDelete?.('Account', [ACCOUNT]);
    const line = both.deleting?.('Account', [ACCOUNT]);
    let gone = false;
    void line?.then(() => (gone = true));
    await Promise.resolve();
    expect(gone).toBe(false);
    written();
    await line;

    expect(summary.firstWrittenAt()).toBeDefined();
    expect(summary.callsSettled()).toBe(0);
    both.deleteAnswered?.('Account', [ACCOUNT]);
    both.deleteBroke?.('Account', 1);
    expect(told).toEqual([`toDelete ${ACCOUNT}`, `answered ${ACCOUNT}`]);
    expect(summary.callsSettled()).toBe(2);
    expect(summary.callsBroken()).toBe(1);
  });

  it("tells the summary and the run's file which of the deleted the org brings back no more, each once", () => {
    const summary = memoryCreations('run-1');
    const file: string[] = [];
    const both = bothRecorders(summary, {
      ...memoryCreations('run-1'),
      notComingBack: (object, ids) => void file.push(`${object} ${ids.join(',')}`),
    });
    expect(summary.broughtBackNoMore()).toEqual([]);

    both.deleted?.('Contact', [CONTACT]);
    both.notComingBack?.('Contact', [CONTACT]);
    both.notComingBack?.('Contact', [CONTACT]);
    both.notComingBack?.('Account', []);

    expect(file[0]).toBe(`Contact ${CONTACT}`);
    expect(summary.broughtBackNoMore()).toEqual([{ objectApiName: 'Contact', ids: [CONTACT] }]);
    // Still among what it deleted, which its removal asks the org for.
    expect(summary.deletions()).toEqual([{ objectApiName: 'Contact', ids: [CONTACT] }]);
  });
});

describe('what the org deleted along with what a run deleted', () => {
  it("goes to the summary and to the run's file, per object, with the record each went with", () => {
    const summary = memoryCreations('run-1');
    const file: unknown[] = [];
    const both = bothRecorders(summary, {
      ...memoryCreations('run-1'),
      wentAlong: (object, rows) => void file.push([object, rows]),
    });
    const [one, two] = ['1', '2'].map((n) => ({
      id: `00T00000000000${n}AAA`,
      under: '001000000000001AAA',
    }));
    expect(summary.wentAlongWith()).toEqual([]);

    both.wentAlong?.('Task', [one]);
    both.wentAlong?.('Task', [two]);

    expect(summary.wentAlongWith()).toEqual([{ objectApiName: 'Task', rows: [one, two] }]);
    expect(file).toEqual([
      ['Task', [one]],
      ['Task', [two]],
    ]);
  });
});

describe('the relations a run kept what they hold of', () => {
  const [RELATION, OTHER] = ['07k000000000001AAA', '07k000000000002AAA'];

  it('are told the summary and the file, each id once', () => {
    const summary = memoryCreations('run-1');
    const file: string[] = [];
    const both = bothRecorders(summary, {
      ...memoryCreations('run-1'),
      relationsKept: (backup, ids) => void file.push(`${backup} ${ids.join(',')}`),
    });
    expect(summary.keptRelations()).toBeUndefined();

    both.relationsKept?.('sync-before-1', [RELATION]);
    both.relationsKept?.('sync-before-1', [RELATION, OTHER]);
    both.relationsKept?.('sync-before-1', []);

    expect(file[0]).toBe(`sync-before-1 ${RELATION}`);
    expect(summary.keptRelations()).toEqual({
      backup: 'sync-before-1',
      ids: [RELATION, OTHER],
    });
  });
});

describe('the records someone changed as a run wrote', () => {
  it('are kept by the summary, which hears of them by itself, and told the file', () => {
    const summary = memoryCreations('run-1');
    const file: string[] = [];
    const both = bothRecorders(summary, {
      ...memoryCreations('run-1'),
      changedAsItWrote: (name, ids) => void file.push(`${name} ${ids.join(',')}`),
    });
    expect(summary.theirs()).toEqual({});

    changedAsItWrote('Account', ['001000000000001AAA']);
    both.changedAsItWrote?.('Account', ['001000000000001AAA', '001000000000002AAA']);

    expect(summary.theirs()).toEqual({
      changedAsItWrote: ['001000000000001AAA', '001000000000002AAA'],
    });
    expect(file).toEqual(['Account 001000000000001AAA,001000000000002AAA']);
  });
});

describe('what a run found changed before it wrote to it again', () => {
  it('is told the summary and the file, and is no key of a summary that holds none', () => {
    const [summary, file] = [memoryCreations('run-1'), memoryCreations('run-1')];
    expect(summary.foundChanged()).toEqual({});
    const before = [
      { id: '001000000000001AAA', at: '2026-12-01T10:00:30.000Z', by: '005000000000002AAA' },
    ];
    const found = { objectApiName: 'Account', records: 0, by: [], before };

    bothRecorders(summary, file).changedBefore?.(found);

    expect(summary.foundChanged()).toEqual({ changedBefore: [found] });
    expect(file.foundChanged()).toEqual({ changedBefore: [found] });
  });
});

describe('watchingCalls', () => {
  it('says a call was refused once the line a call awaits was', async () => {
    const calls = watchingCalls(
      syncWriterCalls(bothRecorders(memoryCreations('run-1'), refusingFile())),
    );

    expect(calls.callRefused()).toBe(false);
    await expect(calls.sending('Contact', 'insert', 2)).rejects.toThrow('ENOSPC');

    expect(calls.callRefused()).toBe(true);
  });

  it('hands on the rows each call sends, which its records are known by if no answer comes', () => {
    const handed: unknown[] = [];
    const calls = watchingCalls({
      sending: (_object, _operation, _rows, ids, _again, sent) => void handed.push([ids, sent]),
      answered: () => undefined,
    });

    void calls.sending('Contact', 'insert', 1, undefined, undefined, [{ LastName: 'One' }]);

    expect(handed).toEqual([[undefined, [{ LastName: 'One' }]]]);
  });

  it('says none was refused for the line an update is given once it answered, which no call awaits', async () => {
    const calls = watchingCalls(
      syncWriterCalls(bothRecorders(memoryCreations('run-1'), refusingFile())),
    );

    // The run's last call, an update, answered: its line refused, nothing stopped.
    calls.answered('Contact', 'update', [{ id: '003000000000001AAA', success: true, errors: [] }]);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls.callRefused()).toBe(false);
  });
});

describe('syncWrites', () => {
  const totals = { totalSuccess: 0, totalFailed: 0 };

  it('says a run sent nothing that could have written only when no call settled, nothing was written, refused, created, deleted or written over', () => {
    expect(syncWrites(totals, memoryCreations('run-1')).sentNothing).toBe(true);

    const broke = memoryCreations('run-1');
    broke.broken?.('Contact', 2);
    expect(syncWrites(totals, broke).sentNothing).toBe(false);
    expect(syncWrites({ ...totals, totalFailed: 1 }, memoryCreations('run-1')).sentNothing).toBe(
      false,
    );
    expect(syncWrites({ ...totals, totalSuccess: 1 }, memoryCreations('run-1')).sentNothing).toBe(
      false,
    );
    const created = memoryCreations('run-1');
    created.note('Account', ['001000000000001AAA']);
    expect(syncWrites(totals, created).sentNothing).toBe(false);
  });

  it('says a run may have written once a record was, or a call broke once out, never for a call the org answered refused', () => {
    expect(syncWrites({ ...totals, totalFailed: 1 }, memoryCreations('run-1')).mayHaveWritten).toBe(
      false,
    );
    expect(
      syncWrites({ ...totals, totalSuccess: 1 }, memoryCreations('run-1')).mayHaveWritten,
    ).toBe(true);
    const broke = memoryCreations('run-1');
    broke.broken?.('Contact', 2);
    expect(syncWrites({ ...totals, totalFailed: 2 }, broke).mayHaveWritten).toBe(true);
    const created = memoryCreations('run-1');
    created.note('Account', ['001000000000001AAA']);
    expect(syncWrites(totals, created).mayHaveWritten).toBe(true);
  });
});
