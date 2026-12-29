import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { TimedSequencer } from '../../scripts/testParts.mjs';

export default defineConfig({
  test: {
    /*
     * Paths below resolve from this directory, not from wherever the run
     * starts. Stryker starts vitest from the repository root with this file
     * as its config, and there `src/test/setup.ts` named nothing: every test
     * file failed to load and the mutation run found no test at all.
     */
    root: fileURLToPath(new URL('.', import.meta.url)),
    globals: true,
    environment: 'node',
    /* Deals the files of a run in parts by the time they take. */
    sequence: { sequencer: TimedSequencer },
    /* Vitest 5 clears every mock's calls before each test by default, where
       Vitest 4 kept them: a test asserting what a module did as it was
       imported (the i18n boot restore) then read no call at all. */
    clearMocks: false,
    include: ['src/**/*.test.ts', 'cli/**/*.test.ts', 'tools/**/*.test.ts'],
    /*
     * The smoke suite matches that glob but imports `vscode`, a module only the
     * extension host provides. Run by vitest it fails to load; it is compiled by
     * tsconfig.smoke.json and run by @vscode/test-cli instead.
     */
    exclude: [...configDefaults.exclude, 'src/test/smoke/**'],
    // Absolute for the same reason: tools that read this config without
    // applying `root` (knip resolves it from the repository) find the file too.
    setupFiles: [fileURLToPath(new URL('./src/test/setup.ts', import.meta.url))],
    /*
     * A test's limit names one that hangs; it does not time the machine. At
     * 15 s it did: a masking of 2,500 records that takes 2 s alone was timed at
     * 14 s beside the rest of its part on a shared runner, then failed there.
     * A minute is far past what the slowest test without a limit of its own
     * takes on a busy machine, and its set-up is given as long. Three times
     * that on Windows, whose runner reads and writes files slower
     * (src/test/runnerPace.ts).
     */
    testTimeout: process.platform === 'win32' ? 180_000 : 60_000,
    hookTimeout: process.platform === 'win32' ? 180_000 : 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      // The correlation gate is run apart from the coverage run (package.json).
      exclude: ['src/**/*.test.ts', 'src/**/index.ts', 'src/test/correlationGate.ts'],
      // Anti-regression gate, a couple of points under what is measured today:
      // statements 91.4 / branches 81.5 / functions 90.9 / lines 92.2. Those
      // numbers are on vitest 4's scale, which counts more branches than
      // vitest 3 did: the same tests measured 93.1 / 88.6 / 94.3 / 93.1 there,
      // so the branch floor moved down with the scale, not with the tests.
      // Raise as coverage grows.
      thresholds: {
        statements: 89,
        branches: 79,
        functions: 88,
        lines: 90,
      },
    },
  },
});
