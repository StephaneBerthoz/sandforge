import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { afterAll, afterEach, beforeEach, vi } from 'vitest';
import { paced } from './runnerPace';

/**
 * Global test-isolation guard.
 *
 * `vi.useFakeTimers()` mutates worker-process globals, and vitest does not
 * restore them between test files that share a worker (singleThread,
 * isolate:false, or any non-default pool setup). A file that forgets to
 * restore poisons every later file in that worker: real `setTimeout` never
 * fires and `Date` stays frozen (root cause of the intermittent
 * `SeedOpsHandler.test.ts` "sends TimeoutError" failure, reproduced by
 * running TrendStorage/OrgInfoFetcher before SeedOpsHandler in one worker).
 *
 * Restoring real timers after every test makes that leak class impossible,
 * regardless of individual test files' hygiene. `vi.useRealTimers()` is a
 * no-op when timers are already real.
 */
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Wait guard.
 *
 * `vi.waitFor` and `vi.waitUntil` give up after one second unless they are told
 * otherwise. A runner busy with the rest of the suite can take that long over
 * what a test alone gets in a few milliseconds, and the test fails on the
 * machine's pace. Fifteen seconds is something that does not come, three times
 * that on Windows, as a test is given there; a wait that names its own bound
 * keeps it.
 */
const PATIENT = { timeout: paced(15_000) };
const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === 'number' ? options : { ...PATIENT, ...options });
vi.waitUntil = (callback, options) =>
  waitUntil(callback, typeof options === 'number' ? options : { ...PATIENT, ...options });

/**
 * Network guard.
 *
 * The suite is meant to be hermetic, and nothing enforced it: a concurrency
 * race in `AnthropicAdapter.getClient()` let one of two parallel calls escape
 * the `@anthropic-ai/sdk` module mock and issue a real POST to
 * api.anthropic.com — the test failed with a live 401 body, which reads as an
 * assertion bug rather than as "this test just called the internet".
 *
 * Any test that needs fetch stubs it (`vi.stubGlobal`, `vi.spyOn`) and that
 * still works: the stub simply replaces this guard. What no longer passes
 * silently is an *unstubbed* call leaving the machine.
 */
const blockedFetch = (input: unknown): never => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : ((input as { url?: string } | null)?.url ?? String(input));
  throw new Error(
    `Network access from a test: fetch(${url}). Tests must be hermetic — ` +
      `mock the module or stub globalThis.fetch.`,
  );
};

beforeEach(() => {
  vi.stubGlobal('fetch', blockedFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Clock guard.
 *
 * What writes over records waits, up to a second, for the second they were
 * last changed in to be over on the org's clock. No test waits for it: the
 * wait is through at once, and time reads as having gone on by as much.
 */
vi.mock('../core/common/monotonic.js', () => {
  let waited = 0;
  return {
    monotonicNow: () => performance.now() + waited,
    pause: (ms: number, signal?: AbortSignal): Promise<void> => {
      if (!signal?.aborted) waited += ms;
      return Promise.resolve();
    },
  };
});

/**
 * Home folder guard.
 *
 * A test gives a home folder by its variable, `HOME` or `USERPROFILE`, which
 * `os.homedir()` follows in a process. In a worker thread, where the mutation
 * run plays the suite, the environment is a copy and `homedir()` reads the one
 * of the process: the test read, or wrote in, the home folder of the machine.
 * There, `homedir()` is made to follow the copy, as it does in a process.
 */
if (!isMainThread) {
  const ofTheProcess = os.homedir;
  os.homedir = () =>
    process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || ofTheProcess();
  syncBuiltinESMExports();
}

/**
 * Journal guard.
 *
 * Every clone the command runs keeps its journal under the home directory
 * (`SANDFORGE_JOURNAL_DIR`, by default `~/.sandforge`). The suites that run
 * the command end to end would leave their journals in the developer's home:
 * each test file gets a directory of its own, removed once it is through.
 */
const journals = mkdtempSync(join(tmpdir(), 'sandforge-journals-'));
process.env['SANDFORGE_JOURNAL_DIR'] = journals;
// A run on a CI runner keeps no salt and no key there (`onCiRunner.ts`): the
// tests of those it keeps on a machine play as on one, wherever they run.
for (const name of ['CI', 'TF_BUILD', 'JENKINS_URL']) delete process.env[name];
// The leases of a run that mutes the target's automation are journaled in the
// home directory whatever `SANDFORGE_JOURNAL_DIR` says: kept here instead.
process.env['SANDFORGE_MUTE_LEASES_DIR'] = join(journals, 'mute-leases');

// What runs wrote to an org that its `/limits` has not counted yet is kept
// there too, by the org's id, and a storage gate takes it off what the org
// says for ten minutes: the runs of the tests before would be taken off the
// fake orgs of the next, which say what they say whatever was written. Each
// test starts with none; a test of two runs keeps what its first wrote.
beforeEach(() => {
  rmSync(join(journals, 'storage-written'), { recursive: true, force: true });
  rmSync(join(journals, 'moved-dates'), { recursive: true, force: true });
  // So are the calls a run left without an answer, which a rewind waits for.
  rmSync(join(journals, 'calls-out'), { recursive: true, force: true });
  // And the jobs a person said have ended.
  rmSync(join(journals, 'jobs-settled'), { recursive: true, force: true });
});

afterAll(() => {
  rmSync(journals, { recursive: true, force: true });
});
