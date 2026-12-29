import type { RequestListener } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  companyProxy,
  ORG_HOST,
  orgOverTls,
  type CompanyProxy,
  type Served,
} from '../../test/companyProxy.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { jsforce, HttpProxyTransport } from './jsforceEntry.js';
import { sayingWhoAnswered } from './whoAnswered.js';

/*
 * A call whose connection is closed before its answer came whole settles. One
 * that does not holds the run that waits for it, and the timer jsforce sets on
 * each call keeps the command it was made by from ending for half an hour.
 */

/** How long jsforce waits for an answer before it gives a call up. */
const HALF_AN_HOUR_MS = 1_800_000;

/** What a call that never settles is said to be, long before a test runs out of time. */
const STILL_WAITING = 'still waiting';

describe('a call whose connection is dropped', () => {
  const served: Served[] = [];
  let timers: MockInstance<typeof setTimeout>;
  beforeEach(() => {
    timers = vi.spyOn(globalThis, 'setTimeout');
  });
  afterEach(() => {
    timers.mockRestore();
    for (const server of served.splice(0)) server.close();
  });

  /** The timers of jsforce no one has cleared. */
  function leftRunning(): number {
    return timers.mock.results.filter(
      ({ value }, n) =>
        timers.mock.calls[n]?.[1] === HALF_AN_HOUR_MS &&
        (value as { _destroyed?: boolean })._destroyed !== true,
    ).length;
  }

  /** What a call throws, sent once, to the org at `instanceUrl` through `proxy`. */
  async function thrown(
    method: 'POST' | 'GET',
    instanceUrl: string,
    { proxy, named = false }: { proxy?: CompanyProxy; named?: boolean } = {},
  ): Promise<unknown> {
    const address = proxy ? `http://127.0.0.1:${proxy.port}` : '';
    const conn = new jsforce.Connection({ instanceUrl, accessToken: 'token', version: '66.0' });
    conn._transport = new HttpProxyTransport(address);
    sayingWhoAnswered(conn, () =>
      named ? { namedBy: 'HTTPS_PROXY', address, signsIn: false } : undefined,
    );
    const call = conn.request(
      {
        method,
        url: '/services/data/v66.0/composite/sobjects',
        ...(method === 'POST' ? { body: '{}' } : {}),
      },
      { retry: { maxRetries: 0 } },
    );
    return Promise.race([
      call.then(
        () => 'answered',
        (err: unknown) => err,
      ),
      new Promise((resolve) => {
        setTimeout(() => resolve(STILL_WAITING), 3_000);
      }),
    ]);
  }

  it.each([
    ['named, that says nothing', [], true],
    ['named, that stops within its answer', ['HTTP/1.1 200 Conn'], true],
    ['nothing names, that says nothing', [], false],
    ['nothing names, that stops within its answer', ['HTTP/1.1 200 Conn'], false],
  ])('fails at once behind a proxy %s', async (_which, refusal, named) => {
    const proxy = await companyProxy(refusal);
    served.push(proxy);
    const err = await thrown('POST', `https://${ORG_HOST}`, { proxy, named });
    expect(err).toBeInstanceOf(Error);
    // The org never had it: an insert among them is sent again.
    expect(whatTheWriteLeft(err)).toBe('not-received');
    expect((err as Error).message).toContain(
      named
        ? `127.0.0.1:${proxy.port}, hung up without an answer.`
        : `${ORG_HOST} could not be reached`,
    );
    expect(leftRunning()).toBe(0);
  });

  const cutWithinItsLength: RequestListener = (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
    response.write('[{"success"');
    setTimeout(() => response.socket?.destroy(), 30);
  };
  const cutBetweenItsChunks: RequestListener = (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('[{"success"');
    setTimeout(() => response.socket?.destroy(), 30);
  };
  it.each([
    ['of a length it said', cutWithinItsLength],
    ['that comes in chunks', cutBetweenItsChunks],
  ])('fails when an answer %s is cut, as one whose write may be in', async (_which, answer) => {
    const org = await orgOverTls(answer);
    served.push(org);
    const proxy = await companyProxy([], { tunnelTo: org.port });
    served.push(proxy);
    for (const err of [
      await thrown('POST', `https://127.0.0.1:${org.port}`),
      await thrown('POST', `https://${ORG_HOST}`, { proxy, named: true }),
    ]) {
      expect(err).toMatchObject({ code: 'ECONNRESET' });
      expect((err as Error).message).toContain('cut before the end of the answer');
      expect(whatTheWriteLeft(err)).toBe('may-have-written');
    }
    expect(leftRunning()).toBe(0);
  });

  it('reads an answer that came whole, its connection closed after it', async () => {
    const org = await orgOverTls((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      response.end(JSON.stringify([{ success: true }]));
    });
    served.push(org);
    expect(await thrown('POST', `https://127.0.0.1:${org.port}`)).toBe('answered');
    expect(leftRunning()).toBe(0);
  });

  it('sends a read again when the answer it was refused with is cut, and gives the next one', async () => {
    let asked = 0;
    const org = await orgOverTls((_request, response) => {
      asked += 1;
      if (asked === 1) {
        response.writeHead(503, { 'content-type': 'text/plain', 'content-length': '500' });
        response.write('busy');
        setTimeout(() => response.socket?.destroy(), 30);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"asked":2}');
    });
    served.push(org);
    const conn = new jsforce.Connection({
      instanceUrl: `https://127.0.0.1:${org.port}`,
      accessToken: 'token',
      version: '66.0',
    });
    conn._transport = new HttpProxyTransport('');
    sayingWhoAnswered(conn, () => undefined);
    expect(
      await conn.request('/services/data/v66.0/limits', { retry: { minTimeout: 200 } }),
    ).toEqual({ asked: 2 });
  });
});
