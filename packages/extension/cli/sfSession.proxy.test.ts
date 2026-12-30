import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orgNotReachedOf } from '../src/core/common/orgNotReached.js';
import { forgetRefusedSessions, refusedSession } from '../src/core/connection/refusedSession.js';
import { resetSfReading } from '../src/core/connection/sfRun.js';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
  type Served,
} from '../src/test/companyProxy.js';
import { inspectingProxy } from '../src/test/inspectingProxy.js';
import { holdsBehindAnInspectingProxy } from '../src/test/inspectedConnections.js';
import { stubSf, type StubSf } from '../src/test/stubSf.js';
import { SfSessionError } from './sfFailure.js';
import { loadOrg, makeConn } from './sfSession.js';

/*
 * The connections of the command lines, which are made apart from the panel's
 * (`core/connection/whoAnswered.test.ts`), say who answered a call alike.
 */

/** What a call of a command throws, through what `env` names. */
function thrownThrough(env: NodeJS.ProcessEnv): Promise<unknown> {
  const org = { alias: 'DEV', username: 'dev@example.test', accessToken: 'token' };
  return makeConn({ ...org, instanceUrl: `https://${ORG_HOST}` }, env)
    .request('/services/data/v66.0', { retry: { maxRetries: 0 } })
    .then(
      () => 'the call was answered',
      (err: unknown) => err,
    );
}

const PAGE = '<html><head><title>Maintenance</title></head><body>Back soon</body></html>';

describe('makeConn', () => {
  it('says the proxy that refused a call, and none of its user nor its password', async () => {
    const proxy = await companyProxy([refusalPage('407 Proxy Authentication Required', PAGE)]);
    try {
      const err = await thrownThrough({
        HTTPS_PROXY: `http://jane:s3cret@127.0.0.1:${proxy.port}`,
      });
      expect(String((err as Error).message)).toMatch(
        /^PROXY_REFUSED: The proxy HTTPS_PROXY names, http:\/\/127\.0\.0\.1:\d+, refused the call/,
      );
      expect((err as Error).message).not.toMatch(/jane|s3cret|<html/);
    } finally {
      proxy.close();
    }
  });

  it('says a page the org answers, a working proxy never named', async () => {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(503, { 'content-type': 'text/html' });
      response.end(PAGE);
    });
    const proxy = await companyProxy([], { tunnelTo: org.port });
    try {
      const err = await thrownThrough({ HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` });
      expect((err as Error).message).toMatch(/^HTTP 503 Service Unavailable, with a web page/);
      expect((err as Error).message).not.toMatch(/proxy/i);
    } finally {
      proxy.close();
      org.close();
    }
  });

  it('says the proxy that does not answer', async () => {
    const port = await closedPort();
    expect(await thrownThrough({ HTTPS_PROXY: `http://127.0.0.1:${port}` })).toMatchObject({
      code: 'ECONNREFUSED',
      said: expect.stringContaining('did not answer') as unknown,
    });
  });

  holdsBehindAnInspectingProxy((proxyUrl) => {
    const org = { alias: 'DEV', username: 'dev@example.test', accessToken: 'token' };
    return makeConn({ ...org, instanceUrl: `https://${ORG_HOST}` }, { HTTPS_PROXY: proxyUrl });
  });
});

/*
 * sf waits half a minute for a network that is down, for each of its commands,
 * then gives the session it had stored with a warning, or says of a scratch
 * org that its Dev Hub holds no information about it.
 */
