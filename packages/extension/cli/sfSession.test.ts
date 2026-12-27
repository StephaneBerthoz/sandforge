import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/connection/sfRun.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/sfRun.js')>()),
  askSf: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  refreshTokenViaCli: vi.fn(),
}));

// Asked where sf fails as it does with no network: no test calls Salesforce.
vi.mock('../src/core/connection/whyNotReached.js', () => ({ whyNotReached: vi.fn() }));

import { createServer, type IncomingMessage } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { NoSfTokenError, refreshTokenViaCli } from '../src/core/connection/ConnectionHelper.js';
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import { askSf, type SfAnswer } from '../src/core/connection/sfRun.js';
import { whyNotReached } from '../src/core/connection/whyNotReached.js';
import { OrgNotReachedError } from '../src/core/common/orgNotReached.js';
import * as live from '../src/core/precheck/orgKindLive.js';
import { SfSessionError } from './sfFailure.js';
import { setDefaults as setRequestDefaults } from 'jsforce/lib/request';
import { countRequests, loadOrg, makeConn, proxyFor } from './sfSession.js';
import { proxyFor as panelProxyFor } from '../src/core/connection/proxyFor.js';

const mockAskSf = vi.mocked(askSf);

/** What one run of `sf` that ended well printed. */
const printed = (stdout: string): SfAnswer => ({ stdout, stderr: '', runs: 1 });

/** `sf org display` showing `result`. */
const shows = (result: Record<string, unknown>): void => {
  mockAskSf.mockImplementation(async () => printed(JSON.stringify({ status: 0, result })));
};

/** What CLI 2.150 prints where `sf org display` used to print the token. */
const PLACEHOLDER = "[REDACTED] Use 'sf org auth show-access-token' to view";

/** A token of the shape Salesforce takes, and of no org. */
const LIVE_TOKEN = 'live-session-token';

/**
 * The `sf` CLI as CLI 2.150 answers: `org display` with the placeholder, and
 * `org auth show-access-token` with nothing usable, as when it fails or is
 * missing — the case the session used to fall back on display's token for.
 */
function cliHidingTheToken(): void {
  mockAskSf.mockImplementation(async (args) => {
    if (args.includes('display')) {
      return printed(
        JSON.stringify({
          result: {
            accessToken: PLACEHOLDER,
            instanceUrl: 'https://example.my.salesforce.com',
            username: 'user@example.com',
          },
        }),
      );
    }
    throw new Error('show-access-token failed');
  });
}

