import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOLS } from './sandforge.js';

/*
 * Every script run as a CI step runs it: in a process of its own, under
 * tsx's loader, its stdout read through a pipe, with --json. The answer of a
 * failure is written as the process exits, which no test of a script's
 * `main` in this process reaches: their `process.exit` throws, and runs the
 * `finally` blocks the real exit skips.
 *
 * No sf is on the PATH, or one of the test's own that answers as sf does for
 * an alias it does not know, and the home is the test's: no org is reached,
 * and nothing of the machine's is read.
 */

const EXTENSION = resolve(__dirname, '..');
/** Long enough for tsx to start every script, three at a time, on a loaded Windows runner. */
const ALL_WITHIN = 900_000;
/** Long enough for tsx to start one script on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;
/** How many scripts run at once. */
const AT_ONCE = 3;

/** What one run of a script came to. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

let folder: string;
let home: string;
let noSf: string;
let fakeSf: string;
let closedSf: string;
let badUrlSf: string;

/** The environment of a run: no sf but the one `bin` holds, the test's home. */
function envOf(bin: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    // Windows spells it Path: one of either case is kept, or the child reads two.
    if (!/^path$/i.test(name)) env[name] = value;
  }
  return {
    ...env,
    PATH: bin,
    HOME: home,
    USERPROFILE: home,
    SANDFORGE_JOURNAL_DIR: join(home, '.sandforge'),
  };
}

/** Run `sandforge-<tool>` with `args`, its streams read through pipes. */
function run(tool: string, args: readonly string[], bin = noSf): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(__dirname, `sandforge-${tool}.ts`), ...args],
      { cwd: EXTENSION, env: envOf(bin), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', failed);
    child.once('close', (code) => done({ code, stdout, stderr }));
  });
}

/** Run each line, {@link AT_ONCE} at a time, in their order. */
async function runAll(
  lines: ReadonlyArray<{ tool: string; args: readonly string[] }>,
): Promise<Ran[]> {
  const ran: Ran[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < lines.length) {
      const at = next++;
      const line = lines[at];
      if (line !== undefined) ran[at] = await run(line.tool, line.args);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return ran;
}

const SCRIPTS = Object.keys(TOOLS);

/** The lines of the table: a flag no script reads, then --json alone. */
const LINES = [
  ...SCRIPTS.map((tool) => ({ tool, args: ['--json', '--no-such-flag'] })),
  ...SCRIPTS.map((tool) => ({ tool, args: ['--json'] })),
];

/**
 * The exit code each line ended on before its failure was answered on
 * stdout, which the answer leaves as it was: 2, a bad command line, but the
 * audit of no org, which lists what this machine kept, here nothing.
 */
const EXIT: Readonly<Record<string, number>> = { 'audit --json': 0 };

let table: Ran[] = [];

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-json-failure-'));
  home = join(folder, 'home');
  noSf = join(folder, 'no-sf');
  fakeSf = join(folder, 'fake-sf');
  closedSf = join(folder, 'closed-sf');
  badUrlSf = join(folder, 'bad-url-sf');
  for (const dir of [home, noSf, fakeSf, closedSf, badUrlSf]) mkdirSync(dir, { recursive: true });
  // What sf prints, exit 1, for an alias it does not know.
  writeFileSync(
    join(fakeSf, 'sf'),
    '#!/bin/sh\nprintf \'%s\\n\' \'{"status":1,"name":"NamedOrgNotFoundError",' +
      '"message":"No authorization information found for SRC."}\'\nexit 1\n',
  );
  chmodSync(join(fakeSf, 'sf'), 0o755);
  // An org sf shows at a port of this machine nothing listens on, or at no URL
  // at all: the first request fails, after its retries or at once, and the
  // script ends on that error and its stack.
  for (const [dir, instanceUrl] of [
    [closedSf, 'https://127.0.0.1:9'],
    [badUrlSf, 'not-a-url'],
  ] as const) {
    writeFileSync(
      join(dir, 'sf'),
      '#!/bin/sh\nprintf \'%s\\n\' \'{"status":0,"result":{"id":"00D000000000001AAA",' +
        `"instanceUrl":"${instanceUrl}","username":"user@example.invalid",` +
        '"accessToken":"not-a-session"}}\'\n',
    );
    chmodSync(join(dir, 'sf'), 0o755);
  }
  table = await runAll(LINES);
}, ALL_WITHIN);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe('every script run with --json', () => {
  it('is one of the seventeen sandforge runs', () => {
    expect(SCRIPTS).toHaveLength(17);
    for (const tool of SCRIPTS) {
      expect(existsSync(join(__dirname, `sandforge-${tool}.ts`)), tool).toBe(true);
    }
  });

  it.each(LINES.map((line, at) => [`${line.tool} ${line.args.join(' ')}`, line.tool, at] as const))(
    '%s answers JSON on stdout, its exit code as it was, a failure under its code and its words',
    (name, tool, at) => {
      const ran = table[at];
      expect(ran, name).toBeDefined();
      if (ran === undefined) return;
      expect(ran.code, `${name}\n${ran.stderr}`).toBe(EXIT[name] ?? 2);
      const answer = JSON.parse(ran.stdout) as {
        tool?: unknown;
        exitCode?: unknown;
        refused?: { code: string; message: string };
      };
      if (ran.code === 0) {
        expect(answer.tool).toBe(`sandforge-${tool}`);
        expect(answer.refused).toBeUndefined();
        return;
      }
      expect(answer).toEqual({
        tool: `sandforge-${tool}`,
        exitCode: ran.code,
        refused: { code: 'USAGE', message: expect.any(String) },
      });
      expect(ran.stderr).toContain(answer.refused?.message);
    },
  );
});

