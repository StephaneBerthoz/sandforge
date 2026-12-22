import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBrowserLogin } from './sfBrowserLogin.js';

/**
 * Real processes: what is proven here is that the operating system ended
 * them. The stand-in is laid out as Salesforce's installer lays `sf` out, a
 * script that starts Node and waits for it, and Node holds a port as the
 * CLI's sign-in does.
 */
let folder: string;
/** Where the stand-in writes the port it holds. */
let portFile: string;

/** An `sf` that runs `script` with Node, as a child of the script that is started. */
function sfRuns(script: string): void {
  writeFileSync(join(folder, 'login.cjs'), script);
  writeFileSync(join(folder, 'sf.cmd'), `@"${process.execPath}" "%~dp0login.cjs" %*\r\n`);
  writeFileSync(
    join(folder, 'sf'),
    `#!/bin/sh\n"${process.execPath}" "${join(folder, 'login.cjs')}" "$@"\nexit $?\n`,
  );
  chmodSync(join(folder, 'sf'), 0o755);
}

const WAITS_ON_A_PORT = (file: string): string => `
  const server = require('node:net').createServer();
  server.listen(0, '127.0.0.1', () => {
    require('node:fs').writeFileSync(${JSON.stringify(file)}, String(server.address().port));
  });
`;

const isHeld = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

/** The port the stand-in holds, once it holds it. */
async function heldPort(): Promise<number> {
  await vi.waitFor(() => expect(existsSync(portFile)).toBe(true), { timeout: 15_000 });
  await vi.waitFor(() => expect(readFileSync(portFile, 'utf8')).not.toBe(''));
  return Number(readFileSync(portFile, 'utf8'));
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'browser-login-'));
  portFile = join(folder, 'port');
  vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH ?? ''}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // Windows lets a folder go a moment after the process that ran in it.
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('runBrowserLogin', () => {
  it('gives what sf printed', async () => {
    sfRuns(`process.stdout.write(JSON.stringify(process.argv.slice(2)))`);

    const run = await runBrowserLogin(['org', 'login', 'web'], { timeoutMs: 20_000 });

    expect(run).toEqual({ stdout: '["org","login","web"]', stderr: '' });
  }, 30_000);

  it('ends sf and the Node it started when it is cancelled, and frees the port', async () => {
    sfRuns(WAITS_ON_A_PORT(portFile));
    const cancelled = new AbortController();
    const running = runBrowserLogin(['org', 'login', 'web'], {
      timeoutMs: 60_000,
      signal: cancelled.signal,
    });
    const port = await heldPort();
    expect(await isHeld(port)).toBe(true);

    cancelled.abort();

    expect((await running).failure).toEqual({
      message: 'The sign-in was cancelled.',
      killed: true,
    });
    await vi.waitFor(async () => expect(await isHeld(port)).toBe(false), { timeout: 10_000 });
  }, 40_000);

  it('ends them at its time limit too', async () => {
    sfRuns(WAITS_ON_A_PORT(portFile));
    const running = runBrowserLogin(['org', 'login', 'web'], { timeoutMs: 4_000 });
    const port = await heldPort();

    expect((await running).failure?.killed).toBe(true);
    await vi.waitFor(async () => expect(await isHeld(port)).toBe(false), { timeout: 10_000 });
  }, 40_000);

  it('starts nothing for a sign-in cancelled before it ran', async () => {
    sfRuns(WAITS_ON_A_PORT(portFile));

    const run = await runBrowserLogin(['org', 'login', 'web'], {
      timeoutMs: 20_000,
      signal: AbortSignal.abort(),
    });

    expect(run.failure?.killed).toBe(true);
    expect(existsSync(portFile)).toBe(false);
  });

  it('says the exit code of an sf that failed and printed nothing', async () => {
    sfRuns(`process.exit(3)`);

    const run = await runBrowserLogin(['org', 'login', 'web'], { timeoutMs: 20_000 });

    expect(run.failure?.code).toBe(3);
    expect(run.failure?.message).toContain('exit code 3 and printed nothing');
  }, 30_000);
});
