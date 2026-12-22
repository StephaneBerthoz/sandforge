import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../logger.js';
import { paced } from '../../test/runnerPace.js';
import { stubSf, type StubSf } from '../../test/stubSf.js';
import { refreshTokenViaCli } from './ConnectionHelper.js';
import { SfdxBridge } from './SfdxBridge.js';
import { SfNoAnswerError } from './SfNoAnswerError.js';
import { askSf, resetSfReading } from './sfRun.js';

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
    expect(answer.failure).toEqual({ message: 'exit code 1' });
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
      /^"sf org display" ended without an error and printed nothing in \d+\.\d s\. Run with its output sent to a file, it ended with exit code 0 after \d+\.\d s, with 0 chars in its stdout file and 0 in its stderr file\. /,
    );
    expect(message).toMatch(/The sf it ran is \S.*sf(\.cmd)?; its "sf --version" says @salesforce/);
    expect(message).toContain('Run "sf org list --json" in a terminal');
    // Its words name no org and no user: the panel shows them.
    expect(message).not.toContain('dev');
    expect(stub.starts()).toHaveLength(3);
  });

  it('stops an sf that hangs at its limit', async () => {
    const stub = sf(`setTimeout(() => undefined, 60_000);`);

    const err = await askSf(DISPLAY, paced(1_000)).catch((e: unknown) => e);

    expect((err as SfNoAnswerError).why).toBe('timeout');
    expect((err as Error).message).toBe(
      `sf did not answer within ${paced(1)} s — check the Salesforce CLI`,
    );
    expect(stub.starts()).toHaveLength(1);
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
