import { defineConfig, devices, type ReporterDescription } from '@playwright/test';

/**
 * Playwright E2E configuration for the SandForge webview.
 *
 * Only Chromium is configured since VSCode webviews use a Chromium-based shell.
 *
 * The server's port comes from `E2E_PORT` so that two checkouts can run the
 * suite at the same time. They could not before: both booted a server on 5173,
 * the second reused the first one's, and the first checkout's sources answered
 * the second checkout's assertions. `--strictPort` makes a collision an error
 * instead of a silent hop to the next free port, which would leave the server
 * and the tests looking at two different ones.
 *
 * The value is read once and checked here, where the run can still be stopped
 * with a sentence naming the variable. Handed straight to `Number`, a blank
 * `E2E_PORT` became port 0 — a random port, with the server reuse an empty
 * string is falsy enough to turn back on — and a typo became `--port NaN`,
 * which the dev server rejects without a word about where NaN came from. A
 * blank value is no port at all, which is what an unset variable means too.
 */
const requestedPort = process.env.E2E_PORT?.trim() || undefined;
if (requestedPort !== undefined && !/^\d+$/.test(requestedPort)) {
  throw new Error(`E2E_PORT must be a whole number, got "${process.env.E2E_PORT}"`);
}
const port = requestedPort === undefined ? 5173 : Number(requestedPort);
if (port < 1 || port > 65535) {
  throw new Error(`E2E_PORT must be a port between 1 and 65535, got "${requestedPort}"`);
}
const baseURL = `http://localhost:${port}`;

/**
 * What serves the panel: a bundle built once at the start of the run, or the
 * dev server when `E2E_DEV_SERVER=1`.
 *
 * The dev server transforms each module on its first request, and every test
 * loads the panel at least once: 665 to 683 requests and 1.2 to 1.6 s a load,
 * where the bundle built from the same config (vite.config.e2e.ts) answers in
 * 52 to 61 requests and 0.4 s. The build runs before the server answers, and
 * nothing it serves can change under a test, as an edit used to through the
 * dev server's reload. The dev server stays one variable away, to debug a
 * spec against the sources as they are edited. Any other value is refused, as
 * a mistyped port is.
 */
const devServerValue = process.env.E2E_DEV_SERVER?.trim() ?? '';
if (!['', '0', '1'].includes(devServerValue)) {
  throw new Error(
    `E2E_DEV_SERVER must be 1 (serve the sources from the dev server) or 0 (serve the built bundle), got "${process.env.E2E_DEV_SERVER}"`,
  );
}
const devServer = devServerValue === '1';
const viteConfig = '--config vite.config.e2e.ts';
const listen = `--port ${port} --strictPort`;
// Vite's own script, run by node: on a Windows runner (Node 24.23, 13/12/2026)
// npx resolved the bin pnpm links under packages/ and stopped at
// MODULE_NOT_FOUND, and pnpm exec refuses a node_modules that is a link.
const vite = 'node node_modules/vite/bin/vite.js';
const serve = devServer
  ? `${vite} ${viteConfig} ${listen}`
  : `${vite} build ${viteConfig} && ${vite} preview ${viteConfig} ${listen}`;

/**
 * Whether the run may use a server already listening on the port instead of
 * starting its own: on the dev server alone, outside CI, on the default port.
 *
 * A run that asked for its own port must own the server on it: reusing one
 * started by another checkout is the failure that port exists to end. An empty
 * E2E_PORT counts as unset here too, as it does for the port. A bundle run
 * never reuses one either. Playwright skips the command, build included, when
 * a server answers: a `vite preview` left over from an earlier run served that
 * run's bundle, and a dev server served the sources, under a report saying
 * "bundle". With nothing to reuse, a server on the port is an error, from
 * Playwright, or from `--strictPort` if it does not answer HTTP.
 */
const reuseServer = devServer && !process.env.CI && requestedPort === undefined;

/**
 * html for reading a failure, json for counting retries.
 *
 * A test that fails and then passes leaves a green run, and the html report is
 * an artifact nobody opens when the run is green — so a flake was recorded
 * nowhere. `stats.flaky` in the json report is what CI reads to annotate it.
 * The github reporter only has somewhere to write when it runs there.
 */
const reporter: ReporterDescription[] = [
  ['html', { open: 'never' }],
  ['json', { outputFile: 'test-results/results.json' }],
];
if (process.env.CI) reporter.push(['github']);

export default defineConfig({
  testDir: './e2e',
  // The dev server is warmed up before the tests: see the file.
  globalSetup: './e2e/global-setup.ts',
  // Read by the global setup, and written into each report, which then says
  // what its tests ran against: a dev server the run may have found already
  // up is whatever that server is, and the report says so.
  metadata: { e2eServer: devServer ? (reuseServer ? 'dev-or-reused' : 'dev') : 'bundle' },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Two in CI, as the local battery runs the suite. One was the value of the
  // first commit and was never measured; at 2 860 tests, a third of the suite
  // took a shard 40 to 58 minutes on it.
  workers: process.env.CI ? 2 : undefined,
  reporter,

  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: serve,
    url: baseURL,
    reuseExistingServer: reuseServer,
    // The build comes before the server: 2 s on a developer's machine, and
    // more on a runner that shares its cores.
    timeout: 120_000,
  },
});
