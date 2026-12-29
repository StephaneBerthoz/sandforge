import { describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { withRunFileStops } from '@sandforge/shared';
import { endedByItsFile, endStoppedRun, withTheWayOut } from './stoppedRunEnd.js';

/** A run under way, listed wherever a run is: the registry, Live Operations and Home. */
function underWay(): {
  end: (stop: Parameters<typeof endStoppedRun>[3]) => ReturnType<typeof endStoppedRun>;
  completed: () => unknown;
  registry: BackgroundOperationRegistry;
  signal: AbortSignal;
  live: () => { status?: string; error?: string; atEnd?: unknown };
} {
  const postToWebview = vi.fn();
  const deps = { broker: { postToWebview }, nextId: () => 'm-1' } as unknown as HandlerDeps;
  const registry = new BackgroundOperationRegistry();
  const controller = new AbortController();
  registry.register('run-1', 'seed', 'Seeding', new Promise(() => undefined), controller);
  const liveTracker = new LiveOperationTracker();
  liveTracker.register('run-1', 'seed', 'Seeding');
  return {
    end: (stop) => {
      const ended = endStoppedRun(deps, { registry, liveTracker }, 'run-1', stop);
      liveTracker.dispose();
      return ended;
    },
    completed: () =>
      postToWebview.mock.calls
        .map(([message]) => message as BaseMessage & { payload: { result: unknown } })
        .filter((message) => message.type === 'operation:completed')
        .map((message) => message.payload.result),
    registry,
    signal: controller.signal,
    live: () => {
      let seen: { status?: string; error?: string; atEnd?: unknown } = {};
      liveTracker.onChange(([run]) => {
        if (run) seen = { status: run.status, error: run.error, atEnd: run.atEnd };
      });
      return new Proxy({}, { get: (_t, key: 'status' | 'error' | 'atEnd') => seen[key] });
    },
  };
}

/** Why the runs below stopped, and what to do before the next one. */
const SAID =
  'The disk is full. Free some disk space, or restore the right to write in ' +
  "SandForge's storage folder, before you run it again.";

describe('withTheWayOut', () => {
  it('is read back by the page, which says what to do in its language', () => {
    expect(withRunFileStops(withTheWayOut('The disk is full.'), ({ kind }) => `[${kind}]`)).toBe(
      'The disk is full. [wayOut]',
    );
  });

  it('says after why a run stopped what to do before the next one', () => {
    expect(withTheWayOut('The disk is full.')).toBe(SAID);
  });
});

describe('endedByItsFile', () => {
  it('is partial once the run wrote, or sent a call whose answer never came back, and failed otherwise', () => {
    expect(endedByItsFile(true)).toBe('partial');
    expect(endedByItsFile(false, true)).toBe('partial');
    expect(endedByItsFile(false, false)).toBe('failure');
    // A host that keeps no run knows of no call that broke.
    expect(endedByItsFile(false, undefined)).toBe('failure');
  });
});

describe('endStoppedRun', () => {
  it('lists as cancelled a run the person cancelled, with what it wrote before', () => {
    const run = underWay();
    const live = run.live();

    expect(run.end({ why: undefined, wrote: true, counts: { totalRecords: 5 } })).toBe('cancelled');

    expect(run.completed()).toEqual([{ aborted: true, totalRecords: 5 }]);
    expect(run.registry.get('run-1')?.status).toBe('aborted');
    // Nothing for the notification of its end to say but the cancel.
    expect(run.registry.get('run-1')?.stoppedFor).toBeUndefined();
    expect(live.status).toBe('cancelled');
    expect(live.error).toBeUndefined();
  });

  it('lists as partial, with why, a run that stopped by itself once it wrote', () => {
    const run = underWay();
    const live = run.live();

    expect(run.end({ why: 'The disk is full.', wrote: true, counts: { totalRecords: 5 } })).toBe(
      'partial',
    );

    expect(run.completed()).toEqual([{ status: 'partial', totalRecords: 5 }]);
    // Its promise ends it in the registry, which nobody asked to abort it.
    expect(run.registry.get('run-1')?.status).toBe('running');
    expect(run.signal.aborted).toBe(false);
    // What the notification of its end says in place of "completed".
    expect(run.registry.get('run-1')?.stoppedFor).toBe(SAID);
    expect(live.status).toBe('partial');
    expect(live.error).toBe(SAID);
  });

  it('lists as failed, with why, a run that stopped by itself before it wrote', () => {
    const run = underWay();
    const live = run.live();

    expect(run.end({ why: 'The disk is full.', wrote: false })).toBe('failure');

    expect(run.completed()).toEqual([{ status: 'failure' }]);
    expect(run.registry.get('run-1')?.status).toBe('running');
    expect(run.registry.get('run-1')?.stoppedFor).toBe(SAID);
    expect(live.status).toBe('failed');
    expect(live.error).toBe(SAID);
  });

  it.each([
    { as: 'cancelled', stop: { why: undefined, wrote: true } },
    { as: 'partial', stop: { why: 'The disk is full.', wrote: true } },
    { as: 'failed', stop: { why: 'The disk is full.', wrote: false } },
  ])('says in Live Operations the records a run listed $as went through', ({ as, stop }) => {
    const run = underWay();
    const live = run.live();

    run.end({ ...stop, wentThrough: { records: 75, of: 150 } });

    expect(live.status).toBe(as);
    expect(live.atEnd).toEqual({ records: 75, of: 150 });
  });
});