describe('loadOrg', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cliHidingTheToken();
  });

  it('takes the token from the CLI read, never the placeholder sf org display prints', async () => {
    const readToken = vi.fn().mockResolvedValue({
      accessToken: LIVE_TOKEN,
      instanceUrl: 'https://example.my.salesforce.com',
    });

    const org = await loadOrg('TARGET-DEV', readToken);

    expect(org).toEqual({
      alias: 'TARGET-DEV',
      username: 'user@example.com',
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: LIVE_TOKEN,
    });
    // With the instance the display showed, which the read does not ask for again.
    expect(readToken).toHaveBeenCalledWith('TARGET-DEV', {
      instanceUrl: 'https://example.my.salesforce.com',
    });
    expect(mockAskSf).toHaveBeenCalledTimes(1);
  });

  it('fails when the CLI read fails, rather than sending the placeholder as a token', async () => {
    const readToken = vi
      .fn()
      .mockRejectedValue(new Error('Neither show-access-token nor display returned a token'));

    await expect(loadOrg('TARGET-DEV', readToken)).rejects.toThrow(/returned a token/);
  });

  it.each([
    ['https://acme--uat.sandbox.my.salesforce.com', ' --instance-url https://test.salesforce.com'],
    ['https://acme-dev-ed.develop.my.salesforce.com', ''],
  ])(
    'refuses an org sf gives no token for in what sf said, with the sign-in of its kind: %s',
    async (instanceUrl, host) => {
      shows({
        instanceUrl,
        username: 'user@example.com',
        connectedStatus: 'RefreshTokenAuthError',
      });
      const readToken = vi
        .fn()
        .mockRejectedValue(new NoSfTokenError('expired access/refresh token'));

      const refusal = await loadOrg('UAT', readToken).catch((err: unknown) => err);

      expect(refusal).toBeInstanceOf(SfSessionError);
      expect(refusal).toMatchObject({ code: 'SESSION_REFUSED' });
      expect((refusal as Error).message).toBe(
        'sf gave no session for UAT: expired access/refresh token. Sign in to it again with ' +
          `"sf org login web --alias UAT${host}" (in a CI job, "sf org login jwt" or "sf org ` +
          'login sfdx-url"), then run again. Nothing was read from UAT.',
      );
    },
  );

  it('fails when the CLI read hands back the placeholder, and says how to sign in again', async () => {
    const readToken = vi.fn().mockResolvedValue({ accessToken: PLACEHOLDER });

    await expect(loadOrg('TARGET-DEV', readToken)).rejects.toThrow(
      /no usable access token for alias 'TARGET-DEV'.*sf org login web --alias TARGET-DEV/,
    );
  });

  it('names the sign-ins a CI job can run, which has no browser for a web login', async () => {
    const readToken = vi.fn().mockResolvedValue({ accessToken: PLACEHOLDER });

    const refusal = loadOrg('CI-TARGET', readToken);

    await expect(refusal).rejects.toThrow(/sf org login jwt --alias CI-TARGET/);
    await expect(refusal).rejects.toThrow(
      /sf org login sfdx-url --alias CI-TARGET --sfdx-url-file <file>/,
    );
  });

  it('reads the token as the extension does when no reader is given', async () => {
    vi.mocked(refreshTokenViaCli).mockResolvedValue({ accessToken: LIVE_TOKEN });

    const org = await loadOrg('TARGET-DEV');

    expect(refreshTokenViaCli).toHaveBeenCalledWith('TARGET-DEV', {
      instanceUrl: 'https://example.my.salesforce.com',
    });
    expect(org.accessToken).toBe(LIVE_TOKEN);
    expect(org.instanceUrl).toBe('https://example.my.salesforce.com');
  });

  it('says a scratch org is one when the display names its Dev Hub, and nothing of any other org', async () => {
    const shown = (devHubId?: unknown) =>
      shows({
        instanceUrl: 'https://example.my.salesforce.com',
        username: 'user@example.com',
        ...(devHubId !== undefined ? { devHubId } : {}),
      });
    const readToken = vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN });

    shown('00Dxx0000000001EAA');
    expect((await loadOrg('SCRATCH', readToken)).scratch).toBe(true);
    shown('');
    expect(await loadOrg('SCRATCH', readToken)).not.toHaveProperty('scratch');
    shown();
    expect(await loadOrg('SCRATCH', readToken)).not.toHaveProperty('scratch');
  });

  it("keeps the org's own id the display shows, for a gate to find what runs wrote to it", async () => {
    const shown = (id?: unknown) =>
      shows({
        instanceUrl: 'https://example.my.salesforce.com',
        username: 'user@example.com',
        ...(id !== undefined ? { id } : {}),
      });
    const readToken = vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN });

    shown('00D000000000001AAA');
    expect((await loadOrg('TARGET-DEV', readToken)).orgId).toBe('00D000000000001AAA');
    shown(42);
    expect(await loadOrg('TARGET-DEV', readToken)).not.toHaveProperty('orgId');
    shown();
    expect(await loadOrg('TARGET-DEV', readToken)).not.toHaveProperty('orgId');
  });

  it('says a scratch org past its date is gone, before reading a token no sign-in can renew', async () => {
    // What `sf org display` showed of an expired scratch org on 2026-11-13.
    const shown = (result: Record<string, unknown>) =>
      shows({
        instanceUrl: 'https://example.my.salesforce.com',
        username: 'user@example.com',
        devHubId: '00Dxx0000000001EAA',
        ...result,
      });
    const readToken = vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN });

    shown({ status: 'Deleted', expirationDate: '2020-01-31' });
    await expect(loadOrg('OLD-SCRATCH', readToken)).rejects.toThrow(
      /The scratch org 'OLD-SCRATCH' expired on 2020-01-31: .*no sign-in brings it back.*sf org create scratch/,
    );
    shown({ status: 'Deleted' });
    await expect(loadOrg('OLD-SCRATCH', readToken)).rejects.toThrow(
      /The scratch org 'OLD-SCRATCH' is deleted/,
    );
    expect(readToken).not.toHaveBeenCalled();

    shown({ status: 'Active', expirationDate: '2999-01-31' });
    expect((await loadOrg('NEW-SCRATCH', readToken)).scratch).toBe(true);
  });

  it('never reads an org that is no scratch org as expired, whatever date it shows', async () => {
    shows({
      instanceUrl: 'https://example.my.salesforce.com',
      username: 'user@example.com',
      expirationDate: '2020-01-31',
      status: 'Active',
    });
    const readToken = vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN });

    expect((await loadOrg('TRIAL', readToken)).accessToken).toBe(LIVE_TOKEN);
  });

  it('refuses an alias a shell could read as a command, before running anything', async () => {
    await expect(loadOrg('dev & calc', vi.fn())).rejects.toThrow(/Invalid SF org alias/);
    expect(mockAskSf).not.toHaveBeenCalled();
  });

  it('takes a username where an alias goes, as sf does, and still refuses a flag or a space', async () => {
    const readToken = vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN });

    expect((await loadOrg('ci+dev@example.com', readToken)).accessToken).toBe(LIVE_TOKEN);
    expect(mockAskSf).toHaveBeenCalledWith([
      'org',
      'display',
      '--target-org',
      'ci+dev@example.com',
      '--json',
    ]);
    mockAskSf.mockClear();
    for (const word of ['--target-org', '-o', 'dev calc', 'dev|calc', '"dev"', '@dev']) {
      await expect(loadOrg(word, readToken), word).rejects.toThrow(/Invalid SF org alias/);
    }
    expect(mockAskSf).not.toHaveBeenCalled();
  });

  it("says sf does not know the alias, in sf's own words read from stdout, not Node's", async () => {
    mockAskSf.mockResolvedValue({
      stdout: JSON.stringify({
        status: 1,
        name: 'NamedOrgNotFoundError',
        message: 'No authorization information found for NOPE.',
      }),
      stderr: '',
      runs: 1,
      failure: { message: 'Command failed: sf org display --target-org NOPE --json', code: 1 },
    });
    const readToken = vi.fn();

    const refusal = loadOrg('NOPE', readToken);

    await expect(refusal).rejects.toBeInstanceOf(SfSessionError);
    await expect(refusal).rejects.toThrow(
      'sf does not know NOPE: "sf alias list" names the aliases it knows; "sf org login web --alias ' +
        'NOPE" adds it, with "--instance-url https://test.salesforce.com" added for a sandbox or a scratch org',
    );
    await expect(refusal).rejects.not.toThrow(/Command failed/);
    expect(readToken).not.toHaveBeenCalled();
  });

  it('says how to install sf when there is none to run', async () => {
    mockAskSf.mockRejectedValue(
      new SfNoAnswerError('missing', 'Salesforce CLI (sf) not found on PATH.'),
    );

    await expect(loadOrg('DEV', vi.fn())).rejects.toThrow(
      /^Salesforce CLI \(sf\) not found on PATH\. .*npm install -g @salesforce\/cli.*Nothing was read from DEV\.$/,
    );
  });

  it.each([
    [
      'silent',
      'SF_SILENT',
      '"sf org display" ended without an error and printed nothing in 2.0 s.',
      /^"sf org display" ended without an error and printed nothing in 2\.0 s\. ".* doctor" checks the Salesforce CLI and lists the orgs it holds\. Nothing was read from DEV\.$/,
    ],
    [
      'timeout',
      'SF_TIMEOUT',
      'sf did not answer within 30 s — check the Salesforce CLI',
      /^sf did not answer within 30 s .*"sf org display --target-org DEV --json" in a terminal.*Nothing was read from DEV\.$/,
    ],
  ] as const)(
    'refuses an sf that gave no answer as %s, whichever read it failed, with no stack',
    async (why, code, words, said) => {
      const noAnswer = new SfNoAnswerError(why, words);
      const readToken = vi.fn().mockRejectedValue(noAnswer);

      const token = await loadOrg('DEV', readToken).catch((err: unknown) => err);
      mockAskSf.mockRejectedValue(noAnswer);
      const display = await loadOrg('DEV', readToken).catch((err: unknown) => err);

      for (const refusal of [token, display]) {
        expect(refusal).toBeInstanceOf(SfSessionError);
        expect((refusal as SfSessionError).code).toBe(code);
        expect((refusal as SfSessionError).message).toMatch(said);
        expect((refusal as SfSessionError).stack).toBe((refusal as SfSessionError).message);
      }
      expect(readToken).toHaveBeenCalledTimes(1);
    },
  );

  it('says why Salesforce is not reached, where sf ran past its limit without a word of it', async () => {
    const why = new OrgNotReachedError('The proxy hung up.', 'Check it.', { code: 'ECONNREFUSED' });
    const slow = new SfNoAnswerError('timeout', 'sf did not answer within 45 s');
    const readToken = vi.fn().mockRejectedValue(slow);
    for (const which of ['the token', 'the display']) {
      if (which === 'the display') mockAskSf.mockRejectedValue(slow);
      vi.mocked(whyNotReached).mockResolvedValueOnce(why);

      const refusal = await loadOrg('DEV', readToken).catch((err: unknown) => err);

      expect(refusal, which).toMatchObject({
        code: 'ORG_TEMPORARILY_UNREACHABLE',
        message: 'DEV was not reached. The proxy hung up. Check it. Nothing was read from DEV.',
        cause: why,
      });
    }
    expect(readToken).toHaveBeenCalledTimes(1);
    const asked = vi.mocked(whyNotReached).mock.calls.map(([conn]) => conn.instanceUrl);
    expect(asked).toEqual(['https://example.my.salesforce.com', 'https://login.salesforce.com']);
  });

  it('reads the org past a warning sf printed before its JSON', async () => {
    mockAskSf.mockResolvedValue(
      printed(
        ' ›   Warning: @salesforce/cli update available.\n[WARN] plugin {old} is not used\n' +
          JSON.stringify({
            status: 0,
            result: {
              instanceUrl: 'https://example.my.salesforce.com',
              username: 'user@example.com',
            },
          }),
      ),
    );

    const org = await loadOrg('DEV', vi.fn().mockResolvedValue({ accessToken: LIVE_TOKEN }));

    expect(org.username).toBe('user@example.com');
  });

  it('says an answer that is no JSON is none, without quoting it, where it ended on "Unexpected token"', async () => {
    mockAskSf.mockResolvedValue(printed('Something sf never prints\n'));

    const refusal = loadOrg('DEV', vi.fn());

    await expect(refusal).rejects.toBeInstanceOf(SfSessionError);
    await expect(refusal).rejects.toThrow(
      'sf could not show DEV: "sf org display" ended without an error and printed 25 characters ' +
        'that are no JSON answer.',
    );
    await expect(refusal).rejects.not.toThrow(/never prints/);
  });
});

