import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSfReading } from '../src/core/connection/sfRun.js';
import { stubSf, type StubSf } from '../src/test/stubSf.js';
import { SfSessionError } from './sfFailure.js';
import { countRequests, loadOrg, makeConn } from './sfSession.js';

/** An org loaded through an `sf` that is a process of its own, `sf.cmd` on Windows. */

/** What CLI 2.150 answers the two commands a load runs. */
const ANSWERS = `
  const answer = line.startsWith('org auth')
    ? { status: 0, result: { accessToken: 'live-session-token' } }
    : { status: 0, result: {
        id: '00D000000000001AAA', username: 'user@example.com', connectedStatus: 'Connected',
        instanceUrl: 'https://example.my.salesforce.com',
        accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view" } };
`;
const LOADED = {
  alias: 'dev',
  username: 'user@example.com',
  instanceUrl: 'https://example.my.salesforce.com',
  accessToken: 'live-session-token',
  orgId: '00D000000000001AAA',
};

describe('an org loaded through the sf of the machine', () => {
  let folder: string;

  function sf(body: string): StubSf {
    const stub = stubSf(join(folder, 'bin'), body);
    vi.stubEnv('PATH', stub.path);
    return stub;
  }

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-session-'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('takes two starts of sf, its display and its token, each counted as a request, where it took three', async () => {
    const stub = sf(`${ANSWERS} print(answer);`);

    const org = await loadOrg('dev');

    expect(org).toEqual(LOADED);
    expect(stub.starts()).toEqual([
      'org display --target-org dev --json',
      'org auth show-access-token -o dev --json',
    ]);
    expect(countRequests(makeConn(org))()).toBe(2);
  });

  it('loads where sf prints nothing to a pipe and writes to a file', async () => {
    const stub = sf(`${ANSWERS} if (!piped) print(answer);`);

    const org = await loadOrg('dev');

    expect(org).toEqual(LOADED);
    // The display twice, then the token straight from a file.
    expect(stub.starts()).toHaveLength(3);
    expect(countRequests(makeConn(org))()).toBe(3);
  });

  it('loads past a warning sf prints before its JSON', async () => {
    sf(`${ANSWERS} writeSync(1, ' >   Warning: a newer version of sf is out\\n'); print(answer);`);

    expect(await loadOrg('dev')).toEqual(LOADED);
  });

  it('says how to install the Salesforce CLI where the PATH holds none, as this system answers it', async () => {
    // On Windows cmd.exe starts and knows no sf: an exit code and a line on
    // stderr, where Node throws ENOENT elsewhere.
    const empty = join(folder, 'no-sf');
    mkdirSync(empty);
    vi.stubEnv('PATH', empty);
    // Where Salesforce's own installer puts sf, which is looked at too.
    vi.stubEnv('ProgramW6432', empty);
    vi.stubEnv('ProgramFiles', empty);

    const refusal = await loadOrg('dev').catch((err: unknown) => err);

    expect(refusal).toBeInstanceOf(SfSessionError);
    expect(refusal).toMatchObject({ code: 'SF_MISSING' });
    expect((refusal as Error).message).toMatch(
      /^Salesforce CLI \(sf\) not found on PATH\. .*install it with "npm install -g @salesforce\/cli"/,
    );
  });

  /**
   * An org at a port of this machine that answers every call with `status`,
   * and an sf that could not renew its session: exit 0, the token it had
   * stored, and a warning. The first `lost` calls get no answer: their
   * connection is dropped, or `held` open.
   */
  async function notRenewed(
    status: number,
    body: unknown,
    lost = 0,
    held = false,
  ): Promise<{ url: string; calls: string[]; close: () => Promise<void> }> {
    const calls: string[] = [];
    const server = createServer((request, response) => {
      calls.push(`${request.method} ${request.url} ${request.headers.authorization}`);
      if (calls.length <= lost) {
        if (!held) request.socket.destroy();
        return;
      }
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    sf(`
      print(line.startsWith('org auth')
        ? { status: 0, result: { accessToken: 'stored-token' },
            warnings: ['Unable to refresh auth for org. Access token may be stale.'] }
        : { status: 0, result: { username: 'user@example.com', instanceUrl: '${url}',
              connectedStatus: 'RefreshTokenAuthError' },
            warnings: ['unable to refresh auth for org'] });
    `);
    return {
      url,
      calls,
      close: () =>
        new Promise((closed) => {
          server.closeAllConnections();
          server.close(() => closed());
        }),
    };
  }
  /** The one call that asks the org whether it takes the session. */
  const ASKED = 'GET /services/data/v66.0 Bearer stored-token';

  it('refuses a session sf could not renew and the org takes no longer, naming the org and the sign-in', async () => {
    const org = await notRenewed(401, [
      { message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' },
    ]);
    try {
      const refusal = await loadOrg('dev').catch((err: unknown) => err);

      expect(refusal).toBeInstanceOf(SfSessionError);
      expect(refusal).toMatchObject({ code: 'SESSION_REFUSED' });
      expect((refusal as Error).message).toBe(
        'dev refused the session sf holds for it (INVALID_SESSION_ID: Session expired or ' +
          'invalid), and sf could not renew it (RefreshTokenAuthError). Sign in to it again with ' +
          '"sf org login web --alias dev" (in a CI job, "sf org login jwt" or "sf org login ' +
          'sfdx-url"), then run again. Nothing was read from dev.',
      );
      expect(org.calls).toEqual([ASKED]);
    } finally {
      await org.close();
    }
  });

  it('asks the org again when the connection drops before it says, so that a session it refuses is told', async () => {
    const org = await notRenewed(
      401,
      [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }],
      1,
    );
    try {
      await expect(loadOrg('dev')).rejects.toThrow(
        'dev refused the session sf holds for it (INVALID_SESSION_ID: Session expired or invalid)',
      );
      expect(org.calls).toEqual([ASKED, ASKED]);
    } finally {
      await org.close();
    }
  });

  it('gives up at 20 s on a check the org never answers and asks once more, so that a session it refuses is told', async () => {
    const org = await notRenewed(
      401,
      [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }],
      1,
      true,
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const refusal = loadOrg('dev').catch((err: unknown) => err);
      await vi.waitFor(() => expect(org.calls).toEqual([ASKED]));

      await vi.advanceTimersByTimeAsync(20_000);

      expect(await refusal).toMatchObject({
        code: 'SESSION_REFUSED',
        message: expect.stringContaining(
          'dev refused the session sf holds for it (INVALID_SESSION_ID: Session expired or invalid)',
        ),
      });
      expect(org.calls).toEqual([ASKED, ASKED]);
    } finally {
      vi.useRealTimers();
      await org.close();
    }
  });

  it("asks it twice at most, both counted, then leaves it to the command's own first read", async () => {
    const org = await notRenewed(200, {}, 9);
    try {
      const loaded = await loadOrg('dev');

      expect(loaded.accessToken).toBe('stored-token');
      expect(org.calls).toEqual([ASKED, ASKED]);
      expect(countRequests(makeConn(loaded))()).toBe(4);
    } finally {
      await org.close();
    }
  });

  it('goes on with a session sf could not renew that the org still takes, its check counted', async () => {
    const org = await notRenewed(200, {});
    try {
      const loaded = await loadOrg('dev');

      expect(loaded.accessToken).toBe('stored-token');
      expect(org.calls).toEqual([ASKED]);
      expect(countRequests(makeConn(loaded))()).toBe(3);
    } finally {
      await org.close();
    }
  });

  it("leaves an org that answers neither yes nor no to the command's own first read", async () => {
    const org = await notRenewed(503, [{ message: 'Down', errorCode: 'SERVER_UNAVAILABLE' }]);
    try {
      expect((await loadOrg('dev')).accessToken).toBe('stored-token');
      // Asked once: jsforce's own retries would hold the command half a minute.
      expect(org.calls).toEqual([ASKED]);
    } finally {
      await org.close();
    }
  });

  // cmd.exe looks in the folder it runs in before the PATH unless told not to.
  it.skipIf(process.platform !== 'win32')(
    'starts the sf of the PATH, never an sf.cmd at the root of the folder the command is run in',
    async () => {
      const stub = sf(`${ANSWERS} print(answer);`);
      const cloned = join(folder, 'cloned repository');
      const marker = join(folder, 'planted-ran');
      mkdirSync(cloned);
      writeFileSync(join(cloned, 'sf.cmd'), `@echo planted> "${marker}"\r\n`);
      const started = process.cwd();
      process.chdir(cloned);
      try {
        expect(await loadOrg('dev')).toEqual(LOADED);
        expect(stub.starts()).toHaveLength(2);
        expect(existsSync(marker)).toBe(false);
      } finally {
        process.chdir(started);
      }
    },
  );
});
