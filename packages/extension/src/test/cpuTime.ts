/**
 * What a test of a step's cost bounds: the time the processor works for it.
 *
 * A clock counts as well the time the machine gives to others meanwhile. On a
 * runner busy with the rest of the suite, work of a few milliseconds was timed
 * at a quarter of a second, and a test that passes alone failed there.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

/** Count from now: each call of the answer says the milliseconds this process worked since. */
export function cpuTimer(): () => number {
  const from = process.cpuUsage();
  return () => {
    const { user, system } = process.cpuUsage(from);
    return (user + system) / 1_000;
  };
}

/** What a run took of the processor, in milliseconds. */
export interface CpuCost<T> {
  result: T;
  /** All of it. */
  worked: number;
  /** The most of it in one go, nothing else of the process answered meanwhile. */
  longest: number;
}

/** Run `run`, and say what it took of the processor, all of it and the most in one go. */
export async function cpuCostOf<T>(run: () => Promise<T>): Promise<CpuCost<T>> {
  const whole = cpuTimer();
  let turn = cpuTimer();
  let longest = 0;
  const beat = (): void => {
    longest = Math.max(longest, turn());
    turn = cpuTimer();
  };
  const beating = setInterval(beat, 5);
  try {
    const result = await run();
    beat();
    return { result, worked: whole(), longest };
  } finally {
    clearInterval(beating);
  }
}
