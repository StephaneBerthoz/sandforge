/** What React says of a part whose crash a boundary caught, the rest of the page still up. */
const CAUGHT = 'The above error occurred in';

/** The crashes heard as the tests of a file run. */
export interface CrashWatch {
  /** Called as a test ends: throws the crash React said meanwhile, if any. */
  ended: () => void;
  /** Gives the console back as it was. */
  stop: () => void;
}

/**
 * Listens to the console's errors from now on, to fail a test during which a part
 * crashed without the test meaning it.
 *
 * The boundary around a part catches its crash and the rest of the page goes
 * on: a test that looks at something else passes, and the crash is a few lines
 * among thousands. A test that means one silences `console.error`, which is
 * then never heard here.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */
export function watchCrashes(output: Pick<Console, 'error'>): CrashWatch {
  const said = output.error;
  let crashes: string[] = [];
  const hear = (...args: unknown[]): void => {
    const where = args.find((arg) => typeof arg === 'string' && arg.includes(CAUGHT));
    if (where !== undefined) {
      const error = args.find((arg) => arg instanceof Error);
      crashes.push(`${error ? `${error.name}: ${error.message}. ` : ''}${String(where)}`);
    }
    said(...args);
  };
  output.error = hear;
  return {
    ended: () => {
      const heard = crashes;
      crashes = [];
      if (heard.length === 0) return;
      throw new Error(
        `A part crashed as this test ran, which its boundary caught: ${heard.join(' ')} ` +
          'A test that means it silences console.error.',
      );
    },
    stop: () => {
      if (output.error === hear) output.error = said;
    },
  };
}
