import { configDefaults, defineConfig } from 'vitest/config';
import { englishCatalogue } from './vite.config.ts';
import { TimedSequencer } from '../../scripts/testParts.mjs';

/**
 * The tests a VM context cannot run, which keep the default pool. The first
 * two build the stylesheet with Tailwind, whose loader hooks into Node's own;
 * the third holds what the loader rejects with to be an `Error`, and an error
 * Vitest makes is one of another context there.
 */
const OUT_OF_A_VM_CONTEXT = [
  'src/styles/design-system.test.ts',
  'src/main.sidepanel.test.ts',
  'src/pages/Automation/stepRulesLoader.test.tsx',
];

/*
 * The suite runs at a clock other than UTC, a CI runner's own: an hour a page
 * cut from an ISO date, in UTC and unsaid, read there as the reader's. Set
 * before a worker starts, which takes it from here.
 */
process.env.TZ = 'Asia/Tokyo';

export default defineConfig({
  /* The loaders of the English namespaces resolve here as in the build. The
     tests start with the whole catalogue (no alias to the panel's), so a
     component rendered on its own has its English: what a page loads with
     it is held to what it renders by src/PanelRouter.english.test.ts. */
  plugins: [englishCatalogue()],
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    globals: true,
    environment: 'jsdom',
    /* Deals the files of a run in parts by the time they take. */
    sequence: { sequencer: TimedSequencer },
    /* Vitest 5 clears every mock's calls before each test by default, where
       Vitest 4 kept them: a test asserting what a module did as it was
       imported (the i18n boot restore) then read no call at all. */
    clearMocks: false,
    /* A page's test spends four fifths of its time loading what it imports and
       starting jsdom. `vmThreads` keeps both loaded in the worker and still
       gives each file a context of its own: a quarter of the suite took 28 s on
       a CI runner where the default pool took 196 (2026-12-22). */
    /* A worker keeps what each file leaves behind and is replaced past this
       limit. It is read here and nowhere else: given to the project `pages`,
       Vitest 5 took no notice of it, and the whole suite in one run filled the
       4 GB of its workers and ended on "Worker exited unexpectedly". */
    vmMemoryLimit: '1GB',
    projects: [
      {
        extends: true,
        test: {
          name: 'pages',
          pool: 'vmThreads',
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: [...configDefaults.exclude, ...OUT_OF_A_VM_CONTEXT],
        },
      },
      {
        extends: true,
        test: { name: 'tooling', include: OUT_OF_A_VM_CONTEXT },
      },
    ],
    /* See packages/extension/vitest.config.ts: a limit names a test that
       hangs, it does not time the machine. */
    testTimeout: 60_000,
    hookTimeout: 60_000,
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/index.ts',
        'src/main.tsx',
        // Test-only bridge doubles (e.g. i18n/testing/mockLocaleBridge.ts).
        'src/**/testing/**',
      ],
      // Anti-regression gate (2026-08): set ~5 pts under the measured baseline
      // (lines 87.7 / branches 85.4 / functions 77.9 — measured under vitest 3,
      // whose v8 provider ignores empty lines by default). Raise as coverage grows.
      thresholds: {
        statements: 85,
        branches: 80,
        functions: 72,
        lines: 85,
      },
    },
  },
});
