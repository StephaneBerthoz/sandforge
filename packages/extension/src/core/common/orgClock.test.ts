import { describe, expect, it, vi } from 'vitest';

import { monotonicNow } from './monotonic.js';
import { OrgClock, secondOf } from './orgClock.js';

const T0 = Date.parse('2026-10-22T14:00:00.400Z');

/** An org whose clock goes on with the time that passes, from T0, and counts who asks it. */
function org(from = T0): { serverTime(): Promise<string>; asked: number } {
  const began = monotonicNow();
  return {
    asked: 0,
    async serverTime() {
      this.asked++;
      return new Date(from + (monotonicNow() - began)).toISOString();
    },
  };
}

describe('OrgClock', () => {
  it('asks the org once, and follows its clock from there', async () => {
    const asked = org();
    const clock = new OrgClock(asked);
    const now = await clock.now();

    expect(now).toBeGreaterThanOrEqual(T0);
    expect(now).toBeLessThan(T0 + 1_000);
    await clock.now();
    await clock.aheadMs();
    expect(asked.asked).toBe(1);
  });

  it('never says later than the org, its answer an hour on the way', async () => {
    const { pause } = await import('./monotonic.js');
    const clock = new OrgClock({
      serverTime: async () => {
        await pause(3_600_000);
        return new Date(T0).toISOString();
      },
    });

    expect(await clock.at(monotonicNow())).toBeLessThan(T0 + 1_000);
  });

  it('says what it was at a moment gone by', async () => {
    const clock = new OrgClock(org());
    const before = monotonicNow();
    const { pause } = await import('./monotonic.js');
    await pause(5_000);
    const now = (await clock.now()) ?? Number.NaN;

    expect(now - ((await clock.at(before)) ?? Number.NaN)).toBeGreaterThanOrEqual(5_000);
  });

  it('says how far it is ahead of this machine’s, which a test sets', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 - 90_000 });
    const clock = new OrgClock({ serverTime: async () => new Date(T0).toISOString() });

    expect(await clock.aheadMs()).toBe(90_000);
  });

  it('waits for the second a date falls in to be over, and no longer', async () => {
    const clock = new OrgClock(org());

    expect(await clock.past(T0)).toBe(true);
    const now = (await clock.now()) ?? Number.NaN;
    expect(now).toBeGreaterThanOrEqual(secondOf(T0) + 1_000);
    expect(now).toBeLessThan(secondOf(T0) + 2_000);
    // Over already: nothing is waited for.
    const before = monotonicNow();
    expect(await clock.past(T0)).toBe(true);
    expect(monotonicNow() - before).toBeLessThan(500);
  });

  it('waits until the second under way is over, each time it is asked, or the first time alone', async () => {
    const clock = new OrgClock(org());

    await clock.pastNowOnce();
    const now = (await clock.now()) ?? Number.NaN;
    expect(now).toBeGreaterThanOrEqual(secondOf(T0) + 1_000);
    expect(now).toBeLessThan(secondOf(T0) + 2_000);
    await clock.pastNowOnce();
    expect((await clock.now()) ?? Number.NaN).toBeLessThan(now + 500);
    await clock.pastNow();
    expect(await clock.now()).toBeGreaterThanOrEqual(secondOf(now) + 1_000);
  });

  it('waits for nothing in an org that does not say its time', async () => {
    const clock = new OrgClock({});
    const before = monotonicNow();
    await clock.pastNow();
    await clock.pastNowOnce();
    expect(monotonicNow() - before).toBeLessThan(500);
  });

  it('asks again for a date far ahead, and does not wait for it when the org says so too', async () => {
    const asked = org();
    const clock = new OrgClock(asked);
    const before = monotonicNow();

    expect(await clock.past(T0 + 60_000)).toBe(false);
    expect(asked.asked).toBe(2);
    expect(monotonicNow() - before).toBeLessThan(500);
  });

  it('takes the org’s word when this machine measured no time while it slept', async () => {
    let from = T0;
    const clock = new OrgClock({ serverTime: async () => new Date(from).toISOString() });
    await clock.now();
    from = T0 + 60_000;

    expect(await clock.past(T0 + 55_000)).toBe(true);
  });

  it('is told by an org that does not say, or that says no date', async () => {
    const silent = new OrgClock({ serverTime: () => Promise.reject(new Error('SOAP disabled')) });
    const odd = new OrgClock({ serverTime: async () => 'now' });

    for (const clock of [silent, odd]) {
      expect(await clock.now()).toBeUndefined();
      expect(await clock.aheadMs()).toBe(0);
      expect(await clock.past(T0)).toBe(false);
    }
  });

  it('stops waiting as it is told to', async () => {
    const controller = new AbortController();
    controller.abort();

    expect(await new OrgClock(org()).past(T0, controller.signal)).toBe(false);
  });
});
