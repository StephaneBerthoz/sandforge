import { afterEach, describe, expect, it } from 'vitest';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
  type Served,
} from '../../test/companyProxy.js';
import { proxiedConnection } from './proxiedConnection.js';
import { whyNotReached } from './whyNotReached.js';

const PAGE = '<html><body>Denied</body></html>';

describe('whyNotReached', () => {
  const open: Served[] = [];

  afterEach(() => {
    for (const served of open.splice(0)) served.close();
  });

  /** Why the org is not reached through the proxy at `port`. */
  async function through(port: number, timeoutMs?: number): ReturnType<typeof whyNotReached> {
    const conn = await proxiedConnection(
      { instanceUrl: `https://${ORG_HOST}` },
      { HTTPS_PROXY: `http://127.0.0.1:${port}` },
    );
    return whyNotReached(conn, timeoutMs);
  }

  /** An org that answers every call as told, behind a proxy that opens its tunnels. */
  async function org(answer: Parameters<typeof orgOverTls>[0]): Promise<number> {
    const served = await orgOverTls(answer);
    const proxy = await companyProxy([], { tunnelTo: served.port });
    open.push(proxy, served);
    return proxy.port;
  }

  it('is nothing for an org that answers, a refusal or a failure of its own among them, asked once with no session', async () => {
    const asked: string[] = [];
    let status = 0;
    const port = await org((request, response) => {
      asked.push(
        `${request.method} ${request.url} ${request.headers.authorization ?? 'no session'}`,
      );
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end('[]');
    });
    for (status of [200, 401, 503]) {
      expect(await through(port), String(status)).toBeUndefined();
    }
    expect(asked).toEqual(Array(3).fill('GET /services/data no session'));
  });

  it('is the proxy that refuses the call, or does not answer it', async () => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', PAGE)]);
    open.push(proxy);
    expect((await through(proxy.port))?.said).toMatch(
      /^The proxy HTTPS_PROXY names, .* refused the call to acme--dev\..* \(HTTP 403/,
    );
    expect((await through(await closedPort()))?.said).toMatch(
      /did not answer \(connect ECONNREFUSED/,
    );
  });

  it('is an org that says nothing within its limit', async () => {
    const port = await org(() => undefined);

    expect(await through(port, 200)).toMatchObject({
      said: `${ORG_HOST} did not answer within 0.2 s.`,
      fix: expect.stringMatching(/^Check the network of this machine/) as unknown,
      code: 'ETIMEDOUT',
    });
  });
});
