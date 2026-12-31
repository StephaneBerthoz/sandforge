import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLOCK_TAG,
  clockLine,
  clockOf,
  JournalClock,
  READ_AGAIN_AFTER_MS,
  targetClock,
} from './journalClock.js';

const NOW = Date.parse('2026-10-13T10:00:00.000Z');
const HOUR_MS = 3_600_000;

/** What reads a target an hour ahead of this machine, and how often it did. */
const anHourAhead = () =>
  vi.fn(async () => ({ at: new Date(Date.now()).toISOString(), ahead: HOUR_MS }));

describe('the line of a journal that keeps a reading of the clock', () => {
  it('is read back as it was kept', () => {
    const reading = { at: '2026-10-13T10:00:00.000Z', ahead: -HOUR_MS };

    expect(clockOf(clockLine(reading))).toEqual(reading);
  });

  it('says nothing when it was cut as it was written, or says no date or no gap', () => {
    const whole = clockLine({ at: '2026-10-13T10:00:00.000Z', ahead: 1 });

    expect(clockOf(whole.slice(0, -3))).toBeUndefined();
    expect(clockOf(JSON.stringify([CLOCK_TAG, 'soon', 1]))).toBeUndefined();
    expect(clockOf(JSON.stringify([CLOCK_TAG, '2026-10-13T10:00:00.000Z', null]))).toBeUndefined();
    expect(clockOf('["c","001000000000001AAA","001000000000901AAA","Account"]')).toBeUndefined();
  });

  it('names no time a reader takes for a write of the run', () => {
    // What dates the lines of a journal: `"at":"…"`, `"startedAt":"…"`, and a call's own.
    expect(clockLine({ at: '2026-10-13T10:00:00.000Z', ahead: 1 })).not.toMatch(
      /"(?:startedAt|at)":|^\["x"/,
    );
  });
});

describe('targetClock', () => {
  it('reads the target’s time against this machine’s', async () => {
    // The clock stands still, or the time the machine takes would count as the target's.
    vi.setSystemTime(Date.now());
    const orgTime = vi.fn(async () => new Date(Date.now() + HOUR_MS).toISOString());

    const read = await targetClock(orgTime, 'tgt', () => false)?.();

    expect(orgTime).toHaveBeenCalledWith('tgt');
    expect(read?.ahead).toBe(HOUR_MS);
  });

  it('asks nothing of a target that takes nothing more, and is none where nothing tells the time', async () => {
    const orgTime = vi.fn(async () => new Date().toISOString());

    expect(await targetClock(orgTime, 'tgt', () => true)?.()).toBeUndefined();
    expect(orgTime).not.toHaveBeenCalled();
    expect(targetClock(undefined, 'tgt', () => false)).toBeUndefined();
  });
});

describe('JournalClock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says how far ahead the target stood as the part first wrote, nothing before it wrote nor where the target did not say', async () => {
    let ahead = HOUR_MS;
    const clock = new JournalClock(
      async () => ({ at: new Date(NOW).toISOString(), ahead }),
      () => undefined,
    );
    expect(await clock.aheadAtFirst()).toBeUndefined();

    clock.wrote();
    ahead = 2 * HOUR_MS;
    vi.setSystemTime(NOW + READ_AGAIN_AFTER_MS);
    clock.wrote();

    expect(await clock.aheadAtFirst()).toBe(HOUR_MS);
    const unsaid = new JournalClock(
      async () => undefined,
      () => undefined,
    );
    unsaid.wrote();
    expect(await unsaid.aheadAtFirst()).toBeUndefined();
  });

  it('keeps a reading as the part first writes, one more past ten minutes, and one as it ends', async () => {
    const read = anHourAhead();
    const kept: string[] = [];
    const clock = new JournalClock(read, (line) => void kept.push(line));

    clock.wrote();
    clock.wrote();
    vi.setSystemTime(NOW + READ_AGAIN_AFTER_MS - 1);
    clock.wrote();
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + READ_AGAIN_AFTER_MS);
    clock.wrote();
    vi.setSystemTime(NOW + READ_AGAIN_AFTER_MS + 1_000);
    await clock.ended();

    expect(kept.map(clockOf)).toEqual(
      [0, READ_AGAIN_AFTER_MS, READ_AGAIN_AFTER_MS + 1_000].map((after) => ({
        at: new Date(NOW + after).toISOString(),
        ahead: HOUR_MS,
      })),
    );
  });

  it('keeps a reading as the part begins, before its first write, which asks for none', async () => {
    const read = anHourAhead();
    const kept: string[] = [];
    const clock = new JournalClock(read, (line) => void kept.push(line));

    clock.began();
    await vi.waitFor(() => expect(kept).toHaveLength(1));
    clock.wrote();

    expect(read).toHaveBeenCalledTimes(1);
    expect(clockOf(kept[0])).toEqual({ at: new Date(NOW).toISOString(), ahead: HOUR_MS });
    expect(await clock.aheadAtFirst()).toBe(HOUR_MS);
  });

  it('asks once more at the first write of a target that did not say its time as the part began', async () => {
    const said = [undefined, { at: new Date(NOW).toISOString(), ahead: HOUR_MS }];
    const read = vi.fn(async () => said.shift());
    const clock = new JournalClock(read, () => undefined);
    clock.began();
    await new Promise((resolve) => setImmediate(resolve));

    clock.wrote();
    clock.wrote();

    expect(read).toHaveBeenCalledTimes(2);
    expect(await clock.aheadAtFirst()).toBe(HOUR_MS);
  });

  it('asks nothing at the end of a part that wrote nothing', async () => {
    const read = anHourAhead();
    const clock = new JournalClock(read, () => undefined);

    clock.began();
    await clock.ended();

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps no line of a reading the target did not give', async () => {
    const kept: string[] = [];
    const clock = new JournalClock(
      async () => undefined,
      (line) => void kept.push(line),
    );

    clock.wrote();
    await clock.ended();

    expect(kept).toEqual([]);
  });

  it('says at the end of the part that the disk refused a line, and rejects nowhere else', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const clock = new JournalClock(anHourAhead(), () => {
        throw new Error('ENOSPC: no space left on device');
      });

      clock.wrote();
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
      await expect(clock.ended()).rejects.toThrow('ENOSPC');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