describe('the proxy a connection goes through', () => {
  it('is the rule the panel reads too: one rule for the scripts and the panel', () => {
    expect(proxyFor).toBe(panelProxyFor);
  });

  it('takes HTTPS_PROXY for an https instance, HTTP_PROXY failing it, and none NO_PROXY names', () => {
    const at = 'https://acme.my.salesforce.com';
    expect(proxyFor(at, {})).toBeUndefined();
    expect(proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })).toBe('http://proxy:3128');
    expect(
      proxyFor(at, { https_proxy: 'http://lower:3128', HTTPS_PROXY: 'http://upper:3128' }),
    ).toBe('http://lower:3128');
    expect(proxyFor(at, { HTTP_PROXY: 'http://plain:3128' })).toBe('http://plain:3128');
    expect(
      proxyFor('http://acme.example.com', { HTTPS_PROXY: 'http://proxy:3128' }),
    ).toBeUndefined();
    for (const noProxy of [
      'salesforce.com',
      '.salesforce.com',
      '*.my.salesforce.com',
      'localhost, acme.my.salesforce.com',
      '*',
      'salesforce.com:443',
    ]) {
      expect(
        proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: noProxy }),
        noProxy,
      ).toBeUndefined();
    }
    for (const noProxy of ['force.com', 'salesforce.com:8443', 'acme.my', 'example.com']) {
      expect(proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128', no_proxy: noProxy }), noProxy).toBe(
        'http://proxy:3128',
      );
    }
  });

  /** A server that answers every REST call with an empty list, counting them. */
  async function salesforce(): Promise<{ url: string; calls: () => number; close: () => void }> {
    let calls = 0;
    const server = createServer((_request, response) => {
      calls += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ totalSize: 0, done: true, records: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, calls: () => calls, close: () => server.close() };
  }

  /** A proxy that tunnels each CONNECT to where it asks, counting the tunnels it opened. */
  async function proxy(): Promise<{ url: string; tunnels: () => number; close: () => void }> {
    let tunnels = 0;
    const server = createServer((_request, response) => {
      response.writeHead(405);
      response.end();
    });
    server.on('connect', (request: IncomingMessage, client: Socket, head: Buffer) => {
      tunnels += 1;
      const [host = '', port = ''] = (request.url ?? '').split(':');
      const upstream = connect(Number(port), host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}`,
      tunnels: () => tunnels,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it('sends the calls of a connection through the proxy, and around it for a host NO_PROXY names', async () => {
    const org = await salesforce();
    const relay = await proxy();
    try {
      const at = { alias: 'DEV', username: 'u', instanceUrl: org.url, accessToken: 'token' };

      await makeConn(at, { HTTP_PROXY: relay.url }).query('SELECT Id FROM Account');
      expect(relay.tunnels()).toBe(1);
      expect(org.calls()).toBe(1);

      await makeConn(at, { HTTP_PROXY: relay.url, NO_PROXY: '127.0.0.1' }).query(
        'SELECT Id FROM Account',
      );
      await makeConn(at, {}).query('SELECT Id FROM Account');
      expect(relay.tunnels()).toBe(1);
      expect(org.calls()).toBe(3);
    } finally {
      relay.close();
      org.close();
    }
  });

  it('goes around the proxy jsforce took from the environment as it loaded, for a host NO_PROXY names', async () => {
    // What jsforce 3.10.14 does as it loads (lib/transport.js): the proxy of
    // the environment becomes the default of every request, NO_PROXY unread.
    const loaded = {
      httpProxy:
        process.env.https_proxy ??
        process.env.http_proxy ??
        process.env.HTTPS_PROXY ??
        process.env.HTTP_PROXY ??
        undefined,
      timeout: process.env.HTTP_TIMEOUT ? parseInt(process.env.HTTP_TIMEOUT, 10) : undefined,
      followRedirect: true,
    };
    const org = await salesforce();
    const relay = await proxy();
    setRequestDefaults({ ...loaded, httpProxy: relay.url });
    try {
      const at = { alias: 'DEV', username: 'u', instanceUrl: org.url, accessToken: 'token' };

      await makeConn(at, { HTTP_PROXY: relay.url, NO_PROXY: '127.0.0.1' }).query(
        'SELECT Id FROM Account',
      );

      expect(relay.tunnels()).toBe(0);
      expect(org.calls()).toBe(1);
    } finally {
      setRequestDefaults(loaded);
      relay.close();
      org.close();
    }
  });
});

describe('the identity call of a connection', () => {
  it('fails without the token it asked with, for a script that prints the error whole', async () => {
    // The identity address the org names does not speak HTTP: the call fails
    // at once, where a closed port is tried again for fifteen seconds.
    const broken = createTcpServer((socket) => {
      socket.once('data', () => socket.end('not http\r\n\r\n'));
    });
    await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
    const { port } = broken.address() as AddressInfo;
    const org = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ identity: `http://127.0.0.1:${port}/id/org/user` }));
    });
    await new Promise<void>((resolve) => org.listen(0, '127.0.0.1', resolve));
    try {
      const conn = makeConn(
        {
          alias: 'DEV',
          username: 'user@example.com',
          instanceUrl: `http://127.0.0.1:${(org.address() as AddressInfo).port}`,
          // Made up, as those of withoutSecrets.test.ts are.
          accessToken: '00Dxx0000000001!AQfake.session.for.tests_only',
        },
        {},
      );
      const err = (await conn.identity().catch((e: unknown) => e)) as Error;

      expect(err.message).toMatch(/oauth_token=<token> failed, reason: /);
      expect(err.stack).not.toContain('AQfake');
    } finally {
      org.closeAllConnections();
      org.close();
      broken.close();
    }
  });
});

