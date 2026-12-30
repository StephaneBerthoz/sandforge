/**
 * Tells that this machine was asleep: no timer runs meanwhile, and nothing in
 * Node says so once it wakes. A connection left open then is most often dead,
 * and what waits on it learns that minutes later, as its own limit passes.
 */

/** How often the clock is looked at. */
const EVERY_MS = 15_000;

/** How late a look has to be for the machine to have slept, and not only been busy. */
const LATE_MS = 45_000;

/**
 * Look at the clock until told to stop, and call `onWake` each time it moved on
 * by far more than the time between two looks.
 *
 * @param onWake - Given when the machine was last known awake, epoch milliseconds.
 * @param now - The clock.
 * @returns What stops looking.
 */
export function watchSleep(onWake: (awakeUntil: number) => void, now: () => number): () => void {
  let last = now();
  const timer = setInterval(() => {
    const [before, at] = [last, now()];
    last = at;
    if (at - before > EVERY_MS + LATE_MS) onWake(before);
  }, EVERY_MS);
  // Nothing is kept running for it.
  timer.unref?.();
  return () => clearInterval(timer);
}
