import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SyncScheduleHandler } from './SyncScheduleHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage, SyncExecutionResult } from '@sandforge/shared';
import { inboundRequest } from '../../test/mockFactories.js';

/** Fixed reference instant for every test (a Friday). */
const FIXED_NOW_ISO = '2026-03-27T12:00:00.000Z';

/** Creates minimal mock deps backed by an in-memory JSON store. */
function createMockDeps(): HandlerDeps & {
  store: Map<string, string>;
  posted: Array<{ type: string; payload: unknown }>;
} {
  let idCounter = 0;
  const store = new Map<string, string>();
  const categories = new Map<string, string>();
  const posted: Array<{ type: string; payload: unknown }> = [];

  const deps = {
    log: vi.fn(),
    broker: {
      postToWebview: vi.fn((msg: { type: string; payload?: unknown }) => {
        posted.push({ type: msg.type, payload: msg.payload });
      }),
    } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => {
        const raw = store.get(key);
        return raw ? JSON.parse(raw) : undefined;
      }),
      set: vi.fn((key: string, value: unknown, category = 'general') => {
        store.set(key, JSON.stringify(value));
        categories.set(key, category);
      }),
      delete: vi.fn((key: string) => {
        const existed = store.has(key);
        store.delete(key);
        categories.delete(key);
        return existed;
      }),
      getKeysByPrefix: vi.fn((prefix: string) =>
        [...store.keys()].filter((k) => k.startsWith(prefix)),
      ),
      // The schedules are listed by category, as the real store lists them.
      getByCategory: vi.fn((category: string) =>
        Object.fromEntries(
          [...store]
            .filter(([key]) => categories.get(key) === category)
            .map(([key, raw]) => [key, JSON.parse(raw) as unknown]),
        ),
      ),
      has: vi.fn((key: string) => store.has(key)),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };

  return Object.assign(deps, { store, posted });
}

/** Schedule entry shape accepted by syncScheduleUpsertPayloadSchema. */
function validSchedule(id = 'sched-1'): Record<string, unknown> {
  return {
    id,
    name: 'Minutely sync',
    configId: 'cfg-1',
    cron: '* * * * *',
    timezone: 'UTC',
    enabled: true,
    maxRetries: 3,
    notifyOnComplete: false,
    notifyOnFailure: false,
    createdAt: '2026-03-20T00:00:00Z',
    updatedAt: '2026-03-20T00:00:00Z',
    version: 1,
  };
}

/** Seed the sync config the schedule points at (`sync:config:` prefix). */
function seedSyncConfig(deps: { store: Map<string, string> }, id = 'cfg-1'): void {
  deps.store.set(
    `sync:config:${id}`,
    JSON.stringify({ id, name: 'scheduled-config', objects: [] }),
  );
}

function upsertMessage(id = 'sched-1', overrides?: Record<string, unknown>): InboundRequest {
  return inboundRequest({
    id: `req-upsert-${id}`,
    type: 'sync:schedule:upsert',
    timestamp: Date.now(),
    payload: { schedule: { ...validSchedule(id), ...overrides } },
  } as BaseMessage);
}

function successResult(): SyncExecutionResult {
  return {
    configId: 'cfg-1',
    operationId: 'op-1',
    status: 'success',
    objectResults: [],
    totalProcessed: 10,
    totalSuccess: 10,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 1000,
    timestamp: new Date().toISOString(),
  };
}

/** Persisted schedule entry read straight from the mock store. */
function persistedSchedule(deps: { store: Map<string, string> }, id = 'sched-1') {
  const raw = deps.store.get(`schedule:sync:${id}`);
  return raw
    ? (JSON.parse(raw) as {
        lastRunAt?: string;
        lastResult?: string;
        nextRunAt?: string;
      })
    : undefined;
}

