import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../logger.js';
import { paced } from '../../test/runnerPace.js';
import { stubSf, type StubSf } from '../../test/stubSf.js';
import { refreshTokenViaCli } from './ConnectionHelper.js';
import { SfdxBridge } from './SfdxBridge.js';
import { SfNoAnswerError } from './SfNoAnswerError.js';
import { askSf, execAsync, resetSfReading, SF_READ_TIMEOUT_MS } from './sfRun.js';

/**
 * `sf` as a process of its own, started and read as the extension and the
 * command lines start it: one that answers, one whose pipe brings nothing,
 * one that says nothing at all, one that hangs, and none.
 */

const DISPLAY = ['org', 'display', '--target-org', 'dev', '--json'];
/** What a stub answers `sf org display` and `sf org auth show-access-token` with, as CLI 2.150 does. */
const ANSWERS = `
  const shown = { status: 0, result: {
    id: '00D000000000001AAA', username: 'user@example.com', connectedStatus: 'Connected',
    instanceUrl: 'https://example.my.salesforce.com', devHubId: 'hub@example.com', status: 'Active',
    accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view" } };
  const answer = line.startsWith('org auth')
    ? { status: 0, result: { accessToken: 'live-session-token' } }
    : shown;
`;
/** The pipe brings nothing, and the same command writes its answer to a file. */
const DEAF_PIPE = `${ANSWERS} if (!piped) print(answer);`;

