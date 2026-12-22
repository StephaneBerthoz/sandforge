import { join } from 'node:path';
import { env } from 'node:process';
import { defineConfig } from '@vscode/test-cli';

/**
 * The smoke suite runs in a real VS Code, downloaded on first use.
 *
 * `--disable-extensions` keeps other extensions out of the run, so a failure
 * is this extension's. The workspace is empty on purpose: SandForge activates
 * on its own views and commands, not on a folder's contents.
 *
 * On a runner the editor is downloaded outside the checkout, where a user's is:
 * on Windows the extension host works from the folder of the editor itself, and
 * from one inside the checkout it found a repository above it, which it never
 * does at a user's. The CLI hands `cachePath` to `@vscode/test-electron` as it
 * is, though its own type does not list it.
 */
export default defineConfig({
  files: 'out-smoke/test/smoke/**/*.smoke.test.js',
  version: 'stable',
  ...(env.RUNNER_TEMP ? { cachePath: join(env.RUNNER_TEMP, 'vscode-test') } : {}),
  launchArgs: ['--disable-extensions', '--disable-gpu'],
  mocha: { ui: 'tdd', timeout: 60_000 },
});
