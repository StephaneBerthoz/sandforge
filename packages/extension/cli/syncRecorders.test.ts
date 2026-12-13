import { describe, expect, it } from 'vitest';
import type { SyncCreationRecorder } from '../src/modules/sync/SyncRunCreations.js';
import { bothRecorders, memoryCreations } from './syncRecorders.js';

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

    expect(bothRecorders(kept, undefined)).toBe(kept);
    expect(kept.sending?.('Contact', 2)).toBeUndefined();
  });
});
