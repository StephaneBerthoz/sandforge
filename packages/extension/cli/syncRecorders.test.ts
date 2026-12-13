import { describe, expect, it } from 'vitest';
import type { SyncExecutionResult } from '@sandforge/shared';
import type { SyncCreationRecorder } from '../src/modules/sync/SyncRunCreations.js';
import { bothRecorders, memoryCreations, runFileStopOf } from './syncRecorders.js';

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

describe('runFileStopOf', () => {
  const stopped: SyncExecutionResult = {
    configId: 'cfg-1',
    operationId: 'run-1',
    status: 'partial',
    objectResults: [],
    totalProcessed: 1,
    totalSuccess: 1,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 5,
    timestamp: '2026-12-13T08:00:00.000Z',
    cancelled: true,
    error: 'Cancelled before Contact was synced.',
  };
  const DISK = 'ENOSPC: no space left on device, write';

  it('says the stop its file caused, with no cancel nobody asked for, the run partial', () => {
    const kept = memoryCreations('run-1');
    kept.note('Account', ['001000000000001AAA']);

    const stop = runFileStopOf(stopped, DISK, false, kept);

    expect(stop).toMatchObject({ code: 'RUN_FILE_UNWRITTEN', wroteNothing: false });
    expect(stop?.message).toBe(
      `The run's file could not take the line of a call (${DISK}): the call was not sent, nor ` +
        'any after it, and the run stopped there.',
    );
    expect(stop?.result).not.toHaveProperty('cancelled');
    expect(stop?.result).toMatchObject({ status: 'partial', error: stop?.message });
  });

  it('says it wrote nothing when nothing of the run went', () => {
    const stop = runFileStopOf({ ...stopped, totalSuccess: 0 }, DISK, false, memoryCreations('r'));

    expect(stop?.wroteNothing).toBe(true);
  });

  it('says nothing of a run a signal stopped, one that went to its end, or one whose file took every line', () => {
    const kept = memoryCreations('run-1');

    expect(runFileStopOf(stopped, DISK, true, kept)).toBeUndefined();
    expect(runFileStopOf({ ...stopped, cancelled: undefined }, DISK, false, kept)).toBeUndefined();
    expect(runFileStopOf(stopped, undefined, false, kept)).toBeUndefined();
  });
});
