import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LiveOperationTracker, type EndCount } from './LiveOperationTracker';

describe('LiveOperationTracker', () => {
  let tracker: LiveOperationTracker;

  beforeEach(() => {
    vi.useFakeTimers();
    tracker = new LiveOperationTracker();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers a new operation', () => {
    tracker.register('op-1', 'sync', 'Syncing Account', 500);
    const ops = tracker.getAll();
    expect(ops).toHaveLength(1);
    expect(ops[0].operationId).toBe('op-1');
    expect(ops[0].module).toBe('sync');
    expect(ops[0].status).toBe('running');
    expect(ops[0].totalRecords).toBe(500);
  });

  it('says which runs can be paused, and of the others says nothing', () => {
    tracker.register('op-1', 'sync', 'Sync 2 object(s)', 0, { pausable: true });
    tracker.register('op-2', 'seed', 'Seeding Contact', 100);

    expect(tracker.get('op-1')?.pausable).toBe(true);
    expect(tracker.get('op-2')).not.toHaveProperty('pausable');
  });

  it('updates progress correctly', () => {
    tracker.register('op-1', 'seed', 'Seeding Contact', 100);
    vi.advanceTimersByTime(2000);
    tracker.updateProgress('op-1', 50, 50, 100, 'Step 2');
    const op = tracker.get('op-1');
    expect(op?.percentage).toBe(50);
    expect(op?.processedRecords).toBe(50);
    expect(op?.currentStep).toBe('Step 2');
    expect(op?.recordsPerSecond).toBeGreaterThan(0);
  });

  it('ignores progress update for unknown operation', () => {
    tracker.updateProgress('unknown', 50, 50, 100, 'Step 2');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('marks operation as completed', () => {
    tracker.register('op-1', 'sync', 'Syncing Account', 500);
    tracker.complete('op-1');
    const op = tracker.get('op-1');
    expect(op?.status).toBe('completed');
    expect(op?.percentage).toBe(100);
  });

  it('auto-removes completed operations after 30s', () => {
    tracker.register('op-1', 'sync', 'Syncing Account', 500);
    tracker.complete('op-1');
    expect(tracker.getAll()).toHaveLength(1);
    vi.advanceTimersByTime(31_000);
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('marks operation as failed with error', () => {
    tracker.register('op-1', 'dataops', 'Backup', 200);
    tracker.fail('op-1', 'Connection timeout');
    const op = tracker.get('op-1');
    expect(op?.status).toBe('failed');
    expect(op?.error).toBe('Connection timeout');
  });

  it('auto-removes failed operations after 60s', () => {
    tracker.register('op-1', 'dataops', 'Backup', 200);
    tracker.fail('op-1', 'Error');
    vi.advanceTimersByTime(61_000);
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('marks a run that ended with part of its work not done as partial, where it stopped', () => {
    tracker.register('op-1', 'seed', 'Seeding');
    tracker.updateProgress('op-1', 80, 80, 100, 'Contact');
    tracker.partial('op-1');

    const op = tracker.get('op-1');
    expect(op?.status).toBe('partial');
    expect(op?.percentage).toBe(80);
    expect(op?.error).toBeUndefined();
  });

  describe('the count a run ends on', () => {
    const ends = {
      completed: (count?: EndCount) => tracker.complete('op-1', count),
      partial: (count?: EndCount) => tracker.partial('op-1', undefined, count),
      failed: (count?: EndCount) => tracker.fail('op-1', 'refused', count),
      cancelled: (count?: EndCount) => tracker.cancel('op-1', count),
    } as const;
    const each = ['partial', 'failed', 'cancelled'] as const;

    it.each(each)('is what a %s run went through, not what its last progress said', (as) => {
      // Live: 75 rows in, listed "0 / 150 · 0 %".
      tracker.register('op-1', 'csv', 'Importing 150 rows', 150);
      vi.advanceTimersByTime(5_000);
      ends[as]({ records: 75, of: 150 });

      expect(tracker.get('op-1')).toMatchObject({
        status: as,
        percentage: 50,
        processedRecords: 75,
        totalRecords: 150,
        elapsedMs: 5_000,
        atEnd: { records: 75, of: 150 },
      });
    });

    it('leaves the bar where it was for a run that does not know how many it had', () => {
      tracker.register('op-1', 'clone', 'Cloning');
      tracker.updateProgress('op-1', 66, 2, 3, 'Contact');
      ends.cancelled({ records: 200 });

      // Its progress counted three objects: two of three is no count of records.
      expect(tracker.get('op-1')).toMatchObject({
        percentage: 66,
        processedRecords: 200,
        totalRecords: 0,
        atEnd: { records: 200 },
      });
    });

    it('is never past what it had to go through, records having come in while it ran', () => {
      tracker.register('op-1', 'dataops', 'Masking', 100);
      ends.partial({ records: 120, of: 100 });

      expect(tracker.get('op-1')).toMatchObject({
        percentage: 100,
        atEnd: { records: 120, of: 120 },
      });
    });

    it('says none of a run cancelled before it handled a record', () => {
      tracker.register('op-1', 'csv', 'Importing');
      ends.cancelled({ records: 0, of: 0 });

      expect(tracker.get('op-1')).toMatchObject({
        percentage: 0,
        atEnd: { records: 0 },
      });
    });

    it('fills the bar of a completed run whatever it counted', () => {
      tracker.register('op-1', 'seed', 'Seeding', 10);
      ends.completed({ records: 9, of: 10 });

      expect(tracker.get('op-1')).toMatchObject({
        percentage: 100,
        atEnd: { records: 9, of: 10 },
      });
    });

    it('is absent of a run that counts no record, whose progress stays as it was', () => {
      tracker.register('op-1', 'automation', 'Pipeline', 4);
      tracker.updateProgress('op-1', 50, 2, 4, 'Backup');
      ends.failed();

      expect(tracker.get('op-1')).toMatchObject({ processedRecords: 2, totalRecords: 4 });
      expect(tracker.get('op-1')).not.toHaveProperty('atEnd');
    });
  });

  it('says why a run stopped before its end by itself ended partial', () => {
    tracker.register('op-1', 'seed', 'Seeding');
    tracker.partial('op-1', "The run's file could not take the line of a call.");

    expect(tracker.get('op-1')).toMatchObject({
      status: 'partial',
      error: "The run's file could not take the line of a call.",
    });
  });

  it('counts a partial run as ended, and keeps it listed as long as a failed one', () => {
    tracker.register('op-1', 'seed', 'Seeding');
    tracker.partial('op-1');

    expect(tracker.getActive()).toEqual([]);
    expect(tracker.activeCount).toBe(0);
    vi.advanceTimersByTime(59_999);
    expect(tracker.getAll()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('notifies of a partial end, and ignores one for an unknown operation', () => {
    const handler = vi.fn();
    tracker.register('op-1', 'seed', 'Seeding');
    tracker.onChange(handler);

    tracker.partial('op-1');
    tracker.partial('nonexistent');

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('pauses and resumes an operation', () => {
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.pause('op-1');
    expect(tracker.get('op-1')?.status).toBe('paused');
    tracker.resume('op-1');
    expect(tracker.get('op-1')?.status).toBe('running');
  });

  it('leaves a run that ended as it ended when it is paused or resumed after its end', () => {
    tracker.register('op-1', 'forge', 'Executing forge operation');
    tracker.complete('op-1');
    tracker.pause('op-1');
    expect(tracker.get('op-1')?.status).toBe('completed');
    tracker.register('op-2', 'autopilot', 'Autopilot run');
    tracker.cancel('op-2');
    tracker.resume('op-2');
    expect(tracker.get('op-2')?.status).toBe('cancelled');
  });

  it('cancels an operation', () => {
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.cancel('op-1');
    expect(tracker.get('op-1')?.status).toBe('cancelled');
  });

  it('offers to take up a clone that stopped, and none that is still running or completed', () => {
    const changed = vi.fn();
    tracker.onChange(changed);
    tracker.register('op-1', 'forge', 'Executing forge operation');
    tracker.offerResume('op-1', 'forge-1');
    expect(tracker.get('op-1')?.resumeRun).toBeUndefined();
    tracker.cancel('op-1');
    tracker.offerResume('op-1', 'forge-1');
    expect(tracker.get('op-1')?.resumeRun).toBe('forge-1');
    expect(changed).toHaveBeenCalledTimes(3);
    tracker.register('op-2', 'forge', 'Executing forge operation');
    tracker.complete('op-2');
    tracker.offerResume('op-2', 'forge-2');
    expect(tracker.get('op-2')?.resumeRun).toBeUndefined();
    // One that ended owing lookups, partial, can be taken up too.
    tracker.register('op-3', 'forge', 'Executing forge operation');
    tracker.partial('op-3');
    tracker.offerResume('op-3', 'forge-3');
    expect(tracker.get('op-3')?.resumeRun).toBe('forge-3');
  });

  it('getActive returns only running or paused', () => {
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.register('op-2', 'seed', 'Seeding', 200);
    tracker.complete('op-2');
    expect(tracker.getActive()).toHaveLength(1);
    expect(tracker.getActive()[0].operationId).toBe('op-1');
  });

  it('activeCount returns count of active operations', () => {
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.register('op-2', 'seed', 'Seeding', 200);
    expect(tracker.activeCount).toBe(2);
    tracker.complete('op-2');
    expect(tracker.activeCount).toBe(1);
  });

  it('notifies change handlers', () => {
    const handler = vi.fn();
    tracker.onChange(handler);
    tracker.register('op-1', 'sync', 'Syncing', 100);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ operationId: 'op-1' })]),
    );
  });

  it('stops notifying after offChange', () => {
    const handler = vi.fn();
    tracker.onChange(handler);
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.offChange(handler);
    tracker.register('op-2', 'seed', 'Seeding', 200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('clamps percentage between 0 and 100', () => {
    tracker.register('op-1', 'sync', 'Syncing', 100);
    tracker.updateProgress('op-1', 150, 50, 100, 'Step');
    expect(tracker.get('op-1')?.percentage).toBe(100);
    tracker.updateProgress('op-1', -10, 50, 100, 'Step');
    expect(tracker.get('op-1')?.percentage).toBe(0);
  });

  it('handles complete on unknown operation gracefully', () => {
    tracker.complete('unknown');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('handles fail on unknown operation gracefully', () => {
    tracker.fail('unknown', 'Error');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('handles pause on unknown operation gracefully', () => {
    tracker.pause('unknown');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('handles resume on unknown operation gracefully', () => {
    tracker.resume('unknown');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('handles cancel on unknown operation gracefully', () => {
    tracker.cancel('unknown');
    expect(tracker.getAll()).toHaveLength(0);
  });

  it('tracks multiple operations simultaneously', () => {
    tracker.register('op-1', 'sync', 'Sync A', 100);
    tracker.register('op-2', 'seed', 'Seed B', 200);
    tracker.register('op-3', 'dataops', 'Backup C', 300);
    expect(tracker.getAll()).toHaveLength(3);
    expect(tracker.activeCount).toBe(3);
  });
});