describe('countRequests', () => {
  it("is the extension's own count, SOAP calls included", () => {
    expect(countRequests).toBe(live.countRequests);
  });
});

describe('the sf commands that load an org, counted with its first connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cliHidingTheToken();
  });

  const reading = (sfRequests?: number) =>
    vi.fn().mockResolvedValue({
      accessToken: LIVE_TOKEN,
      instanceUrl: 'https://example.my.salesforce.com',
      ...(sfRequests !== undefined ? { sfRequests } : {}),
    });

  it("starts the count of the org's first connection at its display and each command of the token's read", async () => {
    const org = await loadOrg('TARGET-DEV', reading(2));

    const sent = countRequests(makeConn(org));

    expect(sent()).toBe(3);
  });

  it('counts a display that ran twice to be read as the two requests it sent', async () => {
    mockAskSf.mockResolvedValue({
      ...printed(JSON.stringify({ result: { instanceUrl: 'https://example.my.salesforce.com' } })),
      runs: 2,
    });

    const org = await loadOrg('TARGET-DEV', reading(1));

    expect(countRequests(makeConn(org))()).toBe(3);
  });

  it('counts them once for the org loaded: a second connection of the same session starts at nothing', async () => {
    const org = await loadOrg('TARGET-DEV', reading(2));
    const first = countRequests(makeConn(org));

    const second = countRequests(makeConn(org));

    expect(first() + second()).toBe(3);
    expect(second()).toBe(0);
  });

  it('counts an org loaded again for its own load, and the display alone for a reader that runs no sf', async () => {
    const once = await loadOrg('TARGET-DEV', reading(2));
    const again = await loadOrg('TARGET-DEV', reading());

    expect(countRequests(makeConn(once))()).toBe(3);
    expect(countRequests(makeConn(again))()).toBe(1);
  });
});
