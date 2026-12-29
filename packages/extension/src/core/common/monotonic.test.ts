import { afterEach, describe, expect, it, vi } from 'vitest';

/** The module itself: the tests' setup lets every wait be through at once. */
const real = (): Promise<typeof import('./monotonic.js')> => vi.importActual('./monotonic.js');

describe('monotonicNow', () => {
  it('goes on with the time that passes, whatever the machine’s clock is set to', async () => {
    const { monotonicNow } = await real();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-22T14:00:00.000Z') });
    const before = monotonicNow();
    vi.setSystemTime(Date.parse('2020-01-01T00:00:00.000Z'));

    expect(monotonicNow()).toBeGreaterThanOrEqual(before);
    expect(monotonicNow() - before).toBeLessThan(60_000);
  });
});

describe('pause', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits as long as it is told', async () => {
    const { pause } = await real();
    vi.useFakeTimers();
    let over = false;
    const waiting = pause(1_000).then(() => (over = true));

    await vi.advanceTimersByTimeAsync(999);
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(over).toBe(true);
  });

  it('ends as it is stopped, and does not begin once stopped', async () => {
    const { pause } = await real();
    vi.useFakeTimers();
    const controller = new AbortController();
    const waiting = pause(60_000, controller.signal);
    controller.abort();

    await waiting;
    await pause(60_000, controller.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
