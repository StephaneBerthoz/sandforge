/**
 * An update each row of which goes once (`UpdateOptions.sendOnce`), against
 * a target that refuses a row it could not lock, refuses a call for a limit
 * of its automation, or fails a call: what the lookups a run owes are set
 * by, which read their values just before they write them. Sent again after
 * a wait, a pause or a lock, a lookup went over a value set by hand meanwhile.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { BulkDataWriter } from './BulkDataWriter.js';
import { PauseGate } from './PauseGate.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ROWS = [1, 2, 3].map((n) => ({ Id: fakeId('001', n), Primary_Contact__c: fakeId('003', n) }));

const LOCKED = {
  success: false,
  errors: [
    {
      statusCode: 'UNABLE_TO_LOCK_ROW',
      message: 'unable to obtain exclusive access to this record',
    },
  ],
};

const LIMITED = {
  success: false,
  errors: [
    {
      statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      message:
        'AccountTrigger: execution of AfterUpdate caused by: System.LimitException: ' +
        'Too many SOQL queries: 101 Trigger.AccountTrigger: line 4, column 1',
    },
  ],
};

/** A writer over a target whose update `answer` answers each call, calls kept by size. */
function writerOf(
  answer: (batch: Array<Record<string, unknown>>, call: number) => unknown[],
  over: { pauseGate?: PauseGate } = {},
) {
  const calls: number[] = [];
  const connection = {
    sobject: () => ({
      update: async (batch: Array<Record<string, unknown>>) => {
        calls.push(batch.length);
        return answer(batch, calls.length);
      },
    }),
  } as unknown as Connection;
  const writer = new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(10_000),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 2, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    splitOnLimits: true,
    // Rows refused for a lock go again at once.
    wait: async () => undefined,
    ...over,
  });
  return { writer, calls };
}

/** Every row written. */
const written = (batch: Array<Record<string, unknown>>) =>
  batch.map((row) => ({ id: row.Id, success: true, errors: [] }));

describe('BulkDataWriter.update, each row sent once', () => {
  it('never sends again a row the target could not lock, which a write sends again', async () => {
    const answer = (batch: Array<Record<string, unknown>>, call: number) =>
      batch.map((row) => (call === 1 && row.Id === fakeId('001', 3) ? LOCKED : written([row])[0]));
    const again = writerOf(answer);
    const once = writerOf(answer);

    await again.writer.update('Account', ROWS, 200);
    const outcomes = await once.writer.update('Account', ROWS, 200, { sendOnce: true });

    expect(again.calls).toEqual([3, 1]);
    expect(once.calls).toEqual([3]);
    expect(outcomes.map((o) => o.success)).toEqual([true, true, false]);
    expect(outcomes[2].errors[0]).toContain('UNABLE_TO_LOCK_ROW');
  });

  it('never sends again smaller a call refused for a limit of the target’s automation', async () => {
    const answer = (batch: Array<Record<string, unknown>>, call: number) =>
      call === 1 ? batch.map(() => LIMITED) : written(batch);
    const again = writerOf(answer);
    const once = writerOf(answer);

    await again.writer.update('Account', ROWS, 200);
    const outcomes = await once.writer.update('Account', ROWS, 200, { sendOnce: true });

    expect(again.calls.length).toBeGreaterThan(1);
    expect(once.calls).toEqual([3]);
    expect(outcomes.every((o) => !o.success && o.errors[0].includes('LimitException'))).toBe(true);
  });

  it('never tries again a call that failed, which a write tries again', async () => {
    const failing = () => {
      throw Object.assign(new Error('Service Unavailable'), { errorCode: 'SERVER_UNAVAILABLE' });
    };
    const again = writerOf(failing);
    const once = writerOf(failing);

    await again.writer.update('Account', ROWS, 200);
    const outcomes = await once.writer.update('Account', ROWS, 200, { sendOnce: true });

    expect(again.calls).toEqual([3, 3, 3]);
    expect(once.calls).toEqual([3]);
    expect(outcomes.every((o) => !o.success)).toBe(true);
  });

  it('waits on no pause: its caller read what it sends just before', async () => {
    const pauseGate = new PauseGate();
    pauseGate.pause();
    const { writer, calls } = writerOf(written, { pauseGate });

    const outcomes = await writer.update('Account', ROWS, 200, { sendOnce: true });

    expect(calls).toEqual([3]);
    expect(outcomes.every((o) => o.success)).toBe(true);
  });
});
