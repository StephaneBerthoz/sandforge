import { describe, it, expect, vi } from 'vitest';
import { ALONE_PROBES, RUN_SPLIT_CALLS } from '../../core/common/governorLimit.js';
import { SPLITTING_RENEWED_MS, sessionSplitting } from './sessionSplitting.js';

function setup(requestsLeft: () => Promise<number>) {
  let clock = 0;
  const log = vi.fn();
  const left = vi.fn(requestsLeft);
  return {
    current: sessionSplitting({ requestsLeft: left, log, now: () => clock }),
    advance: (ms: number) => {
      clock += ms;
    },
    left,
    log,
  };
}

describe('sessionSplitting', () => {
  it('hands every write of a day the same sizes and allowance, the requests read once', async () => {
    const { current, advance, left } = setup(async () => 1_000);
    const [first, beside] = await Promise.all([current(), current()]);
    advance(SPLITTING_RENEWED_MS - 1);
    expect(beside).toBe(first);
    expect(await current()).toBe(first);
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('has each write find out again whether an object left whole can be split, and keeps a size once found', async () => {
    const { current } = setup(async () => 1_000);
    const whole = { objectApiName: 'Lead', op: 'upsert' } as const;
    const cut = { objectApiName: 'Contact', op: 'upsert' } as const;
    const { sizes } = await current();
    sizes.firstRefusal(whole, 2);
    for (let n = 0; n < ALONE_PROBES; n++) sizes.probed(whole);
    sizes.keepWhole(whole);
    sizes.refusedAt(cut, 100);

    const next = (await current()).sizes;

    expect(next.isKeptWhole(whole)).toBe(false);
    expect(next.probes(whole)).toBe(0);
    expect(next.of(cut)).toBe(50);
  });

  it('allows half of what the target has left today, and the most a run allows itself at most', async () => {
    expect((await setup(async () => 1_000).current()).allowance.granted).toBe(500);
    expect((await setup(async () => 0).current()).allowance.granted).toBe(0);
    expect((await setup(async () => 90_000).current()).allowance.granted).toBe(RUN_SPLIT_CALLS);
  });

  it('reads the requests again a day after, and allows as much once more', async () => {
    const answers = [1_000, 400];
    const { current, advance, left } = setup(async () => answers.shift() ?? 0);
    const first = await current();
    advance(SPLITTING_RENEWED_MS);
    const second = await current();
    expect(second).not.toBe(first);
    expect(second.allowance.granted).toBe(200);
    expect(left).toHaveBeenCalledTimes(2);
  });

  it('keeps the most a run allows itself when the target does not say, and logs why', async () => {
    const { current, log } = setup(async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    });
    expect((await current()).allowance.granted).toBe(RUN_SPLIT_CALLS);
    expect(log.mock.calls.flat().join('\n')).toContain('INSUFFICIENT_ACCESS');
  });
});
