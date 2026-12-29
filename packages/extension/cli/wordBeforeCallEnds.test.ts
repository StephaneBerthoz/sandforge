import { describe, expect, it, vi } from 'vitest';
import { wordBeforeCallEnds } from './wordBeforeCallEnds.js';

/** When the call went, by this machine's clock. */
const AT = '2026-10-14T08:00:05.000Z';
const CALL = { objectApiName: 'Contact', rows: 3, at: AT };

/** `minutes` after the call went. */
const after = (minutes: number, from = AT): Date => new Date(Date.parse(from) + minutes * 60_000);

/** The word given `minutes` after the call, the org's clock as this machine's unless told. */
const given = (minutes: number, over: Partial<Parameters<typeof wordBeforeCallEnds>[0]> = {}) =>
  wordBeforeCallEnds({
    calls: [CALL],
    serverTime: async () => after(minutes).toISOString(),
    now: () => after(minutes),
    ...over,
  });

describe('a call settled at the person’s word', () => {
  it('is refused while the org may still be running it, with the time to give the word again', async () => {
    // Accepted a minute after the run was killed, the call was named no more,
    // and the org wrote its three contacts after: the next run copied them again.
    expect(await given(4)).toEqual({
      code: 'CALL_UNDERWAY',
      message:
        `--accept-unread-call: the call of 3 Contact row(s) Contact@${AT} is not to settle yet: ` +
        'the org may still be running it, which Salesforce lets last ten minutes at most, and ' +
        'what it writes would come after this read: ask again from 2026-10-14T08:10:05Z, in ' +
        'about 6 minute(s). Nothing was deleted.',
      retryAt: '2026-10-14T08:10:05Z',
    });
  });

  it('is heard once the ten minutes are over', async () => {
    expect(await given(10)).toBeUndefined();
    expect(await given(24 * 60)).toBeUndefined();
  });

  it('waits for the last of the calls it names', async () => {
    const second = { objectApiName: 'Task', rows: 200, at: after(3).toISOString() };
    const refused = await given(11, { calls: [CALL, second] });
    expect(refused?.message).toContain('the call of 200 Task row(s)');
    expect(refused?.retryAt).toBe('2026-10-14T08:13:05Z');
  });

  it('counts them by the org’s clock, as it stood when the call went when the run’s file says', async () => {
    // This machine's clock was set six minutes on since: the org says seven have gone by.
    const serverTime = async (): Promise<string> => after(7).toISOString();
    const now = (): Date => after(13);
    const clock = [{ at: AT, ahead: 0 }];
    expect((await given(0, { serverTime, now, clock }))?.retryAt).toBe('2026-10-14T08:16:05Z');
  });

  it('is not heard within the hour when the org does not say its time, and is after it', async () => {
    const serverTime = async (): Promise<string> => {
      throw new Error('timed out');
    };
    await expect(given(30, { serverTime })).rejects.toThrow('timed out');
    await expect(given(30, { serverTime: async () => '' })).rejects.toThrow(
      'the org did not say its time',
    );
    expect(await given(61, { serverTime })).toBeUndefined();
  });

  it('asks the org nothing of a word that names no call', async () => {
    const serverTime = vi.fn(async () => after(1).toISOString());
    expect(await given(1, { calls: [], serverTime })).toBeUndefined();
    expect(serverTime).not.toHaveBeenCalled();
  });
});
