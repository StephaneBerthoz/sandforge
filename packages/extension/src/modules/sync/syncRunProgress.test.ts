import { describe, expect, it, vi } from 'vitest';
import type { WriterCalls } from './BulkDataWriter.js';
import { SyncRunProgress, type SyncProgressSaid } from './syncRunProgress.js';

const outcomes = (rows: number): Parameters<WriterCalls['answered']>[2] =>
  Array.from({ length: rows }, () => ({ success: true, errors: [] }));

/** A run's progress, what it said, and the calls it follows. */
function followed() {
  const said: SyncProgressSaid[] = [];
  const progress = new SyncRunProgress((standing) => said.push(standing));
  const own = { sending: vi.fn(), answered: vi.fn() } satisfies WriterCalls;
  return { said, progress, own, calls: progress.over(own), last: () => said.at(-1) };
}

describe('SyncRunProgress', () => {
  it('says each object as it begins, then its records as the target answers their calls', () => {
    const { progress, calls, own, last } = followed();

    progress.begin({ objectApiName: 'Account', operation: 'insert', at: 1, of: 2, rows: 250 });
    expect(last()?.object).toEqual({ apiName: 'Account', at: 1, of: 2, sent: 0, rows: 250 });
    expect(last()?.label).toBe('Syncing Account (1 of 2)');

    calls.answered('Account', 'insert', outcomes(200));
    expect(last()?.object?.sent).toBe(200);
    calls.answered('Account', 'insert', outcomes(50));
    expect(last()?.object?.sent).toBe(250);
    // The run's own account of its calls is kept as it was.
    expect(own.answered).toHaveBeenCalledTimes(2);

    progress.begin({ objectApiName: 'Contact', operation: 'insert', at: 2, of: 2, rows: 3 });
    expect(last()?.object).toEqual({ apiName: 'Contact', at: 2, of: 2, sent: 0, rows: 3 });
  });

  it('follows a Bulk API job as the org says how far it is, and counts its records once', () => {
    const { progress, calls, last } = followed();
    progress.begin({ objectApiName: 'Contact', operation: 'insert', at: 1, of: 1, rows: 900 });

    progress.step(44, 400, 900, 'Bulk insert Contact');
    expect(last()).toEqual({
      percentage: 44,
      processed: 400,
      total: 900,
      label: 'Bulk insert Contact',
      object: { apiName: 'Contact', at: 1, of: 1, sent: 400, rows: 900 },
    });
    calls.answered('Contact', 'insert', outcomes(900));
    expect(last()?.object?.sent).toBe(900);
    // The bar stands where the run last put it.
    expect(last()?.percentage).toBe(44);
  });

  it('counts neither the rows sent again, nor the update that fills in lookups, nor another object', () => {
    const { progress, calls, last } = followed();
    progress.begin({ objectApiName: 'Account', operation: 'insert', at: 1, of: 1 });
    calls.answered('Account', 'insert', outcomes(300));

    calls.answered('Account', 'insert', outcomes(2), [4, 9]);
    progress.step(50, 1, 2, 'Sending again rows a duplicate rule refused, Account');
    calls.answered('Account', 'update', outcomes(40));
    calls.answered('Contact', 'insert', outcomes(5));

    expect(last()?.object?.sent).toBe(300);
  });

  it('counts the updates of an object the run updates, and never more than its records', () => {
    const { progress, calls, last } = followed();
    progress.begin({ objectApiName: 'Account', operation: 'update', at: 1, of: 1, rows: 10 });
    calls.answered('Account', 'update', outcomes(10));
    calls.answered('Account', 'update', outcomes(4));
    expect(last()?.object?.sent).toBe(10);
  });

  it('hands on all the target answered, the records a job matched to no row included', () => {
    const { calls, own } = followed();
    const ofNoRow = { ids: ['001000000000001AAA'], created: ['001000000000001AAA'] };

    calls.answered('Account', 'insert', outcomes(2), undefined, ofNoRow);
    calls.answered('Account', 'insert', outcomes(1), [4]);

    expect(own.answered.mock.calls).toEqual([
      ['Account', 'insert', outcomes(2), undefined, ofNoRow],
      ['Account', 'insert', outcomes(1), [4]],
    ]);
  });

  it('says a step with no object before the first one begins', () => {
    const { progress, last } = followed();
    progress.step(10, 0, 1, 'Initializing sync');
    expect(last()).toEqual({
      percentage: 10,
      processed: 0,
      total: 1,
      label: 'Initializing sync',
    });
  });
});
