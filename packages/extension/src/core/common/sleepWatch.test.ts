import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchSleep } from './sleepWatch';

describe('watchSleep', () => {
  const START = Date.parse('2026-09-23T12:00:00.000Z');
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says once it wakes until when the machine was awake, and nothing of a machine that never slept', () => {
    const woke = vi.fn();
    watchSleep(woke, Date.now);
    vi.advanceTimersByTime(60 * 60_000);
    expect(woke).not.toHaveBeenCalled();

    // Asleep for twenty minutes, no timer having run.
    vi.setSystemTime(START + 80 * 60_000);
    vi.advanceTimersByTime(15_000);
    vi.advanceTimersByTime(60_000);

    expect(woke.mock.calls).toEqual([[START + 60 * 60_000]]);
  });

  it('takes a machine held busy for half a minute, or a clock set back, for one awake', () => {
    const woke = vi.fn();
    watchSleep(woke, Date.now);
    vi.setSystemTime(START + 30_000);
    vi.advanceTimersByTime(15_000);
    vi.setSystemTime(START - 60 * 60_000);
    vi.advanceTimersByTime(30_000);

    expect(woke).not.toHaveBeenCalled();
  });

  it('looks no more once stopped', () => {
    const woke = vi.fn();
    watchSleep(woke, Date.now)();
    vi.setSystemTime(START + 80 * 60_000);
    vi.advanceTimersByTime(60_000);

    expect(woke).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
