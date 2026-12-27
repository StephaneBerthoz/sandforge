import { describe, expect, it } from 'vitest';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
} from '../src/test/companyProxy.js';
import { makeConn } from './sfSession.js';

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
});
