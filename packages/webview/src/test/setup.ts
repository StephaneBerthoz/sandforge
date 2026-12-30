import { cleanup, configure, getConfig } from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, vi } from 'vitest';
import { watchCrashes } from './crashGuard';

/**
 * A part that crashes behind its boundary fails the test it crashed in, once
 * the page is taken down: the next test starts from an empty one.
 */
const crashes = watchCrashes(console);
afterEach(() => {
  cleanup();
  crashes.ended();
});

/**
 * A French sentence is expected here as a keyboard types it, with plain
 * spaces. The no-break ones the panel writes before a colon, a mark or a unit
 * have tests of their own (i18n/typography.test.ts).
 */
i18next.on('initialized', (options) => {
  options.postProcess = ['oneStop'];
});

/** How long what a test waits for is given, unless the wait names its own bound. */
const PATIENT = { timeout: 15_000 };

// `vi.waitFor` and `vi.waitUntil` give up after one second too.
const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === 'number' ? options : { ...PATIENT, ...options });
vi.waitUntil = (callback, options) =>
  waitUntil(callback, typeof options === 'number' ? options : { ...PATIENT, ...options });

const { asyncWrapper } = getConfig();
/** The real one, under a test's fake timers too. */
const nextTurn = globalThis.setImmediate;

configure({
  /*
   * A tab's panel is a chunk of its own, fetched the first time the tab is
   * drawn. Under the whole suite on a CI runner, with coverage, fetching one
   * went past the one second `findBy*` waits by default, and a test that passes
   * alone failed there. Fifteen seconds is something that does not come.
   */
  asyncUtilTimeout: PATIENT.timeout,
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