describe('askSf', () => {
  let folder: string;
  let temp: string;
  let logged: string[];

  /** The `sf` this process finds from now on. */
  function sf(body: string): StubSf {
    const stub = stubSf(join(folder, 'bin'), body);
    vi.stubEnv('PATH', stub.path);
    return stub;
  }

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-sf-run-'));
    temp = mkdtempSync(join(folder, 'temp '));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
    logged = [];
    logger.init({ appendLine: (line) => logged.push(line) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('reads an answer from the pipe, in one run', async () => {
    const stub = sf(`${ANSWERS} print(answer);`);

    const answer = await askSf(DISPLAY);

    expect(JSON.parse(answer.stdout)).toMatchObject({ status: 0 });
    expect(answer.runs).toBe(1);
    expect(answer.failure).toBeUndefined();
    expect(stub.starts()).toEqual(['org display --target-org dev --json']);
  });

  it('reads the answer a pipe did not bring from a file, says so in the log, and leaves no file behind', async () => {
    const stub = sf(DEAF_PIPE);

    const answer = await askSf(DISPLAY);

    expect(JSON.parse(answer.stdout)).toMatchObject({
      result: { username: 'user@example.com' },
    });
    expect(answer.runs).toBe(2);
    expect(stub.starts()).toHaveLength(2);
    expect(logged.join('\n')).toContain('sf org display printed nothing on its pipe');
    expect(logged.join('\n')).not.toContain('user@example.com');
    expect(readdirSync(temp)).toEqual([]);
  });

  it('reads files from the start once a pipe brought nothing: the next question costs one run', async () => {
    const stub = sf(DEAF_PIPE);
    await askSf(DISPLAY);

    const next = await askSf(['org', 'auth', 'show-access-token', '-o', 'dev', '--json']);

    expect(JSON.parse(next.stdout)).toMatchObject({ result: { accessToken: expect.any(String) } });
    expect(next.runs).toBe(1);
    expect(stub.starts()).toHaveLength(3);
  });

  it('reads why sf failed from a file, when its pipe brought neither an answer nor a reason', async () => {
    sf(`
      if (!piped) print({ status: 1, name: 'NamedOrgNotFoundError', message: 'No authorization' });
      process.exitCode = 1;
    `);

    const answer = await askSf(DISPLAY);

    expect(JSON.parse(answer.stdout)).toMatchObject({ name: 'NamedOrgNotFoundError' });
    expect(answer.failure).toEqual({ message: 'sf org display ended with exit code 1', code: 1 });
  });

  it('gives a failure as it came when sf said why, without a second run', async () => {
    const stub = sf(`process.stderr.write('not a sf command'); process.exitCode = 2;`);

    const answer = await askSf(DISPLAY);

    expect(answer).toMatchObject({ stdout: '', stderr: 'not a sf command', runs: 1 });
    expect(answer.failure?.code).toBe(2);
    expect(stub.starts()).toHaveLength(1);
  });

  it('says which sf printed nothing twice, what its version is, and what to try', async () => {
    const stub = sf(`if (line === '--version') process.stdout.write('@salesforce/cli/2.0.0');`);

    const err = await askSf(DISPLAY).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(SfNoAnswerError);
    expect((err as SfNoAnswerError).why).toBe('silent');
    const { message } = err as Error;
    expect(message).toMatch(
      /^"sf org display" ended without an error and printed nothing, to a pipe \(\d+\.\d s\) or to a file \(\d+\.\d s\)\. Run "sf org list --json" in a terminal: if it prints nothing there either, install the Salesforce CLI again with "npm install -g @salesforce\/cli", then try again; if it answers there, /,
    );
    // Which sf it is comes last, its path apart from the words after it.
    expect(message).toMatch(
      / The sf that ran is \S.*sf(\.cmd)? and its "sf --version" says @salesforce\/cli\/2\.0\.0\.$/,
    );
    // Its words name no org and no user: the panel shows them.
    expect(message).not.toContain('dev');
    expect(stub.starts()).toHaveLength(3);
  });

  it.skipIf(process.platform === 'win32')(
    'counts the folders that hold an sf, where the reader compared a path --json hides',
    async () => {
      const first = sf('');
      const other = stubSf(join(folder, 'other'), '');
      // `which` and the shell of the stubs live there, and no sf does.
      const folders = [join(folder, 'bin'), '/usr/bin', '/bin'];
      vi.stubEnv('PATH', folders.join(delimiter));
      const alone = await askSf(DISPLAY).catch((e: unknown) => e);
      vi.stubEnv('PATH', [...folders, join(folder, 'other')].join(delimiter));
      const two = await askSf(DISPLAY).catch((e: unknown) => e);

      expect((alone as Error).message).toContain('if it answers there, report it as a bug, with');
      expect((two as Error).message).toContain(
        'if it answers there, the terminal may run another sf, as 2 folders of this PATH hold ' +
          'one: put the folder of the one that answers first, or remove the others, then try again.',
      );
      expect(first.starts()).toHaveLength(6);
      expect(other.starts()).toEqual([]);
    },
  );

  it('stops an sf that hangs at its limit', async () => {
    const stub = sf(`setTimeout(() => undefined, 60_000);`);

    const err = await askSf(DISPLAY, paced(1_000)).catch((e: unknown) => e);

    expect((err as SfNoAnswerError).why).toBe('timeout');
    expect((err as Error).message).toBe(
      `sf did not answer within ${paced(1)} s — check the Salesforce CLI`,
    );
    expect(stub.starts()).toHaveLength(1);
  });

  const asked: Array<[string, () => Promise<unknown>]> = [
    ['asked something', () => askSf(DISPLAY, paced(1_000))],
  ];
  // Elsewhere a shell is stopped at its limit, and the sf under it left to end.
  if (process.platform === 'win32') {
    asked.push(['asked its version', () => execAsync('sf --version', { timeout: paced(1_000) })]);
  }
  it.each(asked)('leaves nothing of an sf running that hung, %s', async (_asked, ask) => {
    const held = join(folder, 'pid');
    sf(`
      require('node:fs').writeFileSync(${JSON.stringify(held)}, String(process.pid));
      setTimeout(() => undefined, 60_000);
    `);

    await expect(ask()).rejects.toThrow();

    const pid = Number(readFileSync(held, 'utf8'));
    // Signal 0 stops nothing: it asks whether the process is there.
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), {
      timeout: paced(5_000),
    });
  });

  it('hears an sf out that gives up on a dead network after 32 s, where it was stopped at 30', async () => {
    const givenUp = join(folder, 'given-up');
    const stub = sf(`${ANSWERS}
      const { existsSync } = require('node:fs');
      const waiting = setInterval(() => {
        if (!existsSync(${JSON.stringify(givenUp)})) return;
        clearInterval(waiting);
        print({ ...answer, warnings: ['unable to refresh auth for org'] });
      }, 20);
    `);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked = askSf(DISPLAY);
      await vi.waitFor(() => expect(stub.starts()).toHaveLength(1), { timeout: paced(8_000) });
      // What sf took behind a proxy that is down: two calls, each tried six times.
      await vi.advanceTimersByTimeAsync(32_300);
      writeFileSync(givenUp, '');

      expect((await asked).stdout).toContain('unable to refresh auth');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops an sf that hangs once its pipe brought nothing, as slow, and leaves no file behind', async () => {
    const stub = sf(`if (!piped) setTimeout(() => undefined, 60_000);`);

    const err = await askSf(DISPLAY, paced(1_000)).catch((e: unknown) => e);

    expect((err as SfNoAnswerError).why).toBe('timeout');
    expect(stub.starts()).toHaveLength(2);
    expect(readdirSync(temp)).toEqual([]);
  });

  it('gives the reason a file holds, where the pipe brought nothing and no error', async () => {
    sf(`if (!piped) { process.stderr.write('not a sf command'); process.exitCode = 2; }`);

    const answer = await askSf(DISPLAY);

    expect(answer).toMatchObject({
      stderr: 'not a sf command',
      runs: 2,
      failure: { message: 'sf org display ended with exit code 2: not a sf command', code: 2 },
    });
  });

  describe('once it reads files first', () => {
    /** An `sf` whose pipe brings nothing, already asked once: `body` answers the next questions. */
    async function deafSf(body: string): Promise<StubSf> {
      const stub = sf(
        `${ANSWERS} if (piped) process.exit(0); if (line.includes('first')) print(shown); else { ${body} }`,
      );
      await askSf(['org', 'display', '--target-org', 'first', '--json']);
      return stub;
    }

    it('stops an sf that hangs at its limit and says so, where it was said to have printed nothing', async () => {
      const stub = await deafSf(`setTimeout(() => undefined, 60_000);`);

      const err = await askSf(DISPLAY, paced(1_000)).catch((e: unknown) => e);

      expect((err as SfNoAnswerError).why).toBe('timeout');
      expect((err as Error).message).toBe(
        `sf did not answer within ${paced(1)} s — check the Salesforce CLI`,
      );
      expect(readdirSync(temp)).toEqual([]);
      // No sf --version is asked of an sf that is slow, and files are still read first.
      await askSf(['org', 'display', '--target-org', 'first', '--json']);
      expect(stub.starts()).toHaveLength(4);
    });

    it('gives a failure with why, as read from its pipes', async () => {
      await deafSf(`process.stderr.write('not a sf command'); process.exitCode = 2;`);

      expect(await askSf(DISPLAY)).toEqual({
        stdout: '',
        stderr: 'not a sf command',
        runs: 1,
        failure: { message: 'sf org display ended with exit code 2: not a sf command', code: 2 },
      });
    });

    it('gives a failure without a word as its exit code', async () => {
      await deafSf(`process.exitCode = 3;`);

      expect((await askSf(DISPLAY)).failure).toEqual({
        message: 'sf org display ended with exit code 3',
        code: 3,
      });
    });

    it('says an sf that ends without an error printed nothing, to its file or to its pipe', async () => {
      await deafSf('');

      const err = await askSf(DISPLAY).catch((e: unknown) => e);

      expect((err as SfNoAnswerError).why).toBe('silent');
      expect((err as Error).message).toMatch(
        /^"sf org display" ended without an error and printed nothing to a file \(\d+\.\d s\)\. Run "sf org list --json" in a terminal: /,
      );
    });

    it('reads its version from a file too, where its pipe has none to give', async () => {
      await deafSf(`if (line === '--version') process.stdout.write('@salesforce/cli/2.0.0');`);

      await expect(askSf(DISPLAY)).rejects.toThrow('"sf --version" says @salesforce/cli/2.0.0.');
    });

    it('says there is no sf when it goes missing', async () => {
      await deafSf('');
      vi.stubEnv('PATH', join(folder, 'nowhere'));

      const err = await askSf(DISPLAY).catch((e: unknown) => e);

      expect((err as SfNoAnswerError).why).toBe('missing');
    });

    it('asks its pipe where no file can be made', async () => {
      await deafSf('');
      sf(`${ANSWERS} print(answer);`);
      for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, join(folder, 'gone'));

      const answer = await askSf(DISPLAY);

      expect(JSON.parse(answer.stdout)).toMatchObject({ status: 0 });
    });

    it('renews a session with the token of the display, on a CLI too old to show one', async () => {
      await deafSf(`
        if (line.startsWith('org auth')) {
          process.stderr.write('Warning: org auth show-access-token is not a sf command.');
          process.exitCode = 127;
        } else {
          print({ status: 0, result: { ...shown.result, accessToken: 'stored-session-token' } });
        }
      `);

      await expect(refreshTokenViaCli('user@example.com')).resolves.toMatchObject({
        accessToken: 'stored-session-token',
      });
    });

    it('leaves out of an import the one org sf is too slow to show, and brings in the others', async () => {
      const stub = await deafSf(`
        if (line.includes('slow')) setTimeout(() => undefined, 60_000);
        else if (line.startsWith('org auth')) print(answer);
        else print({ status: 0, result: { ...shown.result, id: args[3], username: args[3] } });
      `);
      const leftOut = vi.fn();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const found = new SfdxBridge().findOrgs(
          ['one@example.com', 'slow@example.com', 'two@example.com'],
          leftOut,
        );
        // Three displays and two tokens: the slow display alone still runs.
        await vi.waitFor(
          () => {
            expect(stub.starts()).toHaveLength(2 + 5);
            expect(readdirSync(temp)).toHaveLength(1);
          },
          { timeout: paced(8_000) },
        );
        await vi.advanceTimersByTimeAsync(SF_READ_TIMEOUT_MS);

        expect((await found).map(({ org }) => org.username)).toEqual([
          'one@example.com',
          'two@example.com',
        ]);
      } finally {
        vi.useRealTimers();
      }
      expect(leftOut.mock.calls).toEqual([
        [
          expect.objectContaining({
            username: 'slow@example.com',
            reason: 'sf did not answer within 45 s — check the Salesforce CLI',
            said: expect.objectContaining({ code: 'cliTimedOut', params: { seconds: 45 } }),
            // It says nothing of the login, which may stand.
            why: 'noToken',
          }),
        ],
      ]);
    });
  });

  it('says there is no sf where none is found', async () => {
    vi.stubEnv('PATH', join(folder, 'nowhere'));

    const err = await askSf(DISPLAY).catch((e: unknown) => e);

    expect((err as SfNoAnswerError).why).toBe('missing');
    expect((err as Error).message).toBe('Salesforce CLI (sf) not found on PATH.');
  });

  it('ends the input of sf, so that nothing it asks holds the run open', async () => {
    sf(`process.stdin.resume().on('end', () => print({ status: 0 }));`);

    await expect(askSf(DISPLAY, paced(5_000))).resolves.toMatchObject({ stdout: '{"status":0}' });
  });

  // cmd.exe looks in the folder it runs in before the PATH unless told not to.
  it.skipIf(process.platform !== 'win32')(
    'runs the sf of the PATH, never an sf.cmd at the root of the folder it is run in',
    async () => {
      const stub = sf(DEAF_PIPE);
      const cloned = join(folder, 'cloned repository');
      const marker = join(folder, 'planted-ran');
      mkdirSync(cloned);
      writeFileSync(join(cloned, 'sf.cmd'), `@echo planted> "${marker}"\r\n`);
      const started = process.cwd();
      process.chdir(cloned);
      try {
        // Through its pipe, then through a file.
        const answer = await askSf(DISPLAY);

        expect(JSON.parse(answer.stdout)).toMatchObject({
          result: { username: 'user@example.com' },
        });
        expect(stub.starts()).toHaveLength(2);
        expect(existsSync(marker)).toBe(false);
      } finally {
        process.chdir(started);
      }
    },
  );

  it('renews a session where the pipe brings nothing, which failed on "no JSON found"', async () => {
    sf(DEAF_PIPE);

    await expect(refreshTokenViaCli('user@example.com')).resolves.toEqual({
      accessToken: 'live-session-token',
      instanceUrl: 'https://example.my.salesforce.com',
      // The display ran twice, and the org counted each.
      sfRequests: 3,
    });
  });

  it('stops a session renewal at the first command sf says nothing to', async () => {
    const stub = sf('');

    await expect(refreshTokenViaCli('user@example.com')).rejects.toThrow(
      '"sf org display" ended without an error and printed nothing',
    );
    expect(stub.starts().filter((line) => line.startsWith('org'))).toHaveLength(2);
  });

  it('imports an org where the pipe brings nothing, which was left out as failing "without saying why"', async () => {
    sf(DEAF_PIPE);

    const found = await new SfdxBridge().findOrgs(['user@example.com']);

    expect(found.map(({ org }) => org.username)).toEqual(['user@example.com']);
    expect(found[0]?.credentials.accessToken).toBe('live-session-token');
  });

  it('imports an org in two starts of sf, its display and its token, where it took three', async () => {
    const stub = sf(`${ANSWERS} print(answer);`);

    const found = await new SfdxBridge().findOrgs(['user@example.com']);

    expect(found[0]?.credentials.instanceUrl).toBe('https://example.my.salesforce.com');
    expect(stub.starts().map((line) => line.split(' -')[0])).toEqual([
      'org display',
      'org auth show-access-token',
    ]);
  });

  it('says there is no sf when one goes missing before a sign-in, and checks for it again', async () => {
    const stub = sf(`if (line === '--version') process.stdout.write('@salesforce/cli/2.0.0');`);
    const bridge = new SfdxBridge();
    expect(await bridge.isCliAvailable()).toBe(true);
    vi.stubEnv('PATH', join(folder, 'nowhere'));

    await expect(bridge.loginWeb('dev', 'https://test.salesforce.com')).rejects.toThrow(
      'Salesforce CLI (sf) not found on PATH.',
    );

    expect(await bridge.isCliAvailable()).toBe(false);
    expect(stub.starts()).toEqual(['--version']);
  });

  it('ends an import on a CLI that prints nothing with one reason, not one per org', async () => {
    sf('');
    const leftOut = vi.fn();

    await expect(
      new SfdxBridge().findOrgs(['one@example.com', 'two@example.com'], leftOut),
    ).rejects.toThrow('"sf org display" ended without an error and printed nothing');
    expect(leftOut).not.toHaveBeenCalled();
  });

  it('reads back, by the alias it was given, the org of a sign-in whose answer the pipe did not bring', async () => {
    const stub = sf(DEAF_PIPE);

    const login = await new SfdxBridge().loginWeb('dev', 'https://test.salesforce.com');

    expect(login).toEqual({
      username: 'user@example.com',
      orgId: '00D000000000001AAA',
      instanceUrl: 'https://example.my.salesforce.com',
    });
    // The sign-in is never run again: it went through.
    expect(stub.starts().filter((line) => line.startsWith('org login'))).toHaveLength(1);
    expect(stub.starts()).toContain('org display --target-org dev --json');
  });

  it('says how to add the org of such a sign-in when it cannot be read back either, then why', async () => {
    sf(`
      if (line.startsWith('org display')) {
        print({ status: 1, name: 'SomeError', message: 'the config file is damaged' });
        process.exitCode = 1;
      }
    `);

    await expect(new SfdxBridge().loginWeb('dev', 'https://test.salesforce.com')).rejects.toThrow(
      /^sf org login web ended without an error and printed nothing, .* If the sign-in went through, "Import from Salesforce CLI" adds the org\. Reading the org back failed: .*the config file is damaged/,
    );
  });

  it('says what became of such a sign-in when it gave the org no alias', async () => {
    const stub = sf(DEAF_PIPE);

    await expect(new SfdxBridge().loginWeb('', 'https://test.salesforce.com')).rejects.toThrow(
      'sf org login web ended without an error and printed nothing, so SandForge cannot tell ' +
        'which org it signed in to.',
    );
    expect(stub.starts()).toHaveLength(1);
  });

  it("gives sf's own words for an org it does not know, not the command line", async () => {
    sf(`
      print({ status: 1, name: 'NamedOrgNotFoundError', message: 'No authorization for it' });
      process.exitCode = 1;
    `);

    await expect(refreshTokenViaCli('user@example.com')).rejects.toThrow(
      /^No authorization for it$/,
    );
  });
});
