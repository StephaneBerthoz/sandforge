import { describe, it, expect, afterEach } from 'vitest';

import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { listLive, wentThrough } from './liveRun.js';

describe('listLive', () => {
  const tracker = new LiveOperationTracker();
  afterEach(() => tracker.dispose());

  it('lists the run as running under its id, module and description', () => {
    listLive(tracker, 'op-1', 'dataops', 'Backup 2 object(s)', 2);
    expect(tracker.get('op-1')).toMatchObject({
      module: 'dataops',
      description: 'Backup 2 object(s)',
      status: 'running',
      totalRecords: 2,
    });
  });

  it('moves the run on as it reports its progress', () => {
    const live = listLive(tracker, 'op-2', 'dataops', 'Rollback 1 object(s)');
    live.progress(50, 1, 2, 'Restored Contact');
    expect(tracker.get('op-2')).toMatchObject({
      percentage: 50,
      processedRecords: 1,
      totalRecords: 2,
      currentStep: 'Restored Contact',
    });
  });

  it('ends a run once: a failure after a cancel leaves it cancelled', () => {
    const live = listLive(tracker, 'op-3', 'dataops', 'Anonymizing');
    live.cancel();
    live.fail('The query was aborted');
    live.complete();
    expect(tracker.get('op-3')?.status).toBe('cancelled');
    expect(tracker.get('op-3')?.error).toBeUndefined();
  });

  it('ends a partial run once: the completion after it leaves it partial', () => {
    const live = listLive(tracker, 'op-6', 'dataops', 'Restoring');
    live.partial();
    live.complete();
    live.fail('late');
    expect(tracker.get('op-6')?.status).toBe('partial');
    expect(tracker.get('op-6')?.error).toBeUndefined();
  });

  it('keeps the reason of a run that failed, and ignores progress after its end', () => {
    const live = listLive(tracker, 'op-4', 'automation', 'Pipeline');
    live.fail('INSUFFICIENT_ACCESS');
    live.progress(90, 9, 10, 'late');
    expect(tracker.get('op-4')).toMatchObject({ status: 'failed', error: 'INSUFFICIENT_ACCESS' });
    expect(tracker.get('op-4')?.currentStep).toBe('Pipeline');
  });

  it.each(['complete', 'partial', 'cancel'] as const)(
    'hands on what the run went through: %s',
    (how) => {
      const live = listLive(tracker, `op-${how}`, 'dataops', 'Deleting', 450);
      live[how]({ records: 200, of: 450 });
      expect(tracker.get(`op-${how}`)?.atEnd).toEqual({ records: 200, of: 450 });
    },
  );

  it('hands on what a run that failed went through, with why it failed', () => {
    const live = listLive(tracker, 'op-7', 'dataops', 'Deleting', 450);
    live.fail('The org refused the 450 record(s)', { records: 450, of: 450 });
    expect(tracker.get('op-7')).toMatchObject({
      status: 'failed',
      error: 'The org refused the 450 record(s)',
      atEnd: { records: 450, of: 450 },
    });
  });

  it('lists nothing and throws nothing without a tracker', () => {
    const live = listLive(undefined, 'op-5', 'dataops', 'Backup');
    expect(() => {
      live.progress(10, 1, 10, 'x');
      live.complete();
    }).not.toThrow();
  });
});

describe('wentThrough', () => {
  const counts = { created: 0, updated: 0, deleted: 0, failed: 0 };

  it('adds up what each object had written, deleted or refused, and leaves out what was not sent', () => {
    const objects = [
      { objectApiName: 'Account', ...counts, created: 3, upserted: 2, failed: 1 },
      { objectApiName: 'Contact', ...counts, updated: 4, deleted: 5, notSent: 250 },
    ];
    expect(wentThrough(objects)).toEqual({ records: 15 });
    expect(wentThrough(objects, 265)).toEqual({ records: 15, of: 265 });
  });

  it('says none of a run that did nothing', () => {
    expect(wentThrough([])).toEqual({ records: 0 });
  });
});
