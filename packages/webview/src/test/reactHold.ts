import { vi } from 'vitest';

/** How far React's clock is put back: a day, which a timer can still wait. */
const A_DAY_MS = 86_400_000;

/**
 * Make what React holds back wait a day instead of 300 ms, and answer how to
 * undo it.
 *
 * React keeps the content of a Suspense boundary back until 300 ms after it
 * showed the fallback, by its own clock. Called once that fallback is shown,
 * this puts the clock back by a day: a content that still comes was not held,
 * however long the machine took over it, and one that was held never comes. A
 * bound on the time it took says neither on a busy machine.
 */
export function holdForADay(): () => void {
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() - A_DAY_MS);
  return () => clock.mockRestore();
}
