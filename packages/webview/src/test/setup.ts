import { configure, getConfig } from '@testing-library/react';

const { asyncWrapper } = getConfig();
/** The real one, under a test's fake timers too. */
const nextTurn = globalThis.setImmediate;

configure({
  /*
   * A tab's panel is a chunk of its own, fetched the first time the tab is
   * drawn. Under the whole suite on a CI runner, with coverage, fetching one
   * went past the one second `findBy*` waits by default, and a test that passes
   * alone failed there. Five seconds, well under a test's own fifteen.
   */
  asyncUtilTimeout: 5_000,
  /*
   * A part is drawn in a turn of React's scheduler once its code is in
   * (`PartSuspense`), and on a loaded runner its effects run in the next one:
   * `findBy*` answered between the two, before the part had asked the
   * extension for anything. It answers after that turn.
   */
  asyncWrapper: (run) =>
    asyncWrapper(async () => {
      const answer: unknown = await run();
      await new Promise<void>((resolve) => nextTurn(resolve));
      return answer;
    }),
});