describe('loadOrg, where sf could not reach Salesforce', () => {
  let folder: string;

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-not-reached-'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  /** An `sf` that answers as `body` says, behind the proxy at `port`; `noProxy` in NO_PROXY. */
  function behind(port: number, body: string, noProxy = ''): StubSf {
    const stub = stubSf(join(folder, 'bin'), body);
    vi.stubEnv('PATH', stub.path);
    for (const name of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'no_proxy']) {
      vi.stubEnv(name, undefined);
    }
    vi.stubEnv('HTTPS_PROXY', `http://jane:s3cret@127.0.0.1:${port}`);
    vi.stubEnv('NO_PROXY', noProxy);
    return stub;
  }

  /** What sf answers of an org whose session it could not renew, and for what reason. */
  const notRenewed = (connectedStatus: string, instanceUrl = `https://${ORG_HOST}`): string => `
    print(line.startsWith('org auth')
      ? { status: 0, result: { accessToken: 'stored-token' },
          warnings: ['Unable to refresh auth for org. Access token may be stale.'] }
      : { status: 0, result: { username: 'dev@example.test',
            instanceUrl: '${instanceUrl}', connectedStatus: '${connectedStatus}' },
          warnings: ['unable to refresh auth for org'] });
  `;

  /** What sf answers of a scratch org whose Dev Hub it could not ask. */
  const NO_SCRATCH_INFO = `
    print({ status: 1, name: 'NoScratchInfo', exitCode: 1,
      message: 'No information for scratch org with ID 00D000000000001 found in Dev Hub hub@example.test.' });
    process.exitCode = 1;
  `;

  const refusalOf = (): Promise<SfSessionError> =>
    loadOrg('DEV').then(
      () => expect.fail('the org was loaded'),
      (err: unknown) => err as SfSessionError,
    );

  it('says the proxy that refuses, and asks sf for no token it would wait as long for', async () => {
    const proxy = await companyProxy([refusalPage('407 Proxy Authentication Required', PAGE)]);
    try {
      const sf = behind(proxy.port, notRenewed('fetch failed'));

      const refusal = await refusalOf();

      expect(refusal).toBeInstanceOf(SfSessionError);
      expect(refusal.code).toBe('PROXY_REFUSED');
      expect(refusal.message).toBe(
        `DEV was not reached. The proxy HTTPS_PROXY names, http://127.0.0.1:${proxy.port}, ` +
          `refused the call to ${ORG_HOST}: it did not take the user and the password it was ` +
          'given (HTTP 407 Proxy Authentication Required). Check the user and the password in ' +
          'HTTPS_PROXY, each special character as its %XX code, or name a proxy there that takes ' +
          'this machine without them. Then try again. Nothing was read from DEV.',
      );
      // What doctor says it from, the org named its own way.
      expect(orgNotReachedOf(refusal)?.said).toMatch(/^The proxy HTTPS_PROXY names/);
      expect(sf.starts()).toEqual(['org display --target-org DEV --json']);
    } finally {
      proxy.close();
    }
  });

  it('says the proxy that is down, under the code of an org not reached', async () => {
    behind(await closedPort(), notRenewed('fetch failed'));

    const refusal = await refusalOf();

    expect(refusal.code).toBe('ORG_TEMPORARILY_UNREACHABLE');
    expect(refusal.message).toMatch(
      /^DEV was not reached\. The proxy HTTPS_PROXY names, .* did not answer \(connect ECONNREFUSED/,
    );
  });

  it.each([
    ['gave the session it had stored', 'jane.doe:s3#cret', notRenewed('ENOTFOUND')],
    [
      'printed a stack, as Node throws on the address',
      'jane.doe:50%cret',
      `process.stderr.write('node:internal/url:1\\n\\nURIError: URI malformed\\n    at decodeURIComponent\\n');
       process.exitCode = 1;`,
    ],
  ])(
    'says the address of the proxy nothing can read, where sf %s',
    async (_said, user, answered) => {
      const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
      try {
        behind(proxy.port, answered);
        vi.stubEnv('HTTPS_PROXY', `http://${user}@127.0.0.1:${proxy.port}`);

        const refusal = await refusalOf();

        expect(refusal.code).toBe('ORG_TEMPORARILY_UNREACHABLE');
        expect(refusal.message).toMatch(
          /^DEV was not reached\. The proxy HTTPS_PROXY names, http:\/\/127\.0\.0\.1:\d+, was not called: /,
        );
        expect(refusal.message).toContain('%23 for #');
        expect(refusal.message).not.toMatch(/jane|doe|cret|malformed/);
        expect(proxy.asked).toEqual([]);
      } finally {
        proxy.close();
      }
    },
  );

  it('leaves a login that ended to the sign-in, whatever the network does', async () => {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end('[{"message":"Session expired","errorCode":"INVALID_SESSION_ID"}]');
    });
    const proxy = await companyProxy([], { tunnelTo: org.port });
    try {
      const sf = behind(proxy.port, notRenewed('expired access/refresh token'));

      const refusal = await refusalOf();

      expect(refusal.code).toBe('SESSION_REFUSED');
      expect(refusal.message).toContain('Sign in to it again');
      expect(sf.starts()).toHaveLength(2);
      expect(proxy.asked).toEqual([`${ORG_HOST}:443`]);
    } finally {
      proxy.close();
      org.close();
    }
  });

  /** An org SandForge reaches past the proxy, NO_PROXY naming it, that answers `status` to its session. */
  async function orgPastTheProxy(status: 200 | 401): Promise<Served & { url: string }> {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        status === 200 ? '[]' : '[{"message":"Session expired","errorCode":"INVALID_SESSION_ID"}]',
      );
    });
    return { ...org, url: `https://127.0.0.1:${org.port}` };
  }

  // What sf says of a session it could not renew: its own word for a page, or the network's.
  it.each(['Bad Response', 'fetch failed'])(
    'names the proxy that refuses sf alone, NO_PROXY naming an org that ended the session (%s)',
    async (connectedStatus) => {
      const org = await orgPastTheProxy(401);
      const proxy = await companyProxy([refusalPage('407 Proxy Authentication Required', PAGE)]);
      try {
        behind(proxy.port, notRenewed(connectedStatus, org.url), '127.0.0.1');

        const refusal = await refusalOf();

        expect(refusal.code).toBe('PROXY_REFUSED');
        expect(refusal.message).toBe(
          'DEV refused the session sf holds for it (INVALID_SESSION_ID: Session expired), and sf ' +
            `could not renew it. The proxy HTTPS_PROXY names, http://127.0.0.1:${proxy.port}, ` +
            `refused the call to 127.0.0.1:${org.port}: it did not take the user and the password ` +
            'it was given (HTTP 407 Proxy Authentication Required). sf goes through the proxy ' +
            'whatever NO_PROXY names. Check the user and the password in HTTPS_PROXY, each special ' +
            'character as its %XX code, or name a proxy there that takes this machine without ' +
            'them. Then try again. Nothing was read from DEV.',
        );
        expect(orgNotReachedOf(refusal)?.said).toContain(
          'sf goes through the proxy whatever NO_PROXY',
        );
        expect(proxy.asked).toEqual([`127.0.0.1:${org.port}`]);
      } finally {
        proxy.close();
        org.close();
      }
    },
  );

  it('names the proxy that is down for sf alone, under the code of an org not reached', async () => {
    const org = await orgPastTheProxy(401);
    try {
      behind(await closedPort(), notRenewed('ECONNREFUSED', org.url), '127.0.0.1');

      const refusal = await refusalOf();

      expect(refusal.code).toBe('ORG_TEMPORARILY_UNREACHABLE');
      expect(refusal.message).toMatch(
        /^DEV refused the session .* did not answer \(connect ECONNREFUSED .*\)\. sf goes through the proxy whatever NO_PROXY names\. Check that address/,
      );
    } finally {
      org.close();
    }
  });

  it('names the proxy that refuses sf alone where sf gives no session at all', async () => {
    const org = await orgPastTheProxy(200);
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      behind(
        proxy.port,
        `if (line.startsWith('org auth')) {
           print({ status: 1, name: 'FetchError', message: 'fetch failed' });
           process.exitCode = 1;
         } else {
           print({ status: 0, result: { username: 'dev@example.test', instanceUrl: '${org.url}',
             connectedStatus: 'Connected' } });
         }`,
        '127.0.0.1',
      );

      const refusal = await refusalOf();

      expect(refusal.code).toBe('PROXY_REFUSED');
      expect(refusal.message).toMatch(
        /^DEV was not reached\. The proxy .* \(HTTP 403 Forbidden\)\. sf goes through the proxy whatever NO_PROXY names\. Ask whoever runs/,
      );
    } finally {
      proxy.close();
      org.close();
    }
  });

  it.each([
    ['the login ended', 401, 'expired access/refresh token', 'SESSION_REFUSED'],
    ['the org takes the session', 200, 'fetch failed', 'stored-token'],
  ] as const)('asks nothing of that proxy where %s', async (_when, status, connected, ends) => {
    const org = await orgPastTheProxy(status);
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      behind(proxy.port, notRenewed(connected, org.url), '127.0.0.1');

      const ended = await loadOrg('DEV').then(
        (loaded) => loaded.accessToken,
        (err: unknown) => (err as SfSessionError).code,
      );

      expect(ended).toBe(ends);
      expect(proxy.asked).toEqual([]);
    } finally {
      proxy.close();
      org.close();
    }
  });

  it('goes on with the stored session where the org answers and sf alone could not reach it', async () => {
    const answered: number[] = [];
    const org = await orgOverTls((request, response) => {
      const status = request.headers.authorization === 'Bearer stored-token' ? 200 : 401;
      answered.push(status);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        status === 200
          ? '[]'
          : '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]',
      );
    });
    const proxy = await companyProxy([], { tunnelTo: org.port });
    forgetRefusedSessions();
    try {
      behind(proxy.port, notRenewed('fetch failed'));

      expect((await loadOrg('DEV')).accessToken).toBe('stored-token');
      // The call that asks who answers has no session: refused, it ended none,
      // or the command would close on a session its org stopped taking.
      expect(answered).toEqual([401, 200]);
      expect(refusedSession()).toBeUndefined();
    } finally {
      proxy.close();
      org.close();
    }
  });

  it('says why a scratch org has no information, through the proxy sf takes whatever NO_PROXY names', async () => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      behind(proxy.port, NO_SCRATCH_INFO, 'salesforce.com');

      const refusal = await refusalOf();

      expect(refusal.code).toBe('PROXY_REFUSED');
      expect(refusal.message).toMatch(
        /^DEV was not reached\. The proxy .* refused the call to login\.salesforce\.com \(HTTP 403 Forbidden\)\. sf goes through the proxy whatever NO_PROXY names\. /,
      );
      expect(proxy.asked).toEqual(['login.salesforce.com:443']);
    } finally {
      proxy.close();
    }
  });

  it('says the proxy whose page is all sf has to say of its failure', async () => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    try {
      behind(
        proxy.port,
        `print({ status: 1, name: 'ERROR_HTTP_403', message: ${JSON.stringify(PAGE)} });
         process.exitCode = 1;`,
      );
      expect((await refusalOf()).message).toMatch(
        /^DEV was not reached\. The proxy .* refused the call to login\.salesforce\.com \(HTTP 403/,
      );
    } finally {
      proxy.close();
    }
  });

  it('says the certificate that kept the Dev Hub of a scratch org from answering sf', async () => {
    const proxy = await inspectingProxy({ trusted: false });
    try {
      behind(Number(new URL(proxy.url).port), NO_SCRATCH_INFO);

      const refusal = await refusalOf();

      expect(refusal.code).toBe('CERTIFICATE_NOT_TRUSTED');
      expect(refusal.message).toMatch(
        /^DEV was not reached\. The certificate presented for DEV is not recognized .*NODE_EXTRA_CA_CERTS/,
      );
    } finally {
      await proxy.close();
    }
  });

  it("keeps sf's own words of a scratch org where the network answers", async () => {
    const salesforce = await orgOverTls((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('[]');
    }, 'login.salesforce.com');
    const proxy = await companyProxy([], { tunnelTo: salesforce.port });
    try {
      behind(proxy.port, NO_SCRATCH_INFO);

      expect((await refusalOf()).message).toMatch(
        /^sf could not show DEV: No information for scratch org with ID/,
      );
    } finally {
      proxy.close();
      salesforce.close();
    }
  });
});