describe('SyncScheduleHandler', () => {
  let handler: SyncScheduleHandler;
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(FIXED_NOW_ISO));
    deps = createMockDeps();
    handler = new SyncScheduleHandler(deps);
  });

  afterEach(() => {
    handler.stopScheduler();
    vi.useRealTimers();
  });

  it('returns false for unhandled message types', async () => {
    const msg: InboundRequest = inboundRequest({
      id: '1',
      type: 'unknown:type',
      timestamp: Date.now(),
    });
    expect(await handler.handle(msg)).toBe(false);
  });

  it('upserts a schedule and lists it back', async () => {
    seedSyncConfig(deps);
    expect(await handler.handle(upsertMessage())).toBe(true);

    const upsertResp = deps.posted.find((m) => m.type === 'sync:schedule:upsert:response');
    expect(upsertResp).toBeDefined();
    const schedule = (upsertResp!.payload as { schedule: { nextRunAt?: string } }).schedule;
    expect(schedule.nextRunAt).toBeTruthy();

    await handler.handle(
      inboundRequest({
        id: 'req-list',
        type: 'sync:schedule:list',
        timestamp: Date.now(),
      }),
    );
    const listResp = deps.posted.find((m) => m.type === 'sync:schedule:list:response');
    expect(
      (listResp!.payload as { schedules: Array<{ id: string }> }).schedules.map((s) => s.id),
    ).toContain('sched-1');
  });

  it('lists a stored schedule whose next run cannot be read with the one computed again', async () => {
    // Listed as stored, the Sync tab failed to render its schedules on the
    // date, until the tick corrected it up to a minute later.
    const stored = { ...validSchedule(), cron: '0 9 * * 1', nextRunAt: 'not a date' };
    deps.store.set('schedule:sync:sched-1', JSON.stringify(stored));
    vi.mocked(deps.configStore.getByCategory).mockReturnValue({ 'schedule:sync:sched-1': stored });

    await handler.handle(
      inboundRequest({
        id: 'req-list-unreadable',
        type: 'sync:schedule:list',
        timestamp: Date.now(),
      }),
    );

    const listResp = deps.posted.find((m) => m.type === 'sync:schedule:list:response');
    // `0 9 * * 1` from Friday 2026-03-27 12:00: the Monday after.
    expect(
      (listResp!.payload as { schedules: Array<{ nextRunAt?: string }> }).schedules.map(
        (s) => s.nextRunAt,
      ),
    ).toEqual(['2026-03-30T09:00:00.000Z']);
    expect(persistedSchedule(deps)?.nextRunAt).toBe('2026-03-30T09:00:00.000Z');
  });

  it('rejects an invalid upsert payload on sync:schedule:error', async () => {
    const msg = inboundRequest({
      id: 'req-bad',
      type: 'sync:schedule:upsert',
      timestamp: Date.now(),
      payload: { schedule: { id: 'x' } },
    } as BaseMessage);
    await handler.handle(msg);
    expect(deps.posted.some((m) => m.type === 'sync:schedule:error')).toBe(true);
  });

  it('refuses a schedule on a configuration that was never saved, and stores nothing', async () => {
    // The picker is not the only sender: a panel built before configurations
    // could be saved still offers an id nothing ever stored, and a schedule on
    // it could only ever fail.
    expect(await handler.handle(upsertMessage('sched-1', { configId: 'cfg-default' }))).toBe(true);

    const error = deps.posted.find((m) => m.type === 'sync:schedule:error');
    expect(error).toBeDefined();
    const payload = error!.payload as { code?: string; message?: string };
    expect(payload.code).toBe('NOT_FOUND');
    expect(payload.message).toContain('cfg-default');
    expect(deps.posted.some((m) => m.type === 'sync:schedule:upsert:response')).toBe(false);

    await handler.handle(
      inboundRequest({ id: 'req-list', type: 'sync:schedule:list', timestamp: Date.now() }),
    );
    const listResp = deps.posted.find((m) => m.type === 'sync:schedule:list:response');
    expect((listResp!.payload as { schedules: unknown[] }).schedules).toHaveLength(0);
    expect(persistedSchedule(deps)).toBeUndefined();
  });

  it('refuses a schedule no date of the coming year matches, says why, and stores nothing', async () => {
    // Saved all the same, it was given a next run in 2054 and never ran.
    seedSyncConfig(deps);
    expect(await handler.handle(upsertMessage('sched-1', { cron: '0 0 31 2,4 *' }))).toBe(true);

    const error = deps.posted.find((m) => m.type === 'sync:schedule:error');
    const payload = error?.payload as { code?: string; message?: string } | undefined;
    expect(payload?.code).toBe('INVALID_SCHEDULE');
    expect(payload?.message).toMatch(/^The schedule was not saved\. No date in the coming year/);
    expect(payload?.message).toContain('31st of February or April');
    expect(deps.posted.some((m) => m.type === 'sync:schedule:upsert:response')).toBe(false);
    expect(persistedSchedule(deps)).toBeUndefined();
  });

  it("refuses a cron expression it cannot read, in the parser's words, and stores nothing", async () => {
    // Saved all the same, it was given no next run and never ran, without a word.
    seedSyncConfig(deps);
    await handler.handle(upsertMessage('sched-1', { cron: '0 0 30 2 *' }));

    const error = deps.posted.find((m) => m.type === 'sync:schedule:error');
    const payload = error?.payload as { code?: string; message?: string } | undefined;
    expect(payload?.code).toBe('INVALID_SCHEDULE');
    expect(payload?.message).toContain(
      'The schedule was not saved: SandForge cannot read the cron expression "0 0 30 2 *"',
    );
    expect(persistedSchedule(deps)).toBeUndefined();
  });

  it('refuses a weekly schedule with no day picked, and says what its expression lacks', async () => {
    seedSyncConfig(deps);
    await handler.handle(upsertMessage('sched-1', { cron: '0 9 * * ' }));

    const error = deps.posted.find((m) => m.type === 'sync:schedule:error');
    const payload = error?.payload as { code?: string; message?: string } | undefined;
    expect(payload?.code).toBe('INVALID_SCHEDULE');
    expect(payload?.message).toContain('a schedule takes five fields');
    expect(persistedSchedule(deps)).toBeUndefined();
  });

  it('executes a due schedule on the 60s tick once startScheduler is wired', async () => {
    seedSyncConfig(deps);
    await handler.handle(upsertMessage());

    const execute = vi.fn(async () => successResult());
    handler.startScheduler(execute);

    // cron '* * * * *' from 12:00:00Z -> nextRunAt 12:01:00Z; first tick at +60s.
    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ id: 'cfg-1' }));

    const persisted = persistedSchedule(deps);
    expect(persisted?.lastResult).toBe('success');
    expect(persisted?.lastRunAt).toBeTruthy();
  });

  it('leaves a due schedule another window claimed to that window', async () => {
    seedSyncConfig(deps);
    // The executor exists before the scheduler starts, built by the upsert.
    await handler.handle(upsertMessage());

    const execute = vi.fn(async () => successResult());
    const claim = vi.fn(() => false);
    handler.startScheduler(execute, { claim, prune: vi.fn() });

    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(claim).toHaveBeenCalledWith(expect.stringContaining('sched-1'));
    expect(execute).not.toHaveBeenCalled();
  });

  it('marks the schedule as failed when the execution bridge rejects', async () => {
    seedSyncConfig(deps);
    await handler.handle(upsertMessage());

    const execute = vi.fn(async (): Promise<SyncExecutionResult> => {
      throw new Error('sync engine exploded');
    });
    handler.startScheduler(execute);

    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(persistedSchedule(deps)?.lastResult).toBe('failure');
  });

  it('tells the panels a scheduled run failed, instead of only the output channel', async () => {
    // Nobody is watching Sync when a schedule fires. A failure written only to
    // the log left the schedule looking healthy until someone opened it.
    seedSyncConfig(deps);
    await handler.handle(upsertMessage('sched-1', { notifyOnFailure: true }));

    handler.startScheduler(async (): Promise<SyncExecutionResult> => {
      throw new Error('sync engine exploded');
    });

    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(0);

    const notifications = deps.posted.filter((p) => p.type === 'notification');
    expect(notifications).toHaveLength(1);
    const payload = notifications[0].payload as { level: string; message: string };
    expect(payload.level).toBe('error');
    expect(payload.message).toContain('sync engine exploded');
  });

  it('does not fire after stopScheduler', async () => {
    seedSyncConfig(deps);
    await handler.handle(upsertMessage());

    const execute = vi.fn(async () => successResult());
    handler.startScheduler(execute);
    handler.stopScheduler();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(execute).not.toHaveBeenCalled();
  });

  it('caps concurrent scheduled executions at sync.maxConcurrentOps', async () => {
    seedSyncConfig(deps);
    deps.services = {
      getSandforgeSetting: <T>(_key: string, _fallback: T): T => 1 as T,
    } as unknown as HandlerDeps['services'];
    // notifyOnFailure surfaces the skip reason through the notification-center log.
    await handler.handle(upsertMessage('sched-1', { notifyOnFailure: true }));
    await handler.handle(upsertMessage('sched-2', { notifyOnFailure: true }));

    // First execution never resolves -> stays in flight across the next tick.
    const execute = vi.fn(() => new Promise<SyncExecutionResult>(() => {}));
    handler.startScheduler(execute);

    // Tick 1 (12:01): sched-1 due, its execution starts and stays in flight.
    await vi.advanceTimersByTimeAsync(61_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);

    // Tick 2 (12:02): sched-1's start is still being made and is left alone;
    // sched-2 is due, and the in-flight cap (1) rejects it instead of stacking
    // a second run.
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(persistedSchedule(deps, 'sched-2')?.lastResult).toBe('failure');
    expect(persistedSchedule(deps, 'sched-1')?.lastResult).toBeUndefined();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('already in flight'));
  });
});
