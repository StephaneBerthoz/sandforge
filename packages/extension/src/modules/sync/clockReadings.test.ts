import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  aheadAt,
  CLOCK_READING_TIMEOUT_MS,
  clockOf,
  clockOff,
  keepOrgClock,
  readClock,
} from './clockReadings.js';

const NOW = Date.parse('2026-09-20T10:00:00.000Z');

describe('readClock', () => {
  it('reads how far the target stands ahead, halfway through the call', async () => {
    const now = vi
      .fn()
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(NOW + 1_000);

    expect(await readClock(async () => '2026-09-20T10:05:00.500Z', 'run', now)).toEqual({
      at: '2026-09-20T10:00:00.500Z',
      ahead: 5 * 60_000,
    });
  });

  it('is undefined of a target that refuses, or that answers no date', async () => {
    expect(
      await readClock(() => Promise.reject(new Error('INVALID_SESSION_ID')), 'run'),
    ).toBeUndefined();
    expect(await readClock(async () => '', 'run')).toBeUndefined();
  });

  describe('on a target that does not answer', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('gives up once its bound has passed', async () => {
      const read = readClock(() => new Promise(() => undefined), 'run');
      let answered = false;
      void read.then(() => {
        answered = true;
      });

      await vi.advanceTimersByTimeAsync(CLOCK_READING_TIMEOUT_MS - 1);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(read).resolves.toBeUndefined();
    });
  });
});

describe('clockOf', () => {
  it('asks the connection for the time of its org once, however often it is wanted', async () => {
    const getServerTimestamp = vi.fn(async () => ({ timestamp: '2026-09-20T10:05:00.000Z' }));
    const clock = clockOf({ soap: { getServerTimestamp } });

    await clock.pastNowOnce();
    await clock.pastNowOnce();

    expect(getServerTimestamp).toHaveBeenCalledOnce();
  });
});

describe('keepOrgClock', () => {
  it('tells the recorder how the target’s time is read, and asks nothing itself', async () => {
    // The clock stands still, or the time the machine takes would count as the target's.
    vi.setSystemTime(Date.now());
    const getServerTimestamp = vi.fn(async () => ({
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    }));
    const orgClock = vi.fn();

    keepOrgClock({ orgClock }, () => ({ soap: { getServerTimestamp } }), 'run');

    expect(getServerTimestamp).not.toHaveBeenCalled();
    const [read] = orgClock.mock.calls[0] as [() => ReturnType<typeof readClock>];
    const reading = await read();
    expect(reading?.ahead).toBe(-60_000);
  });

  it('reads nothing on a connection with no SOAP client, and takes no recorder or one that keeps none', async () => {
    const orgClock = vi.fn();
    keepOrgClock({ orgClock }, () => ({}) as never, 'run');
    const [read] = orgClock.mock.calls[0] as [() => ReturnType<typeof readClock>];
    await expect(read()).resolves.toBeUndefined();

    expect(() => {
      keepOrgClock(undefined, () => ({}) as never, 'run');
      keepOrgClock({}, () => ({}) as never, 'run');
    }).not.toThrow();
  });
});

describe('aheadAt', () => {
  const readings = [
    { at: '2026-09-20T10:00:00.000Z', ahead: 300_000 },
    { at: '2026-09-20T11:00:00.000Z', ahead: 0 },
  ];

  it('is the reading nearest to the date, before it or after it', () => {
    expect(aheadAt(readings, '2026-09-20T09:00:00.000Z')).toBe(300_000);
    expect(aheadAt(readings, '2026-09-20T10:29:00.000Z')).toBe(300_000);
    expect(aheadAt(readings, Date.parse('2026-09-20T10:31:00.000Z'))).toBe(0);
    expect(aheadAt(readings, '2026-09-21T00:00:00.000Z')).toBe(0);
  });

  it('is undefined without a reading, or of no date', () => {
    expect(aheadAt(undefined, NOW)).toBeUndefined();
    expect(aheadAt([], NOW)).toBeUndefined();
    expect(aheadAt(readings, 'soon')).toBeUndefined();
  });
});

describe('clockOff', () => {
  /** Written over ten seconds by this machine's clock, dated by a target a minute ahead. */
  const written = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:00:10.000Z' };
  const dated = { first: '2026-09-20T10:01:01.000Z', last: '2026-09-20T10:01:09.000Z' };

  it('holds where the target stood as it dated the records, two seconds either side', () => {
    expect(clockOff(60_000, dated, written)).toBe(0);
    expect(clockOff(57_000, dated, written)).toBe(0);
    expect(clockOff(63_000, dated, written)).toBe(0);
  });

  it('is how far it stands past that, set on or back since', () => {
    expect(clockOff(70_000, dated, written)).toBe(7_000);
    expect(clockOff(0, dated, written)).toBe(57_000);
  });

  it('is undefined of a run that dates no write, or records with no date', () => {
    expect(clockOff(0, dated, { first: undefined, last: written.last })).toBeUndefined();
    expect(clockOff(0, { first: 'soon', last: dated.last }, written)).toBeUndefined();
  });
});
