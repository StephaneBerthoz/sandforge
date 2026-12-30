import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paced } from '../src/test/runnerPace.js';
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
/**
 * How long a script has to answer and end: tsx starting it on a loaded
 * Windows runner, where the whole file took 46 s on 13/12. Past it the script
 * is killed and named with what it printed: one that hung the same day held
 * the hook its 15 minutes, every test of the file skipped, and named nothing.
 */
const ANSWERS_WITHIN = 90_000;
/**
 * How long the output of a script killed, or ended, stays open before the test
 * closes it: a process the script started may hold it after the script is gone.
 */
const CLOSES_WITHIN = 10_000;
/** Long enough for a test that runs one script: its bound, then what the test reads. */
const STARTS_WITHIN = paced(ANSWERS_WITHIN + CLOSES_WITHIN + 20_000);
/** How many scripts run at once. */
const AT_ONCE = 3;

/** What one run of a script came to. */
interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** The last `most` characters of a script's output, as a failure quotes it. */
function tailOf(output: string, most = 4_000): string {
  return JSON.stringify(output.length > most ? `…${output.slice(-most)}` : output);
}

let folder: string;
let home: string;
let noSf: string;
let fakeSf: string;
let silentSf: string;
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

/** The bounds of one run: how long it has to end, then how long its output has to close. */
interface Bounds {
  answers: number;
  closes: number;
}

/**
 * Run `node <args>` in the test's environment, its streams read through
 * pipes. A run still going past `bounds.answers` is killed; one whose output
 * is still open `bounds.closes` later is closed by the test. Either fails,
 * naming `name`, what befell it and what it printed.
 */
function runNode(
  name: string,
  args: readonly string[],
  bin: string,
  bounds: Bounds = { answers: ANSWERS_WITHIN, closes: CLOSES_WITHIN },
): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [...args], {
      cwd: EXTENSION,
      env: envOf(bin),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let ended: string | undefined;
    let late: string | undefined;
    let closing: NodeJS.Timeout | undefined;
    const named = (what: string): Error =>
      new Error(`${name} ${what}. Its stdout: ${tailOf(stdout)}. Its stderr: ${tailOf(stderr)}.`);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('exit', (code, signal) => (ended = signal ?? `exit ${code}`));
    const killing = setTimeout(() => {
      if (ended === undefined) {
        late = `gave no answer within ${bounds.answers / 1000} s, and was killed`;
        child.kill('SIGKILL');
      } else {
        late =
          `ended (${ended}), but its output was still open ${bounds.answers / 1000} s after it ` +
          'started: a process it started holds it';
      }
      closing = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        failed(
          named(`${late}; its output still open ${bounds.closes / 1000} s on, closed by the test`),
        );
      }, bounds.closes);
    }, bounds.answers);
    child.once('error', (error) => {
      clearTimeout(killing);
      clearTimeout(closing);
      failed(error);
    });
    child.once('close', (code) => {
      clearTimeout(killing);
      clearTimeout(closing);
      if (late === undefined) done({ code, stdout, stderr });
      else failed(named(late));
    });
  });
}

/** Run `sandforge-<tool>` with `args` under tsx's loader, bounded as {@link runNode} says. */
function run(tool: string, args: readonly string[], bin = noSf): Promise<Ran> {
  return runNode(
    `sandforge-${tool} ${args.join(' ')}`,
    ['--import', 'tsx', join(__dirname, `sandforge-${tool}.ts`), ...args],
    bin,
  );
}

/**
 * Run each line, {@link AT_ONCE} at a time, in their order: a line that
 * failed to run is kept as its failure, which its own test says, and the
 * others go on.
 */
