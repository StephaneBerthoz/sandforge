/**
 * Time as it passes on this machine, whatever its clock is set to meanwhile,
 * and a wait: what tells how far a clock read once has gone on since.
 *
 * Apart from the code that waits, so that the tests' setup can let the time
 * pass at once.
 */

/** Milliseconds since an origin of this process, which no change of the machine's clock moves. */
export function monotonicNow(): number {
  return performance.now();
}

/** Wait `ms`, or less when `signal` aborts meanwhile. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
