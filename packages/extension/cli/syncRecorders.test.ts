import { describe, expect, it } from 'vitest';
import type { SyncCreationRecorder } from '../src/modules/sync/SyncRunCreations.js';
import { bothRecorders, memoryCreations, syncSentNothing } from './syncRecorders.js';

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

    expect(both.sending?.('Contact', 2)).toBeUndefined();
    expect(kept.firstWrittenAt()).toEqual(expect.any(String));
    expect(both.callRefused()).toBe(false);
  });

  it('says a call was refused once the file refused the line of a call', async () => {
    const refusing: SyncCreationRecorder = {
      runId: 'run-1',
      note: () => undefined,
      sending: () => {
        const line = Promise.reject(new Error('ENOSPC: no space left on device, write'));
        line.catch(() => undefined);
        return line;
      },
      flush: async () => 'ENOSPC: no space left on device, write',
    };
    const both = bothRecorders(memoryCreations('run-1'), refusing);

    await expect(both.sending?.('Contact', 2)).rejects.toThrow('ENOSPC');

    expect(both.callRefused()).toBe(true);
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

describe('syncSentNothing', () => {
  const totals = { totalSuccess: 0, totalFailed: 0 };

  it('says a run sent nothing that could have written only when no call settled, nothing was written, refused, created, deleted or written over', () => {
    expect(syncSentNothing(totals, memoryCreations('run-1'))).toBe(true);

    const broke = memoryCreations('run-1');
    broke.broken?.('Contact', 2);
    expect(syncSentNothing(totals, broke)).toBe(false);
    expect(syncSentNothing({ ...totals, totalFailed: 1 }, memoryCreations('run-1'))).toBe(false);
    expect(syncSentNothing({ ...totals, totalSuccess: 1 }, memoryCreations('run-1'))).toBe(false);
    const created = memoryCreations('run-1');
    created.note('Account', ['001000000000001AAA']);
    expect(syncSentNothing(totals, created)).toBe(false);
  });
});