describe('a script that ends on a failure with --json', () => {
  it(
    'answers no second JSON once it answered its own',
    async () => {
      const ran = await run('env', ['validate', '--file', join(folder, 'missing.yaml'), '--json']);

      expect(ran.code).toBe(2);
      // One document: a second one after it would not parse. Its refusal
      // under `refused` too, the key every other script answers under.
      const answer = JSON.parse(ran.stdout) as Record<string, unknown>;
      expect(Object.keys(answer)).toEqual(['refusal', 'refused']);
      expect(answer.refusal).toMatchObject({ code: 'FILE_UNREAD' });
      expect(answer.refused).toEqual(answer.refusal);
    },
    STARTS_WITHIN,
  );

  it(
    'answers SF_MISSING where no sf is installed, exit 1 as before',
    async () => {
      const ran = await run('seed', [
        '--target',
        'DEV',
        '--template',
        'prebuilt-minimal-demo',
        '--dry-run',
        '--json',
      ]);

      expect(ran.code).toBe(1);
      expect(JSON.parse(ran.stdout)).toEqual({
        tool: 'sandforge-seed',
        exitCode: 1,
        refused: {
          code: 'SF_MISSING',
          message: expect.stringMatching(
            /^Salesforce CLI \(sf\) not found on PATH\..* Nothing was read from DEV\.$/,
          ),
        },
      });
    },
    STARTS_WITHIN,
  );

  it.skipIf(process.platform === 'win32')(
    'answers ORG_UNKNOWN for an alias sf does not know, exit 1 as before',
    async () => {
      const ran = await run(
        'clone',
        [
          '--record',
          '001000000000001AAA',
          '--source',
          'SRC',
          '--target',
          'DEV',
          '--dry-run',
          '--json',
        ],
        fakeSf,
      );

      expect(ran.code, ran.stderr).toBe(1);
      expect(JSON.parse(ran.stdout)).toEqual({
        tool: 'sandforge-clone',
        exitCode: 1,
        refused: {
          code: 'ORG_UNKNOWN',
          message: expect.stringMatching(/^sf does not know SRC: .* Nothing was read from SRC\.$/),
        },
      });
    },
    STARTS_WITHIN,
  );

  it.skipIf(process.platform === 'win32').each([
    [
      'clone',
      'its org at a closed port',
      [
        '--record',
        '001000000000001AAA',
        '--source',
        'SRC',
        '--target',
        'DEV',
        '--dry-run',
        '--json',
      ],
      // Its dry run types the target first, as its real run does: an org
      // that does not answer is one it cannot tell from a production one,
      // refused in the words Seed and Sync refuse theirs in, the error's own
      // within them, on its line and with no stack.
      'ORG_UNTYPED',
      /^DEV did not answer \(request to https:\/\/127\.0\.0\.1:9\/.*ECONNREFUSED.*\), and sandforge clone writes to no org it cannot tell from a production one\./,
      false,
    ],
    [
      'cleanup',
      'its org at no URL',
      ['--target', 'DEV', '--since', 'today', '--dry-run', '--json'],
      'FAILED',
      /^FATAL: TypeError: Only absolute URLs are supported$/,
      true,
    ],
  ] as const)(
    'answers the reason %s gave for a fault, %s, never a frame of its stack nor a path of this machine',
    async (tool, _org, args, code, reason, stack) => {
      const ran = await run(tool, args, tool === 'clone' ? closedSf : badUrlSf);

      expect(ran.code, ran.stderr).toBe(1);
      // The stack of a fault is there, on stderr, as before; a refusal says none.
      if (stack) expect(ran.stderr).toMatch(/\n\s+at /);
      else expect(ran.stderr).not.toMatch(/FATAL|\n\s+at /);
      const answer = JSON.parse(ran.stdout) as { refused: { code: string; message: string } };
      expect(answer.refused.code).toBe(code);
      expect(answer.refused.message).toMatch(reason);
      expect(answer.refused.message).not.toMatch(/^\s*at |node:internal|node_modules|file:\/\//);
    },
    STARTS_WITHIN,
  );
});
