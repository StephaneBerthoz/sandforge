import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * A clone whose target will not say what org it is, run as a CI step runs
 * it: in a process of its own, under tsx's loader, its streams read through
 * pipes. The tests of its `main` in this process replace `process.exit` with
 * a throw, which an error thrown out of `main` would meet the same way: only
 * a process of its own ends as the script's last lines end it. The clone went
 * on past the error `typeOrg` threw, and ended on "FATAL:" and its stack.
 *
 * The sf on the PATH is the test's own: it shows every alias as an org at a
 * port of this machine nothing listens on, so the first request the clone
 * sends, the read of the target's Organization record, is refused at once.
 * Its home and journals are the test's: nothing of the machine's is read.
 */

const EXTENSION = resolve(__dirname, '..');
/** Long enough for tsx to start the script on a loaded runner. */
const STARTS_WITHIN = 120_000;

/** What one run of the clone came to. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

let folder: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-clone-untyped-'));
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  mkdirSync(join(folder, 'home'));
  writeFileSync(
    join(bin, 'sf'),
    '#!/bin/sh\nprintf \'%s\\n\' \'{"status":0,"result":{"id":"00D000000000001AAA",' +
      '"instanceUrl":"https://127.0.0.1:9","username":"user@example.invalid",' +
      '"accessToken":"not-a-session"}}\'\n',
  );
  chmodSync(join(bin, 'sf'), 0o755);
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Run `sandforge-clone` with `args`, sf the test's own, in a process of its own. */
function clone(args: readonly string[]): Promise<Ran> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    // Windows spells it Path: one of either case is kept, or the child reads two.
    if (!/^path$/i.test(name)) env[name] = value;
  }
  const home = join(folder, 'home');
  Object.assign(env, {
    PATH: join(folder, 'bin'),
    HOME: home,
    USERPROFILE: home,
    SANDFORGE_JOURNAL_DIR: join(home, '.sandforge'),
  });
  return new Promise((done, failed) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(__dirname, 'sandforge-clone.ts'), ...args],
      { cwd: EXTENSION, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', failed);
    child.once('close', (code) => done({ code, stdout, stderr }));
  });
}

const LINE = [
  '--record',
  '001000000000001AAA',
  '--source',
  'SRC',
  '--target',
  'DEV',
  '--skip-preflight',
];

/** The refusal, the error's own words aside: what lifts it, and that nothing was written. */
const REFUSED =
  /^refused \(ORG_UNTYPED\): DEV did not answer \(request to https:\/\/127\.0\.0\.1:9\/.*ECONNREFUSED.*\), and sandforge clone writes to no org it cannot tell from a production one\. Run the command again once it answers\. Nothing was written\.$/m;

// The test's sf is a shell script, which Windows does not run.
describe.skipIf(process.platform === 'win32')(
  'a clone whose target will not say what org it is, in a process of its own',
  () => {
    it(
      'is refused on its line, its dry run as its real run, exit 1, no stack, its code in the answer under --json',
      async () => {
        // Each waits out the retries of its request: the two run side by side.
        const [dry, real] = await Promise.all([
          clone([...LINE, '--dry-run', '--json']),
          clone([...LINE, '--json']),
        ]);

        for (const ran of [dry, real]) {
          expect(ran.code, ran.stderr).toBe(1);
          expect(ran.stderr).toMatch(REFUSED);
          expect(ran.stderr).not.toMatch(/FATAL|\n\s+at /);
          const answer = JSON.parse(ran.stdout) as {
            tool: string;
            exitCode: number;
            refused: { code: string; message: string };
          };
          expect(answer.tool).toBe('sandforge-clone');
          expect(answer.exitCode).toBe(1);
          expect(answer.refused.code).toBe('ORG_UNTYPED');
          expect(`refused (ORG_UNTYPED): ${answer.refused.message}`).toMatch(REFUSED);
        }
      },
      STARTS_WITHIN,
    );
  },
);
