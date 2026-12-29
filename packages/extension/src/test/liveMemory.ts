import { runInNewContext } from 'node:vm';
import * as v8 from 'node:v8';

/**
 * What a test of a step's memory measures: what the process still holds, the
 * garbage collected first.
 *
 * Read without collecting, the heap counts as well what was let go and not
 * collected yet, as much of it as the machine left time for: a step that holds
 * 35 MB was read at 207 on a runner busy with the rest of the suite, and its
 * bound of 200 failed there and nowhere else.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

/** The heap, and the buffers outside it an index's arrays live in, once collected. */
export function heapMeter(): () => number {
  v8.setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  return () => {
    collect();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return heapUsed + arrayBuffers;
  };
}

/** How often what a run holds is read, in milliseconds: each reading collects the garbage. */
const SAMPLED_EVERY_MS = 100;

/** Run `run`, and say the most it held over what the process held before it, in bytes. */
export async function heldWhile<T>(run: () => Promise<T>): Promise<{ result: T; most: number }> {
  const heapNow = heapMeter();
  const before = heapNow();
  let most = before;
  const sample = (): void => {
    most = Math.max(most, heapNow());
  };
  const sampling = setInterval(sample, SAMPLED_EVERY_MS);
  try {
    const result = await run();
    sample();
    return { result, most: most - before };
  } finally {
    clearInterval(sampling);
  }
}