async function runAll(
  lines: ReadonlyArray<{ tool: string; args: readonly string[] }>,
  bin = noSf,
): Promise<Array<Ran | Error>> {
  const ran: Array<Ran | Error> = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < lines.length) {
      const at = next++;
      const line = lines[at];
      if (line === undefined) continue;
      ran[at] = await run(line.tool, line.args, bin).catch((error: unknown) =>
        error instanceof Error ? error : new Error(String(error)),
      );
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

/**
 * Long enough for every line to run, three at a time, each to its bound: the
 * hook ends once each script has answered or been named, never before.
 */
const ALL_WITHIN = Math.ceil(LINES.length / AT_ONCE) * (ANSWERS_WITHIN + CLOSES_WITHIN) + 60_000;

let table: Array<Ran | Error> = [];

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-json-failure-'));
  home = join(folder, 'home');
  noSf = join(folder, 'no-sf');
  fakeSf = join(folder, 'fake-sf');
  silentSf = join(folder, 'silent-sf');
  closedSf = join(folder, 'closed-sf');
  badUrlSf = join(folder, 'bad-url-sf');
  for (const dir of [home, noSf, fakeSf, silentSf, closedSf, badUrlSf]) {
    mkdirSync(dir, { recursive: true });
  }
  // What sf prints, exit 1, for an alias it does not know.
  writeFileSync(
    join(fakeSf, 'sf'),
    '#!/bin/sh\nprintf \'%s\\n\' \'{"status":1,"name":"NamedOrgNotFoundError",' +
      '"message":"No authorization information found for SRC."}\'\nexit 1\n',
  );
  chmodSync(join(fakeSf, 'sf'), 0o755);
  // An sf that ends well and says nothing, to a pipe or to a file.
  writeFileSync(join(silentSf, 'sf'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(silentSf, 'sf'), 0o755);
  // An org sf shows at a port of this machine nothing listens on, or at no URL
  // at all: the first request fails, after its retries or at once, and the
  // script ends on that error and its stack.
  for (const [dir, instanceUrl] of [
    [closedSf, 'https://127.0.0.1:9'],
    [badUrlSf, 'not-a-url'],
  ] as const) {
    writeFileSync(
      join(dir, 'sf'),
      // Two aliases are two orgs: SRC's id is not DEV's.
      '#!/bin/sh\ncase "$*" in *DEV*) n=2 ;; *) n=1 ;; esac\n' +
        'printf \'%s%s%s\\n\' \'{"status":0,"result":{"id":"00D00000000000\' "$n" \'AAA",' +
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
      if (ran instanceof Error) throw ran;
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

  it.skipIf(process.platform === 'win32')(
    'answers SF_SILENT for an sf that ends well and prints nothing, with no stack, where the clone ended on "Unexpected end of JSON input"',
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
        silentSf,
      );

      expect(ran.code, ran.stderr).toBe(1);
      expect(ran.stderr).not.toMatch(/FATAL|\n\s+at /);
      expect(JSON.parse(ran.stdout)).toEqual({
        tool: 'sandforge-clone',
        exitCode: 1,
        refused: {
          code: 'SF_SILENT',
          message: expect.stringMatching(
            /^"sf org display" ended without an error and printed nothing, to a pipe .* Run "sf org list --json" in a terminal: .* (?:The sf that ran is \[a local path\] and its|Its) "sf --version" printed nothing either\. .* Nothing was read from SRC\.$/,
          ),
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
      // refused in the words Seed and Sync refuse theirs in, what to do about
      // the network within them, on its line and with no stack.
      'ORG_UNTYPED',
      /^DEV was not reached, and sandforge clone writes to no org it cannot tell from a production one\. DEV could not be reached \(connect ECONNREFUSED\)\. Check the network .* Nothing was written\.$/,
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

describe.skipIf(process.platform === 'win32')(
  'a script whose org takes its session no longer',
  () => {
    const PAIR = ['--source', 'SRC', '--target', 'DEV'];
    /** A line of each script that opens a connection by its own alias, and the org it is refused for. */
    const OPENING: ReadonlyArray<{ tool: string; args: readonly string[]; org: string }> = [
      { tool: 'clone', args: ['--record', '001000000000001AAA', ...PAIR, '--dry-run'], org: 'SRC' },
      { tool: 'sync', args: [...PAIR, '--object', 'Account', '--dry-run'], org: 'SRC' },
      { tool: 'autopilot', args: [...PAIR, '--object', 'Account', '--dry-run'], org: 'SRC' },
      { tool: 'compare', args: [...PAIR, '--type', 'ApexClass'], org: 'SRC' },
      {
        tool: 'seed',
        args: ['--target', 'DEV', '--template', 'prebuilt-minimal-demo', '--dry-run'],
        org: 'DEV',
      },
      { tool: 'cleanup', args: ['--target', 'DEV', '--since', 'today', '--dry-run'], org: 'DEV' },
      { tool: 'backup', args: ['--org', 'DEV', '--object', 'Account'], org: 'DEV' },
      {
        tool: 'dataops',
        args: [
          ...['anonymize', '--org', 'DEV', '--object', 'Contact'],
          ...['--template', 'tpl-gdpr-standard', '--dry-run'],
        ],
        org: 'DEV',
      },
      { tool: 'monitor', args: ['--org', 'DEV', '--op', 'api-usage'], org: 'DEV' },
      { tool: 'users', args: ['plan', '--org', 'DEV', '--config', '<users>'], org: 'DEV' },
      { tool: 'empty', args: ['--target', 'DEV', '--objects', 'Contact', '--dry-run'], org: 'DEV' },
      { tool: 'checkpoint', args: ['take', '--org', 'DEV', '--name', 'baseline'], org: 'DEV' },
    ];
    /** Those that code any org they could not reach the same way, in the same words. */
    const NOT_CONNECTED = new Set(['empty', 'checkpoint']);

    let server: Server;
    let ended: Array<Ran | Error> = [];

    beforeAll(async () => {
      server = createServer((_request, response) => {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end('[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]');
      });
      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
      const instanceUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const bin = join(folder, 'expired-sf');
      mkdirSync(bin);
      // Exit 0 for a login that ended: the token sf had stored, and a warning.
      writeFileSync(
        join(bin, 'sf'),
        '#!/bin/sh\ncase "$*" in *DEV*) n=2 ;; *) n=1 ;; esac\ncase "$*" in\n*show-access-token*)\n' +
          'printf \'%s\\n\' \'{"status":0,"result":{"accessToken":"stored-token"},"warnings":' +
          '["Unable to refresh auth for org. Access token may be stale."]}\' ;;\n*)\n' +
          'printf \'%s%s%s\\n\' \'{"status":0,"result":{"id":"00D00000000000\' "$n" \'AAA",' +
          `"instanceUrl":"${instanceUrl}","username":"user@example.invalid",` +
          '"connectedStatus":"RefreshTokenAuthError"},"warnings":["unable to refresh auth for org"]}' +
          "' ;;\nesac\n",
      );
      chmodSync(join(bin, 'sf'), 0o755);
      const users = join(folder, 'users.json');
      writeFileSync(users, '{"users":[{"username":"qa@example.invalid","email":"keep"}]}');
      ended = await runAll(
        OPENING.map(({ tool, args }) => ({
          tool,
          args: [...args.map((word) => (word === '<users>' ? users : word)), '--json'],
        })),
        bin,
      );
    }, ALL_WITHIN);

    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });

    it.each(OPENING.map(({ tool, org }, at) => [tool, org, at] as const))(
      'sandforge %s names %s and the line that signs in to it again, with no stack',
      (tool, org, at) => {
        const ran = ended[at];
        if (ran === undefined || ran instanceof Error) throw ran ?? new Error(`${tool} never ran`);
        expect(ran.code, ran.stderr).toBe(1);
        expect(ran.stderr).not.toMatch(/FATAL|\n\s+at /);
        const { refused, refusal } = JSON.parse(ran.stdout) as Record<
          'refused' | 'refusal',
          { code: string; message: string } | undefined
        >;
        expect(refused ?? refusal).toEqual({
          code: NOT_CONNECTED.has(tool) ? 'NOT_CONNECTED' : 'SESSION_REFUSED',
          message: expect.stringMatching(
            new RegExp(
              `^${org} refused the session sf holds for it \\(INVALID_SESSION_ID: Session expired or ` +
                'invalid\\), and sf could not renew it \\(RefreshTokenAuthError\\)\\. Sign in to it ' +
                `again with "sf org login web --alias ${org}" `,
            ),
          ),
        });
      },
    );
  },
);

/**
 * A stand-in for sf, in `bin`, that knows two orgs, SRC and DEV, both at
 * `instanceUrl`, and gives each a session of its own: `token-SRC`, `token-DEV`.
 */
function aliasedSf(bin: string, instanceUrl: string): void {
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'sf'),
    '#!/bin/sh\ncase "$*" in *DEV*) n=2; org=DEV ;; *) n=1; org=SRC ;; esac\ncase "$*" in\n' +
      '*show-access-token*)\n' +
      'printf \'%s%s%s\\n\' \'{"status":0,"result":{"accessToken":"token-\' "$org" \'"}}\' ;;\n*)\n' +
      'printf \'%s%s%s\\n\' \'{"status":0,"result":{"id":"00D00000000000\' "$n" \'AAA",' +
      `"instanceUrl":"${instanceUrl}","username":"user@example.invalid",` +
      '"connectedStatus":"Connected"}}\' ;;\nesac\n',
  );
  chmodSync(join(bin, 'sf'), 0o755);
}

describe.skipIf(process.platform === 'win32')('a script whose session ends as it runs', () => {
  const PAIR = ['--source', 'SRC', '--target', 'DEV'];
  const CLONE = ['--record', '001000000000001AAA', ...PAIR, '--dry-run'];
  /**
   * Each script, the org that stops taking its session, and after how many
   * calls. Those of the panel's handlers are refused at their first one, over
   * a connection of the panel's: it said "Session expired or invalid", no
   * more. `empty` and `checkpoint` say on stderr, under a code of their own,
   * that the org was not reached.
   */
  const ENDING: ReadonlyArray<{
    tool: string;
    args: readonly string[];
    org: 'SRC' | 'DEV';
    takes: number;
    onStderr?: string;
  }> = [
    { tool: 'clone', args: CLONE, org: 'SRC', takes: 1 },
    {
      tool: 'cleanup',
      args: ['--target', 'DEV', '--since', 'today', '--dry-run'],
      org: 'DEV',
      takes: 1,
    },
    {
      tool: 'dataops',
      args: [
        ...['anonymize', '--org', 'DEV', '--object', 'Contact'],
        ...['--template', 'tpl-gdpr-standard', '--dry-run'],
      ],
      org: 'DEV',
      takes: 0,
    },
    { tool: 'backup', args: ['--org', 'DEV', '--object', 'Account'], org: 'DEV', takes: 0 },
    { tool: 'monitor', args: ['--org', 'DEV', '--op', 'api-usage'], org: 'DEV', takes: 0 },
    { tool: 'compare', args: [...PAIR, '--type', 'ApexClass'], org: 'SRC', takes: 0 },
    {
      tool: 'empty',
      args: ['--target', 'DEV', '--objects', 'Contact', '--dry-run'],
      org: 'DEV',
      takes: 0,
      onStderr: 'NOT_CONNECTED',
    },
    {
      tool: 'checkpoint',
      args: ['take', '--org', 'DEV', '--name', 'baseline'],
      org: 'DEV',
      takes: 0,
      onStderr: 'NOT_CONNECTED',
    },
  ];

  let server: Server;
  let bin: string;
  let calls: Record<string, number>;
  let ends: string;
  let taken: number;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const org = /token-(\w+)/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      calls[org] = (calls[org] ?? 0) + 1;
      const refused = org === ends && calls[org] > taken;
      response.writeHead(refused ? 401 : 200, { 'content-type': 'application/json' });
      response.end(
        refused
          ? '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]'
          : JSON.stringify({
              totalSize: 1,
              done: true,
              records: [
                {
                  Id: org === 'SRC' ? '00D000000000001AAA' : '00D000000000002AAA',
                  IsSandbox: true,
                  OrganizationType: 'Developer Edition',
                },
              ],
            }),
      );
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    bin = join(folder, 'ending-sf');
    aliasedSf(bin, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it.each(ENDING.map((each) => [each.tool, each.org, each] as const))(
    'sandforge %s ends on %s and the line that signs in to it, under the code of a refused session',
    async (tool, org, { args, takes, onStderr }) => {
      calls = {};
      ends = org;
      taken = takes;
      const ran = await run(tool, [...args, '--json'], bin);

      expect(ran.code, ran.stderr).toBe(1);
      const answer = JSON.parse(ran.stdout) as Record<
        'refused' | 'refusal',
        { code: string; message: string } | undefined
      >;
      const said = answer.refused ?? answer.refusal;
      expect(said?.code).toBe('SESSION_REFUSED');
      expect(said?.message).toMatch(
        new RegExp(
          `^${org} stopped taking the session this command was using: .* "sf org login web --alias ${org}`,
        ),
      );
      const last = ran.stderr.trimEnd().split('\n').at(-1);
      if (onStderr === undefined) expect(last).toBe(`refused (SESSION_REFUSED): ${said?.message}`);
      else expect(ran.stderr).toContain(`refused (${onStderr}): `);
    },
    STARTS_WITHIN,
  );

  it(
    'sandforge users answers under the code of a seed for an org it cannot tell from a production one, its session refused',
    async () => {
      const users = join(folder, 'ending-users.json');
      writeFileSync(users, '{"users":[{"username":"qa@example.invalid","email":"keep"}]}');
      ends = 'DEV';
      taken = 0;
      const refusedOf = async (tool: string, args: string[]) => {
        calls = {};
        const ran = await run(tool, [...args, '--json'], bin);
        expect(ran.code, ran.stderr).toBe(1);
        return (JSON.parse(ran.stdout) as { refused: { code: string; message: string } }).refused;
      };

      const answers = [
        await refusedOf('users', ['plan', '--org', 'DEV', '--config', users]),
        await refusedOf('seed', ['--target', 'DEV', '--template', 'prebuilt-minimal-demo']),
      ];

      for (const answer of answers) {
        expect(answer).toEqual({
          code: 'ORG_UNTYPED',
          message: expect.stringMatching(
            /^DEV refused the session sf gave for it .* "sf org login web --alias DEV/,
          ),
        });
      }
    },
    2 * STARTS_WITHIN,
  );
});

/** A field as the stand-in org below describes it. */
const describedField = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  label: name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

describe.skipIf(process.platform === 'win32')(
  'a sync whose session ends once it has written',
  () => {
    const REFUSED = '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]';
    const ROOM = { Max: 15_000, Remaining: 14_000 };

    let server: Server;
    let bin: string;
    /** The writes the target took, each as its object. */
    let created: string[];

    /** What the org of `token` answers a call: an account and a contact in SRC, nothing in DEV. */
    function answer(org: string, method: string, path: string, body: string): unknown {
      const url = new URL(path, 'http://127.0.0.1');
      const soql = url.searchParams.get('q') ?? '';
      const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
      if (method === 'POST') {
        const { records } = JSON.parse(body) as {
          records: Array<{ attributes: { type: string } }>;
        };
        created.push(...records.map(({ attributes }) => attributes.type));
        return records.map((_record, n) => ({
          id: `00${n + 1}000000000009AAA`,
          success: true,
          errors: [],
        }));
      }
      const described = /\/sobjects\/(\w+)\/describe/.exec(url.pathname)?.[1];
      if (described !== undefined) {
        return {
          name: described,
          createable: true,
          updateable: true,
          queryable: true,
          recordTypeInfos: [],
          childRelationships: [],
          fields: [
            describedField('Id', 'id', { createable: false, updateable: false }),
            describedField(described === 'Contact' ? 'LastName' : 'Name', 'string'),
          ],
        };
      }
      if (url.pathname.endsWith('/limits')) {
        const storage = { Max: 200, Remaining: 150 };
        return {
          DataStorageMB: storage,
          FileStorageMB: storage,
          DailyApiRequests: ROOM,
          SingleEmail: ROOM,
        };
      }
      if (soql.includes('FROM Organization')) {
        const Id = org === 'SRC' ? '00D000000000001AAA' : '00D000000000002AAA';
        return page([{ Id, IsSandbox: true, OrganizationType: 'Developer Edition' }]);
      }
      const of = /FROM (Account|Contact)\b/.exec(soql)?.[1];
      if (org !== 'SRC' || of === undefined) return page([]);
      if (/COUNT\(\)/i.test(soql)) return { totalSize: 1, done: true, records: [] };
      return page([
        of === 'Account'
          ? { attributes: { type: of }, Id: '001000000000001AAA', Name: 'Northwind' }
          : { attributes: { type: of }, Id: '003000000000001AAA', LastName: 'Martin' },
      ]);
    }

    beforeAll(async () => {
      created = [];
      server = createServer((request, response) => {
        const org = /token-(\w+)/.exec(request.headers.authorization ?? '')?.[1] ?? '';
        let body = '';
        request.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
        request.on('end', () => {
          // The clock of the org, which its SOAP API alone gives.
          if (request.url?.includes('/services/Soap/') === true) {
            response.writeHead(200, { 'content-type': 'text/xml' });
            response.end(
              '<e:Envelope><e:Body><getServerTimestampResponse><result><timestamp>' +
                `${new Date().toISOString()}</timestamp></result></getServerTimestampResponse>` +
                '</e:Body></e:Envelope>',
            );
            return;
          }
          // The source ends the session once the first object is written.
          const refused = org === 'SRC' && created.length > 0;
          response.writeHead(refused ? 401 : 200, { 'content-type': 'application/json' });
          response.end(
            refused
              ? REFUSED
              : JSON.stringify(answer(org, request.method ?? 'GET', request.url ?? '/', body)),
          );
        });
      });
      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
      bin = join(folder, 'writing-sf');
      aliasedSf(bin, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });

    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });

    it(
      'keeps the code of a failure, and names its run file, then the org and the line that signs in to it',
      async () => {
        const objects = ['--object', 'Account', '--object', 'Contact'];
        const ran = await run(
          'sync',
          ['--source', 'SRC', '--target', 'DEV', ...objects, '--json'],
          bin,
        );

        expect(created, ran.stderr).toEqual(['Account']);
        expect(ran.code, ran.stderr).toBe(1);
        expect(ran.stderr).toMatch(
          /the run stopped on an error; what it created is kept in \S+, and --remove \S+ deletes it/,
        );
        expect(ran.stderr).not.toContain('refused (');
        const { refused, ...answer } = JSON.parse(ran.stdout) as {
          refused: { code: string; message: string };
          created: { runFile: string };
        };
        // What it had written, object by object, under the keys of a run's own
        // summary, on stdout as on stderr: the answer named the reason alone,
        // and a pipeline had to open the run's file to learn a record was in.
        expect(answer).toMatchObject({
          tool: 'sandforge-sync',
          exitCode: 1,
          targetOrgId: '00D000000000002AAA',
          result: {
            status: 'failure',
            objectResults: [
              { objectApiName: 'Account', processed: 1, success: 1, failed: 0 },
              { objectApiName: 'Contact', success: 0, failed: 1 },
            ],
            totalSuccess: 1,
          },
          created: { objects: [{ objectApiName: 'Account', ids: ['001000000000009AAA'] }] },
        });
        expect(ran.stderr).toMatch(
          /^ {2}Account: 1 processed, 1 succeeded, 0 failed, 0 skipped\n {2}Contact: 0 processed, 0 succeeded, 1 failed, 0 skipped\nthe run stopped on an error/m,
        );
        expect(ran.stderr).toContain(`--remove ${answer.created.runFile} deletes it`);
        expect(refused.code).toBe('FAILED');
        expect(refused.message).toMatch(
          /^SRC stopped taking the session this command was using: .* "sf org login web --alias SRC/,
        );
        expect(refused.message).toContain('What this command had written by then stays written.');
        expect(ran.stderr.trimEnd().split('\n').at(-1)).toBe(refused.message);
      },
      STARTS_WITHIN,
    );
  },
);

describe('a script that gives no answer', () => {
  /**
   * Short bounds, past which the scripts below are bound to be, and long
   * enough for node to start them and let them print first: a starved runner
   * has held a worker more than 5 s (vitest.config.ts), and Windows is
   * paced three times slower.
   */
  const SHORT: Bounds = { answers: paced(15_000), closes: 1_000 };

  /** A script of the test's, written in its folder. */
  function script(name: string, text: string): string {
    const path = join(folder, name);
    writeFileSync(path, text);
    return path;
  }

  /** Whether process `pid` still runs. */
  function runs(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  it('is killed at its bound and named with what it printed, where it held the hook before', async () => {
    const hangs = script(
      'hangs.mjs',
      "process.stdout.write(`started ${process.pid}\\n`);\nprocess.stderr.write('waiting\\n');\n" +
        'setInterval(() => undefined, 1_000);\n',
    );

    const failure = await runNode('hangs.mjs --json', [hangs], noSf, SHORT).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    const pid = Number(/started (\d+)/.exec(message)?.[1]);
    expect(message).toBe(
      `hangs.mjs --json gave no answer within ${SHORT.answers / 1000} s, and was killed. ` +
        `Its stdout: ${JSON.stringify(`started ${pid}\n`)}. Its stderr: "waiting\\n".`,
    );
    expect(runs(pid)).toBe(false);
  });

  it('is named once the test closes its output, where it ended and a process it started held that output open', async () => {
    const holds = script(
      'holds.mjs',
      // Detached: on Windows, Node's documentation says, only a process
      // started so goes on running once the script that started it exits.
      // It lives past both bounds, and the test kills it once it is named.
      "import { spawn } from 'node:child_process';\n" +
        "const holder = spawn(process.execPath, ['-e', 'setTimeout(() => undefined, 60_000)'], {\n" +
        "  stdio: ['ignore', 'inherit', 'inherit'],\n" +
        '  detached: true,\n' +
        '  windowsHide: true,\n' +
        '});\n' +
        'process.stdout.write(`holder ${holder.pid}\\n`);\n' +
        'holder.unref();\n',
    );
    let holder: number | undefined;
    try {
      const failure = await runNode('holds.mjs', [holds], noSf, SHORT).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      const message = (failure as Error).message;
      holder = Number(/holder (\d+)/.exec(message)?.[1]);
      expect(message).toBe(
        `holds.mjs ended (exit 0), but its output was still open ${SHORT.answers / 1000} s ` +
          'after it started: a process it started holds it; its output still open ' +
          `${SHORT.closes / 1000} s on, closed by the test. ` +
          `Its stdout: ${JSON.stringify(`holder ${holder}\n`)}. Its stderr: "".`,
      );
    } finally {
      if (holder !== undefined && runs(holder)) process.kill(holder);
    }
  });
});
