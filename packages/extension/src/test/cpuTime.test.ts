import { describe, expect, it } from 'vitest';
import { cpuCostOf, cpuTimer } from './cpuTime.js';

/** Work the processor for at least `ms` of its own time. */
function work(ms: number): void {
  const worked = cpuTimer();
  while (worked() < ms);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('cpuTimer', () => {
  it('counts what the process works, never what it waits', async () => {
    const waited = cpuTimer();
    const began = performance.now();
    // Longer than all else this process does meanwhile, which counts too.
    await wait(1_500);
    expect(performance.now() - began).toBeGreaterThan(1_400);
    expect(waited()).toBeLessThan(1_000);

    const worked = cpuTimer();
    work(60);
    expect(worked()).toBeGreaterThanOrEqual(60);
  });
});

describe('cpuCostOf', () => {
  it('says what a run took, all of it and the most of it in one go', async () => {
    const { result, worked, longest } = await cpuCostOf(async () => {
      for (let turn = 0; turn < 4; turn++) {
        work(100);
        await wait(10);
      }
      return 'done';
    });

    expect(result).toBe('done');
    expect(worked).toBeGreaterThanOrEqual(400);
    expect(longest).toBeGreaterThanOrEqual(100);
    expect(longest).toBeLessThan(worked);
  });
});
