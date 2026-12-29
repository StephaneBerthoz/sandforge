import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paced } from '../src/test/runnerPace.js';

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
 * sends, the read of the target's Organization record, is refused at once;
 * or as an org that answers every request with a page of HTML, as one
 * deleted, refreshed or under maintenance does, which jsforce says in eight
 * lines. Its home and journals are the test's: nothing of the machine's is
 * read.
 */

const EXTENSION = resolve(__dirname, '..');
/** Long enough for tsx to start the script on a loaded runner. */
const STARTS_WITHIN = paced(120_000);

/** What one run of the clone came to. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

let folder: string;
/** The org that answers HTML. */
let html: Server;

/** A folder holding an sf that shows every alias as an org at `instanceUrl`. */
function sfShowing(name: string, instanceUrl: string): string {
  const bin = join(folder, name);
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'sf'),
    // `sf org display --target-org <alias> --json`: two aliases are two orgs.
    '#!/bin/sh\ncase "$*" in *DEV*) n=2 ;; *) n=1 ;; esac\n' +
      'printf \'%s%s%s\\n\' \'{"status":0,"result":{"id":"00D00000000000\' "$n" \'AAA",' +
      `"instanceUrl":"${instanceUrl}","username":"user@example.invalid",` +
      '"accessToken":"not-a-session"}}\'\n',
  );
  chmodSync(join(bin, 'sf'), 0o755);
  return bin;
}

let closedSf: string;
let htmlSf: string;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-clone-untyped-'));
  mkdirSync(join(folder, 'home'));
  closedSf = sfShowing('closed', 'https://127.0.0.1:9');
  html = createServer((_request, response) => {
    response.writeHead(404, { 'Content-Type': 'text/html' });
    response.end('<html><body>Not found</body></html>');
  });
  await new Promise<void>((done) => html.listen(0, '127.0.0.1', done));
  htmlSf = sfShowing('html', `http://127.0.0.1:${(html.address() as AddressInfo).port}`);
});

afterAll(async () => {
  await new Promise<void>((done) => html.close(() => done()));
  rmSync(folder, { recursive: true, force: true });
});

/** Run `sandforge-clone` with `args`, sf the test's own, in a process of its own. */
function clone(args: readonly string[], bin = closedSf): Promise<Ran> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    // Windows spells it Path: one of either case is kept, or the child reads two.
    if (!/^path$/i.test(name)) env[name] = value;
  }
  const home = join(folder, 'home');
  Object.assign(env, {
    PATH: bin,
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

/** The refusal of an org nothing answers for: what lifts it, and that nothing was written. */
const REFUSED =
  /^refused \(ORG_UNTYPED\): DEV was not reached, and sandforge clone writes to no org it cannot tell from a production one\. 127\.0\.0\.1:9 could not be reached \(connect ECONNREFUSED 127\.0\.0\.1:9\)\. Check the network of this machine, then try again\. .* Nothing was written\.$/m;

/** The refusal of an org that answered HTML, jsforce's eight lines said in one sentence. */
const HTML_REFUSED =
  /^refused \(ORG_UNTYPED\): DEV did not say what org it is \(HTTP 404 Not Found, with a web page where the API of Salesforce answers data\. Check that the org still exists, at this address\.\), and sandforge clone writes to no org it cannot tell from a production one\. Nothing was written\.$/;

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

        // A script read a dry run refused as a run: neither said which it was.
        for (const [ran, dryRun] of [
          [dry, true],
          [real, false],
        ] as const) {
          expect(JSON.parse(ran.stdout)).toMatchObject({ source: 'SRC', target: 'DEV', dryRun });
        }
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

    it(
      'is refused under ORG_UNTYPED on one line when the org answers a page of HTML, its status and what to do',
      async () => {
        const [dry, real] = await Promise.all([
          clone([...LINE, '--dry-run', '--json'], htmlSf),
          clone([...LINE, '--json'], htmlSf),
        ]);

        for (const ran of [dry, real]) {
          expect(ran.code, ran.stderr).toBe(1);
          // The refusal on one line: a reader of lines takes the last one for the reason.
          const said = ran.stderr.split('\n').filter((line) => line.startsWith('refused ('));
          expect(said).toEqual([expect.stringMatching(HTML_REFUSED)]);
          expect(ran.stderr).not.toMatch(/FATAL|\n\s+at /);
          const answer = JSON.parse(ran.stdout) as { refused: { code: string; message: string } };
          expect(answer.refused.code).toBe('ORG_UNTYPED');
          expect(`refused (ORG_UNTYPED): ${answer.refused.message}`).toMatch(HTML_REFUSED);
        }
      },
      STARTS_WITHIN,
    );
  },
);
