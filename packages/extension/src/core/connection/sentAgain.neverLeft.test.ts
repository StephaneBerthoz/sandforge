import type { RequestListener } from 'node:http';
import { connect, createServer, type AddressInfo } from 'node:net';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
  type Served,
} from '../../test/companyProxy.js';
import { shortWaits } from '../../test/droppingOrg.js';
import { inspectingProxy } from '../../test/inspectingProxy.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isNetworkError } from '../common/isNetworkError.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { inItsOwnRun, stopsThisRun } from '../engine/runStop.js';
import { sentAgainByItsSender } from '../engine/sameSentTwice.js';
import { proxiedConnection } from './proxiedConnection.js';

/*
 * A call whose connection failed before anything of it was sent: the org
 * holds nothing of it, whatever it was to create.
 */

const SENT = { success: true, id: '001000000000001AAA', errors: [] };

describe('a creation whose connection fails before it is sent', () => {
  const served: Served[] = [];
  /** What the org was asked to create, call by call. */
  let created: string[];
  beforeEach(() => {
    created = [];
    vi.stubGlobal('setTimeout', shortWaits());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const server of served.splice(0)) server.close();
  });

  const creates: RequestListener = (request, response) => {
    request.setEncoding('utf8');
    let body = '';
    request.on('data', (part: string) => (body += part));
    request.on('end', () => {
      created.push(body);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify([SENT]));
    });
  };

  async function orgAnswering(answer: RequestListener = creates): Promise<number> {
    const org = await orgOverTls(answer);
    served.push(org);
    return org.port;
  }

  /** A connection of the product to the org at `port`, through a proxy whose first `cut` tunnels close. */
  async function throughAProxy(port: number, cut: number) {
    const proxy = await companyProxy([], { tunnelTo: port, cut });
    served.push(proxy);
    return { proxy, conn: await connected(`https://${ORG_HOST}`, proxy.port) };
  }

  const connected = (instanceUrl: string, proxy?: number): Promise<Connection> =>
    proxiedConnection(
      { instanceUrl, accessToken: 'token', version: '66.0' },
      proxy === undefined ? {} : { HTTPS_PROXY: `http://jane:s3cret@127.0.0.1:${proxy}` },
    );

  const create = (conn: Connection): Promise<unknown> =>
    conn.sobject('Account').create([{ Name: 'Acme' }]);
  const thrownBy = (call: Promise<unknown>): Promise<Error & Record<string, unknown>> =>
    call.then(
      () => expect.fail('the call was answered'),
      (err: unknown) => err as Error & Record<string, unknown>,
    );

  it('goes again behind a proxy that closes the connection first, and creates once', async () => {
    const { conn, proxy } = await throughAProxy(await orgAnswering(), 2);
    expect(await create(conn)).toEqual([SENT]);
    expect(proxy.asked).toHaveLength(3);
    expect(created).toHaveLength(1);
  });

  it('goes again to an org that closes the connection first, with no proxy', async () => {
    const port = await orgAnswering();
    let cut = 1;
    const relay = createServer((client) => {
      client.on('error', () => client.destroy());
      if (cut > 0) {
        cut -= 1;
        client.once('data', () => client.destroy());
        return;
      }
      const org = connect(port, '127.0.0.1');
      client.pipe(org).pipe(client);
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const at = (relay.address() as AddressInfo).port;
    served.push({ port: at, close: () => void relay.close() });
    expect(await create(await connected(`https://127.0.0.1:${at}`))).toEqual([SENT]);
    expect(cut).toBe(0);
    expect(created).toHaveLength(1);
  });

  it('says it never left when every connection fails so, and what to do', async () => {
    const { conn, proxy } = await throughAProxy(await orgAnswering(), 9);
    const err = await thrownBy(create(conn));
    expect(err.message).toBe(
      `The connection to ${ORG_HOST} was lost before the call was sent: the org never had it. Try ` +
        'again in a moment. If it says so again, ask whoever runs the proxy HTTPS_PROXY names, ' +
        `http://127.0.0.1:${proxy.port}, why it closes connections to *.salesforce.com.`,
    );
    expect(whatTheWriteLeft(err)).toBe('not-received');
    // A module that kept its message alone reads the same.
    expect(whatTheWriteLeft(new Error(extractErrorMessage(err)))).toBe('not-received');
    expect(isNetworkError(err)).toBe(true);
    expect(proxy.asked).toHaveLength(4);
    // The next one goes once: the network is gone for good, until it answers.
    await thrownBy(create(conn));
    expect(proxy.asked).toHaveLength(5);
    expect(created).toEqual([]);
  });

  it('goes once when its sender sends it again, or asks for one send', async () => {
    const { conn, proxy } = await throughAProxy(await orgAnswering(), 9);
    await thrownBy(sentAgainByItsSender(() => create(conn)));
    expect(proxy.asked).toHaveLength(1);
    const call = { method: 'POST', url: '/services/data/v66.0/composite', body: '{}' } as const;
    await thrownBy(conn.request(call, { retry: { maxRetries: 0 } }));
    expect(proxy.asked).toHaveLength(2);
  });

  it('does not go again once its run is stopped', async () => {
    const { conn, proxy } = await throughAProxy(await orgAnswering(), 9);
    await inItsOwnRun(async () => {
      stopsThisRun(() => proxy.asked.length > 0);
      await thrownBy(create(conn));
    });
    expect(proxy.asked).toHaveLength(1);
  });

  it('goes once when the org had it, its answer lost, and may have created it', async () => {
    const port = await orgAnswering((request) => {
      request.resume();
      request.on('end', () => {
        created.push('');
        request.socket.destroy();
      });
    });
    for (const { conn } of [
      await throughAProxy(port, 0),
      { conn: await connected(`https://127.0.0.1:${port}`) },
    ]) {
      created = [];
      expect(whatTheWriteLeft(await thrownBy(create(conn)))).toBe('may-have-written');
      expect(created).toHaveLength(1);
    }
  });

  it('goes once to a proxy that refuses it, and to one whose address nothing can read', async () => {
    const proxy = await companyProxy([refusalPage('403 Forbidden', '')]);
    served.push(proxy);
    const refused = await thrownBy(create(await connected(`https://${ORG_HOST}`, proxy.port)));
    expect(refused['errorCode']).toBe('PROXY_REFUSED');
    expect(proxy.asked).toHaveLength(1);
    vi.stubGlobal('setTimeout', vi.fn(setTimeout));
    const conn = await proxiedConnection(
      { instanceUrl: `https://${ORG_HOST}`, accessToken: 'token', version: '66.0' },
      { HTTPS_PROXY: `http://jane:s3#cret@127.0.0.1:${proxy.port}` },
    );
    expect((await thrownBy(create(conn))).message).toContain('was not called');
    await expect(conn.sobject('Account').destroy([SENT.id])).rejects.toThrow('was not called');
    expect(setTimeout).not.toHaveBeenCalled();
    expect(proxy.asked).toHaveLength(1);
  });

  it('says a certificate this machine does not know, wrote nothing, and is not sent to who holds it', async () => {
    const proxy = await inspectingProxy({ trusted: false });
    try {
      const conn = await proxiedConnection(
        { instanceUrl: `https://${ORG_HOST}`, accessToken: 'token', version: '66.0' },
        { HTTPS_PROXY: proxy.url },
      );
      const err = await thrownBy(create(conn));
      expect(err.message).toMatch(/^CERTIFICATE_NOT_TRUSTED: The certificate presented for /);
      expect(whatTheWriteLeft(err)).toBe('not-written');
      expect(whatTheWriteLeft(new Error('Not created.', { cause: err }))).toBe('not-written');
      expect(await proxy.served()).toBe(0);
    } finally {
      await proxy.close();
    }
  });
});
