import type { RequestListener } from 'node:http';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  orgOverTls,
  refusalPage,
  type Served,
} from '../../test/companyProxy.js';
import { shortWaits } from '../../test/droppingOrg.js';
import { throughTheEditorsProxy } from '../../test/editorsProxy.js';
import { inspectingProxy } from '../../test/inspectingProxy.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isNetworkError } from '../common/isNetworkError.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { proxiedConnection } from './proxiedConnection.js';
import { readEditorProxyBy } from './proxyFor.js';

const ACCOUNT = '001000000000001AAA';
const SENT = { success: true, id: ACCOUNT, errors: [] };

describe('a call of the panel, through the agent VS Code gives it', () => {
  const served: Served[] = [];
  /** What the org was sent, call by call: its method, and what it was asked. */
  let received: string[];
  /** How many of the first writes the org takes without their answer coming back. */
  let answersLost: number;
  beforeEach(() => {
    received = [];
    answersLost = 0;
    vi.stubGlobal('setTimeout', shortWaits());
  });
  afterEach(() => {
    readEditorProxyBy(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const server of served.splice(0)) server.close();
  });

  const answers: RequestListener = (request, response) => {
    request.resume();
    request.on('end', () => {
      const { method = '', url = '' } = request;
      received.push(method);
      if (method !== 'GET' && answersLost > 0) {
        answersLost -= 1;
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      const said = url.includes('/query')
        ? { totalSize: 1, done: true, records: [{ Id: ACCOUNT }] }
        : [SENT];
      response.end(JSON.stringify(said));
    });
  };

  const at = (port: number): string => `http://127.0.0.1:${port}`;

  async function proxyTo(refusal: readonly string[], opens = false): Promise<string> {
    let tunnelTo: number | undefined;
    if (opens) {
      const org = await orgOverTls(answers);
      served.push(org);
      tunnelTo = org.port;
    }
    const proxy = await companyProxy(refusal, tunnelTo === undefined ? {} : { tunnelTo });
    served.push(proxy);
    return at(proxy.port);
  }

  /** The panel's connection, its nth call sent to the proxy at the nth address, the last one from there on. */
  async function panel(...proxies: string[]): Promise<{ conn: Connection; asked: () => number }> {
    readEditorProxyBy(() => proxies[0]);
    const { asked } = throughTheEditorsProxy(
      (nth) => proxies[Math.min(nth, proxies.length - 1)] ?? '',
    );
    const conn = await proxiedConnection(
      {
        instanceUrl: `https://${ORG_HOST}`,
        accessToken: 'token',
        version: '66.0',
        orgName: 'DEV',
      },
      {},
    );
    return { conn, asked };
  }

  const create = (conn: Connection): Promise<unknown> =>
    conn.sobject('Account').create([{ Name: 'Acme' }]);
  const update = (conn: Connection): Promise<unknown> =>
    conn.sobject('Account').update([{ Id: ACCOUNT, Name: 'Acme' }]);
  const thrownBy = (call: Promise<unknown>): Promise<Error & Record<string, unknown>> =>
    call.then(
      () => expect.fail('the call was answered'),
      (err: unknown) => err as Error & Record<string, unknown>,
    );

  describe.each([
    ['takes no connection', async () => at(await closedPort())],
    ['hangs up before it answers', () => proxyTo([])],
    ['cannot reach the org', () => proxyTo([refusalPage('502 Bad Gateway', '<html></html>')])],
    ['waits for the org in vain', () => proxyTo([refusalPage('504 Gateway Timeout', '')])],
  ])('to a proxy that %s for a while', (_what, down) => {
    it('goes again until it gets through: a creation, made once, an update, a deletion, a read', async () => {
      const off = await down();
      const up = await proxyTo([], true);
      for (const [method, call] of [
        ['POST', create],
        ['PATCH', update],
        ['DELETE', (conn: Connection) => conn.sobject('Account').destroy([ACCOUNT])],
        ['GET', (conn: Connection) => conn.query('SELECT Id FROM Account')],
      ] as const) {
        received = [];
        vi.restoreAllMocks();
        const { conn, asked } = await panel(off, off, up);
        await call(conn);
        expect(asked(), method).toBeGreaterThanOrEqual(3);
        expect(
          received.filter((each) => each === method),
          method,
        ).toHaveLength(1);
      }
    });

    it('fails as a call the org never had once it went as often as it may', async () => {
      const { conn, asked } = await panel(await down());
      const err = await thrownBy(create(conn));
      expect(asked()).toBe(4);
      expect(whatTheWriteLeft(err)).toBe('not-received');
      // A module that kept its message alone reads the same.
      expect(whatTheWriteLeft(new Error(extractErrorMessage(err)))).toBe('not-received');
      expect(err.message).toContain('The proxy the "http.proxy" setting of VS Code names, http://');
      expect(err.message).not.toContain('Failed to establish');
    });
  });

  it('is known for a network that is down, and says what the proxy did', async () => {
    const off = at(await closedPort());
    const err = await thrownBy(create((await panel(off)).conn));
    expect(isNetworkError(err)).toBe(true);
    expect(err.message).toBe(
      `The proxy the "http.proxy" setting of VS Code names, ${off}, did not answer (connect ` +
        `ECONNREFUSED ${off.slice('http://'.length)}). Check that address, or empty the ` +
        '"http.proxy" setting of VS Code where this machine needs no proxy. Then try again.',
    );
  });

  it('never creates twice: its answer lost, a creation goes once, whatever the proxy does then', async () => {
    const up = await proxyTo([], true);
    answersLost = 1;
    const { conn, asked } = await panel(up, at(await closedPort()), up);
    expect(whatTheWriteLeft(await thrownBy(create(conn)))).toBe('may-have-written');
    expect(asked()).toBe(1);
    expect(received).toEqual(['POST']);
  });

  it('looks at what an update writes over before it goes again, its answer lost and the proxy down since', async () => {
    const up = await proxyTo([], true);
    answersLost = 1;
    const { conn } = await panel(up, at(await closedPort()), up);
    await update(conn);
    expect(received[0]).toBe('PATCH');
    expect(received.slice(1, -1)).not.toEqual([]);
    expect(new Set(received.slice(1, -1))).toEqual(new Set(['GET']));
  });

  it.each([
    ['asks who calls', '407 Proxy Authentication Required'],
    ['refuses the call', '403 Forbidden'],
  ])(
    'goes once to a proxy that %s, a creation, an update and a deletion',
    async (_what, status) => {
      const { conn, asked } = await panel(await proxyTo([refusalPage(status, '')]));
      for (const call of [
        create,
        update,
        (to: Connection) => to.sobject('Account').destroy(ACCOUNT),
      ]) {
        const before = asked();
        const err = await thrownBy(call(conn));
        expect(err['errorCode']).toBe('PROXY_REFUSED');
        expect(whatTheWriteLeft(err)).toBe('not-received');
        expect(asked()).toBe(before + 1);
      }
    },
  );

  it('goes once to a proxy whose certificate this machine does not trust, and says that', async () => {
    const proxy = await inspectingProxy({ secure: true, trusted: false });
    try {
      const { conn, asked } = await panel(proxy.url);
      const err = await thrownBy(create(conn));
      expect(err.message).toMatch(/^CERTIFICATE_NOT_TRUSTED: .*\(DEPTH_ZERO_SELF_SIGNED_CERT\)/);
      expect(whatTheWriteLeft(err)).toBe('not-written');
      expect(asked()).toBe(1);
    } finally {
      await proxy.close();
    }
  });
});
