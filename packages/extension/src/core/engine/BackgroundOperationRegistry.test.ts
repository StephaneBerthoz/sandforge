import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BackgroundOperationRegistry } from './BackgroundOperationRegistry';
import type { OperationEventType } from './BackgroundOperationRegistry';

describe('BackgroundOperationRegistry', () => {
  let registry: BackgroundOperationRegistry;

  beforeEach(() => {
    registry = new BackgroundOperationRegistry();
  });

  describe('register', () => {
    it('should store operation and emit started event', () => {
      const listener = vi.fn();
      registry.onEvent(listener);

      const abortController = new AbortController();
      const promise = new Promise<void>(() => {
        // never resolves
      });

      const op = registry.register('op-1', 'sync', 'Sync Account', promise, abortController);

      expect(op.operationId).toBe('op-1');
      expect(op.module).toBe('sync');
      expect(op.description).toBe('Sync Account');
      expect(op.status).toBe('running');
      expect(op.progressPercent).toBe(0);
      expect(op.startedAt).toBeGreaterThan(0);
      expect(op.notifiedNatively).toBe(false);
      expect(registry.has('op-1')).toBe(true);

      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith('op-1', 'started', op);
    });
  });

  describe('promise resolution triggers markCompleted', () => {
    it('should mark operation as completed and emit event on promise resolve', async () => {
      const events: { id: string; type: OperationEventType }[] = [];
      registry.onEvent((id, type) => {
        events.push({ id, type });
      });

      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });

      registry.register('op-1', 'seed', 'Seed Contact', promise, new AbortController());

      resolve();
      await promise;
      // Allow microtask to complete the .then() handler
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      const op = registry.get('op-1');
      expect(op?.status).toBe('completed');
      expect(op?.progressPercent).toBe(100);
      expect(op?.completedAt).toBeGreaterThan(0);

      expect(events).toEqual([
        { id: 'op-1', type: 'started' },
        { id: 'op-1', type: 'completed' },
      ]);
    });
  });

  describe('promise rejection triggers markFailed', () => {
    it('should mark operation as failed and emit event on promise reject', async () => {
      const events: { id: string; type: OperationEventType }[] = [];
      registry.onEvent((id, type) => {
        events.push({ id, type });
      });

      let reject!: (err: Error) => void;
      const promise = new Promise<void>((_r, rej) => {
        reject = rej;
      });

      registry.register('op-1', 'clone', 'Clone Account', promise, new AbortController());

      reject(new Error('SOQL limit exceeded'));
      try {
        await promise;
      } catch {
        // expected
      }
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      const op = registry.get('op-1');
      expect(op?.status).toBe('failed');
      expect(op?.completedAt).toBeGreaterThan(0);
      expect(op?.resultSummary).toBe('SOQL limit exceeded');

      expect(events).toEqual([
        { id: 'op-1', type: 'started' },
        { id: 'op-1', type: 'failed' },
      ]);
    });
  });

  describe('promise resolving with a failure-status result', () => {
    it('should mark the operation as failed (not completed)', async () => {
      const events: { id: string; type: OperationEventType }[] = [];
      registry.onEvent((id, type) => {
        events.push({ id, type });
      });

      let resolve!: (value: unknown) => void;
      // executeSync resolves with status:'failure' instead of rejecting, so
      // scheduled runs persist lastResult='failure'.
      const promise = new Promise<unknown>((r) => {
        resolve = r;
      });

      registry.register('op-1', 'sync', 'Sync Account', promise, new AbortController());

      resolve({ status: 'failure', totalProcessed: 0, totalFailed: 0 });
      await promise;
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      const op = registry.get('op-1');
      expect(op?.status).toBe('failed');
      expect(events).toEqual([
        { id: 'op-1', type: 'started' },
        { id: 'op-1', type: 'failed' },
      ]);
    });

    it.each([
      ['partial', 'completed', undefined],
      ['failure', 'failed', 'the disk is full'],
    ])(
      'lets the promise of a run that stopped by itself end it, %s, with why',
      async (status, ended, summary) => {
        const events: Array<{ type: string; why: string | undefined }> = [];
        registry.onEvent((_id, type, op) => events.push({ type, why: op.stoppedFor }));
        const abort = new AbortController();
        registry.register('op-1', 'sync', 'Sync Account', Promise.resolve({ status }), abort);

        registry.stoppedItself('op-1', 'the disk is full');
        await new Promise<void>((r) => {
          setTimeout(r, 0);
        });

        // Neither an event of its own nor an abort: nobody cancelled it.
        expect(events.map((event) => event.type)).toEqual(['started', ended]);
        expect(events.at(-1)?.why).toBe('the disk is full');
        expect(registry.get('op-1')).toMatchObject({ status: ended });
        expect(registry.get('op-1')?.resultSummary).toBe(summary);
        expect(abort.signal.aborted).toBe(false);
      },
    );

    it('should still mark successful results (status !== failure) as completed', async () => {
      let resolve!: (value: unknown) => void;
      const promise = new Promise<unknown>((r) => {
        resolve = r;
      });

      registry.register('op-1', 'sync', 'Sync Account', promise, new AbortController());

      resolve({ status: 'success', totalProcessed: 10 });
      await promise;
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      expect(registry.get('op-1')?.status).toBe('completed');
    });
  });

  describe('abort', () => {
    it('should call abortController.abort() and emit aborted event', () => {
      const listener = vi.fn();
      registry.onEvent(listener);

      const abortController = new AbortController();
      const abortSpy = vi.spyOn(abortController, 'abort');
      const promise = new Promise<void>(() => {
        // never resolves
      });

      registry.register('op-1', 'sync', 'Sync Lead', promise, abortController);
      listener.mockClear();

      registry.abort('op-1');

      expect(abortSpy).toHaveBeenCalledOnce();
      const op = registry.get('op-1');
      expect(op?.status).toBe('aborted');
      expect(op?.completedAt).toBeGreaterThan(0);

      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith('op-1', 'aborted', op);
    });

    it('should do nothing for a non-existent operation', () => {
      expect(() => registry.abort('nonexistent')).not.toThrow();
    });

    it('leaves a completed operation completed, with its end time, and emits nothing', async () => {
      const listener = vi.fn();
      registry.onEvent(listener);
      const abortController = new AbortController();

      registry.register('op-1', 'sync', 'Sync Lead', Promise.resolve(), abortController);
      await vi.waitFor(() => expect(registry.get('op-1')?.status).toBe('completed'));
      const completedAt = registry.get('op-1')?.completedAt;
      listener.mockClear();

      registry.abort('op-1');

      expect(registry.get('op-1')?.status).toBe('completed');
      expect(registry.get('op-1')?.completedAt).toBe(completedAt);
      expect(abortController.signal.aborted).toBe(false);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('a run held until it starts', () => {
    const never = (): Promise<void> => new Promise<void>(() => undefined);

    it('takes a cancel sent before the run is registered, which the run reads once it may start', () => {
      // execution:abort found no run while Production Guard asked, and the
      // run started once the question was answered.
      const pending = registry.holdUntilStart('op-1');

      expect(registry.cancelBeforeStart('op-1')).toBe(true);

      expect(pending.signal.aborted).toBe(true);
      // Nothing is listed: the run never started.
      expect(registry.has('op-1')).toBe(false);
    });

    it('takes no cancel for an id nothing holds, nor once the hold is let go', () => {
      const pending = registry.holdUntilStart('op-1');
      pending.release();

      expect(registry.cancelBeforeStart('op-1')).toBe(false);
      expect(registry.cancelBeforeStart('op-2')).toBe(false);
      expect(pending.signal.aborted).toBe(false);
    });

    it('lets go of the id once the run is registered under it: a cancel then goes to the run', () => {
      const pending = registry.holdUntilStart('op-1');
      const run = new AbortController();
      registry.register('op-1', 'sync', 'Sync', never(), run);

      expect(registry.cancelBeforeStart('op-1')).toBe(false);
      expect(pending.signal.aborted).toBe(false);
      // Released late, the hold leaves the run's registration as it is.
      pending.release();
      registry.abort('op-1');
      expect(run.signal.aborted).toBe(true);
    });

    it('does not let go of a later hold of the same id when an earlier one is released', () => {
      const first = registry.holdUntilStart('op-1');
      const second = registry.holdUntilStart('op-1');
      first.release();

      expect(registry.cancelBeforeStart('op-1')).toBe(true);
      expect(second.signal.aborted).toBe(true);
    });

    it('stops a run still waiting to start when the window goes', () => {
      const pending = registry.holdUntilStart('op-1');

      registry.dispose();

      expect(pending.signal.aborted).toBe(true);
      expect(registry.cancelBeforeStart('op-1')).toBe(false);
    });
  });

  describe('updateProgress', () => {
    it('should update percent and emit progress event', () => {
      const listener = vi.fn();
      registry.onEvent(listener);

      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'seed', 'Seed Account', promise, new AbortController());
      listener.mockClear();

      registry.updateProgress('op-1', 42, '4,200 records processed');

      const op = registry.get('op-1');
      expect(op?.progressPercent).toBe(42);
      expect(op?.resultSummary).toBe('4,200 records processed');

      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith('op-1', 'progress', op);
    });

    it('should do nothing for a non-existent operation', () => {
      expect(() => registry.updateProgress('nonexistent', 50)).not.toThrow();
    });

    it('should not overwrite resultSummary when summary is omitted', () => {
      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'seed', 'Seed', promise, new AbortController());
      registry.updateProgress('op-1', 50, 'halfway');
      registry.updateProgress('op-1', 75);

      expect(registry.get('op-1')?.resultSummary).toBe('halfway');
    });
  });

  describe('getActiveOperations', () => {
    it('should return all ops as ActiveOperation shape sorted by startedAt desc', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-03-28T10:00:00Z'));
        const p1 = new Promise<void>(() => {
          // never resolves
        });
        const p2 = new Promise<void>(() => {
          // never resolves
        });

        registry.register('op-1', 'sync', 'Sync Account', p1, new AbortController());
        vi.setSystemTime(new Date('2026-03-28T10:01:00Z'));
        registry.register('op-2', 'seed', 'Seed Contact', p2, new AbortController());

        const ops = registry.getActiveOperations();

        expect(ops).toHaveLength(2);
        // Newest first
        expect(ops[0].operationId).toBe('op-2');
        expect(ops[1].operationId).toBe('op-1');

        // Shape check: no abortController or notifiedNatively
        for (const op of ops) {
          expect(op).toHaveProperty('operationId');
          expect(op).toHaveProperty('module');
          expect(op).toHaveProperty('description');
          expect(op).toHaveProperty('status');
          expect(op).toHaveProperty('progressPercent');
          expect(op).toHaveProperty('startedAt');
          expect(op).not.toHaveProperty('abortController');
          expect(op).not.toHaveProperty('notifiedNatively');
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('getRunning', () => {
    it('should return only running operations', async () => {
      let resolve!: () => void;
      const p1 = new Promise<void>((r) => {
        resolve = r;
      });
      const p2 = new Promise<void>(() => {
        // never resolves
      });

      registry.register('op-1', 'sync', 'Sync', p1, new AbortController());
      registry.register('op-2', 'seed', 'Seed', p2, new AbortController());

      resolve();
      await p1;
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      const running = registry.getRunning();
      expect(running).toHaveLength(1);
      expect(running[0].operationId).toBe('op-2');
    });
  });

  describe('eviction of oldest completed', () => {
    it('should evict oldest completed when exceeding maxCompleted', async () => {
      // Register and complete 51 operations to trigger eviction
      const promises: Promise<void>[] = [];
      const resolvers: (() => void)[] = [];

      for (let i = 0; i < 51; i++) {
        let resolve!: () => void;
        const p = new Promise<void>((r) => {
          resolve = r;
        });
        promises.push(p);
        resolvers.push(resolve);
        registry.register(`op-${i}`, 'sync', `Op ${i}`, p, new AbortController());
      }

      // Complete all
      for (const resolve of resolvers) {
        resolve();
      }
      await Promise.all(promises);
      await new Promise<void>((r) => {
        setTimeout(r, 10);
      });

      const ops = registry.getActiveOperations();
      // Should have evicted oldest, max 50
      expect(ops.length).toBeLessThanOrEqual(50);
      // The first operation (op-0) should have been evicted
      expect(registry.has('op-0')).toBe(false);
    });
  });

  describe('markNotifiedNatively', () => {
    it('should set notifiedNatively flag', () => {
      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());

      registry.markNotifiedNatively('op-1');

      expect(registry.get('op-1')?.notifiedNatively).toBe(true);
    });

    it('should do nothing for a non-existent operation', () => {
      expect(() => registry.markNotifiedNatively('nonexistent')).not.toThrow();
    });
  });

  describe('onEvent', () => {
    it('should return an unsubscribe function', () => {
      const listener = vi.fn();
      const unsub = registry.onEvent(listener);

      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());
      expect(listener).toHaveBeenCalledOnce();

      unsub();

      registry.register('op-2', 'seed', 'Seed', promise, new AbortController());
      // Should not have been called again after unsubscribe
      expect(listener).toHaveBeenCalledOnce();
    });
  });

  describe('onSettled', () => {
    it('tells once the promise of an operation settles, completed, failed or aborted before it', async () => {
      // Aborted, an operation runs on to its next call: its run is over when
      // its promise settles, not when Cancel is pressed.
      const settled = vi.fn();
      registry.onSettled(settled);
      let finish: () => void = () => undefined;
      registry.register(
        'op-aborted',
        'seed',
        'Seed',
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
        new AbortController(),
      );
      registry.register('op-done', 'sync', 'Sync', Promise.resolve(), new AbortController());
      registry.register(
        'op-failed',
        'forge',
        'Forge',
        Promise.reject(new Error('refused')),
        new AbortController(),
      );

      registry.abort('op-aborted');
      await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(2));
      expect(settled.mock.calls.map(([id]) => id).sort()).toEqual(['op-done', 'op-failed']);

      finish();
      await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(3));
      expect(settled).toHaveBeenLastCalledWith('op-aborted');
    });

    it('returns a function that stops telling', async () => {
      const settled = vi.fn();
      registry.onSettled(settled)();
      registry.register('op-1', 'sync', 'Sync', Promise.resolve(), new AbortController());
      await vi.waitFor(() => expect(registry.get('op-1')?.status).toBe('completed'));
      await Promise.resolve();

      expect(settled).not.toHaveBeenCalled();
    });
  });

  describe('dispose', () => {
    it('should clear all operations and listeners', () => {
      const listener = vi.fn();
      registry.onEvent(listener);

      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());
      listener.mockClear();

      registry.dispose();

      expect(registry.has('op-1')).toBe(false);
      expect(registry.getActiveOperations()).toEqual([]);

      // Listener should not fire after dispose
      registry.register('op-2', 'seed', 'Seed', promise, new AbortController());
      expect(listener).not.toHaveBeenCalled();
    });

    it('aborts every running operation, and leaves finished ones alone', async () => {
      const running = new AbortController();
      const finished = new AbortController();
      registry.register('op-run', 'sync', 'Sync', new Promise<void>(() => undefined), running);
      registry.register('op-done', 'seed', 'Seed', Promise.resolve(), finished);
      await Promise.resolve();
      await Promise.resolve();
      expect(registry.get('op-done')?.status).toBe('completed');

      registry.dispose();

      expect(running.signal.aborted).toBe(true);
      expect(finished.signal.aborted).toBe(false);
    });

    it('emits no lifecycle event while aborting on dispose', () => {
      const listener = vi.fn();
      registry.onEvent(listener);
      registry.register(
        'op-1',
        'sync',
        'Sync',
        new Promise<void>(() => undefined),
        new AbortController(),
      );
      listener.mockClear();

      registry.dispose();

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('has and get', () => {
    it('should return true/operation for existing ops', () => {
      const promise = new Promise<void>(() => {
        // never resolves
      });
      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());

      expect(registry.has('op-1')).toBe(true);
      expect(registry.get('op-1')?.operationId).toBe('op-1');
    });

    it('should return false/undefined for non-existent ops', () => {
      expect(registry.has('nope')).toBe(false);
      expect(registry.get('nope')).toBeUndefined();
    });
  });

  describe('markFailed with non-Error values', () => {
    it('should handle string errors', async () => {
      let reject!: (err: unknown) => void;
      const promise = new Promise<void>((_r, rej) => {
        reject = rej;
      });

      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());

      reject('string error');
      try {
        await promise;
      } catch {
        // expected
      }
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      expect(registry.get('op-1')?.resultSummary).toBe('string error');
    });
  });

  describe('markCompleted ignores already-finished operations', () => {
    it('should not re-emit completed for an aborted operation', async () => {
      const events: OperationEventType[] = [];
      registry.onEvent((_id, type) => {
        events.push(type);
      });

      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });

      registry.register('op-1', 'sync', 'Sync', promise, new AbortController());
      registry.abort('op-1');

      // Now resolve the promise - markCompleted should be a no-op
      resolve();
      await promise;
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });

      expect(events).toEqual(['started', 'aborted']);
      expect(registry.get('op-1')?.status).toBe('aborted');
    });
  });
});
