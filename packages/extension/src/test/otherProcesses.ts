/**
 * Numbers for the processes a test makes up: a run another window writes, the
 * holder of a lock, a child the system never started.
 *
 * Written by hand, such a number is one day the number of the process that
 * plays the test: the run of another process was then read as this process's
 * own, and three tests of one file failed on that machine, that time.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

/** More numbers than any test needs, one of which this process may have. */
const NUMBERS = [4242, 5151, 6363];

/** Numbers of processes that are not the one numbered `own`: this one, by default. */
export function otherPids(own: number = process.pid): [number, number] {
  const [first, second] = NUMBERS.filter((pid) => pid !== own);
  return [first, second];
}

/**
 * The number of a process that is not this one, and of a second one. Nothing
 * says whether either runs: a test that asks gives its own answer (`isAlive`),
 * or takes `process.ppid`, which runs as long as the test does.
 */
export const [ANOTHER_PID, A_THIRD_PID] = otherPids();
