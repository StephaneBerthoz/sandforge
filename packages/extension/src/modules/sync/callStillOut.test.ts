import { describe, expect, it, vi } from 'vitest';

import { callStillOut } from './callStillOut.js';

/** When the call went, by this machine's clock. */
const AT = '2026-10-14T08:00:05.000Z';
const CALL = { objectApiName: 'Contact', rows: 3, at: AT };
const after = (minutes: number): Date => new Date(Date.parse(AT) + minutes * 60_000);

const read = (minutes: number, over: Partial<Parameters<typeof callStillOut>[0]> = {}) =>
  callStillOut({
    calls: [CALL],
    serverTime: async () => after(minutes).toISOString(),
    now: () => after(minutes),
    ...over,
  });

describe('callStillOut', () => {
  it('names the last call the org may still be running, and when it no longer can be', async () => {
    const later = { objectApiName: 'Task', rows: 200, at: after(3).toISOString() };

    expect(await read(4, { calls: [CALL, later] })).toEqual({
      call: later,
      leftMs: 9 * 60_000,
      retryAt: '2026-10-14T08:13:05Z',
    });
  });

  it('is undefined once none can be running, or none is named', async () => {
    expect(await read(10)).toBeUndefined();
    const serverTime = vi.fn(async () => '');
    expect(await read(1, { calls: [], serverTime })).toBeUndefined();
    expect(serverTime).not.toHaveBeenCalled();
  });

  it('counts by the org’s clock, as the run’s file read it when it did', async () => {
    const clock = [{ at: AT, ahead: 0 }];
    // This machine's clock was set six minutes on since.
    const out = await read(0, {
      serverTime: async () => after(7).toISOString(),
      now: () => after(13),
      clock,
    });
    expect(out?.leftMs).toBe(3 * 60_000);
  });

  it('throws while the org does not say its time, and takes the call for ended an hour after it', async () => {
    const serverTime = async (): Promise<string> => {
      throw new Error('timed out');
    };
    await expect(read(30, { serverTime })).rejects.toThrow('timed out');
    expect(await read(61, { serverTime })).toBeUndefined();
  });
});
