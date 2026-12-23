import { describe, expect, it, vi } from 'vitest';
import { UPDATE_SENDS, UpdateResends, refusedForALock } from './UpdateResends.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('UpdateResends', () => {
  it('sends again only what is handed back, after a wait that grows, and stops once nothing is', async () => {
    const waits: number[] = [];
    const sent: string[][] = [];
    const resends = new UpdateResends(async (ms) => void waits.push(ms));

    await resends.send('Account', ['a', 'b', 'c'], UPDATE_SENDS, async (updates, again) => {
      sent.push([...updates]);
      again?.push(...updates.slice(1));
    });

    expect(sent).toEqual([['a', 'b', 'c'], ['b', 'c'], ['c']]);
    expect(waits).toHaveLength(2);
    // Two seconds, then four, up to half of each left to chance.
    expect(waits[0]).toBeGreaterThanOrEqual(1_000);
    expect(waits[0]).toBeLessThanOrEqual(2_000);
    expect(waits[1]).toBeGreaterThanOrEqual(2_000);
    expect(waits[1]).toBeLessThanOrEqual(4_000);
  });

  it('takes nothing back from the last send', async () => {
    const lasts: boolean[] = [];

    await new UpdateResends(async () => undefined).send(
      'Account',
      ['a'],
      3,
      async (updates, again) => {
        lasts.push(again === undefined);
        again?.push(...updates);
      },
    );

    expect(lasts).toEqual([false, false, true]);
  });

  it('sends updates once more at most, and waits for nothing, once the target is given up on', async () => {
    const waits: number[] = [];
    let calls = 0;
    const resends = new UpdateResends(
      async (ms) => void waits.push(ms),
      () => calls >= 2,
    );
    const unreached = async (updates: readonly string[], again: string[] | undefined) => {
      calls++;
      again?.push(...updates);
    };

    // Given up on as the second send ends: the third goes at once, the last.
    await resends.send('Account', ['a'], UPDATE_SENDS, unreached);
    expect([calls, waits.length]).toEqual([3, 1]);

    await resends.send('Account', ['b'], UPDATE_SENDS, unreached);
    expect([calls, waits.length]).toEqual([4, 1]);
  });

  it('sends nothing of no update', async () => {
    const send = vi.fn();
    await new UpdateResends().send('Account', [], UPDATE_SENDS, send);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('refusedForALock', () => {
  const refused = (...errors: string[]) => ({ id: '', success: false, errors });

  it('knows a lock by its code, and no refusal that is something else as well', () => {
    const lock = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    expect(refusedForALock(refused(lock))).toBe(true);
    expect(refusedForALock(refused(lock, 'REQUIRED_FIELD_MISSING: Name'))).toBe(false);
    expect(refusedForALock(refused())).toBe(false);
  });

  it('reads the codes the target gave with the errors when there is one for each', () => {
    const detail = { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'locked', fields: [] };
    expect(refusedForALock({ ...refused('locked'), errorDetails: [detail] })).toBe(true);
    expect(refusedForALock({ ...refused('locked', 'other'), errorDetails: [detail] })).toBe(false);
  });
});
