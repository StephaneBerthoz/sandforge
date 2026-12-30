import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeConn } from '../../../cli/sfSession.js';
import { ORG_HOST } from '../../test/companyProxy.js';
import { inspectingProxy, type InspectingProxy } from '../../test/inspectingProxy.js';
import { holdsNoEarlierAnswer } from './freshConnection.js';
import { proxiedConnection } from './proxiedConnection.js';

/*
 * The connections of the product through a proxy of this machine that opens
 * TLS itself: its answer to the first bytes of a connection can be there
 * before Node gives that connection to the call it was opened for.
 */

const instanceUrl = `https://${ORG_HOST}`;

/** A connection of the panel, and one of the command lines, through `proxy`. */
const CONNECTIONS = {
  'the panel': (proxy: InspectingProxy) =>
    proxiedConnection(
      { instanceUrl, accessToken: 'token', version: '66.0' },
      { HTTPS_PROXY: proxy.url },
    ),
  'a command line': (proxy: InspectingProxy) =>
    Promise.resolve(
      makeConn(
        { alias: 'DEV', username: 'dev@example.test', accessToken: 'token', instanceUrl },
        { HTTPS_PROXY: proxy.url },
      ),
    ),
};
const EACH = Object.entries(CONNECTIONS);

/** A call sent once, whatever becomes of it. */
const ONCE = { retry: { maxRetries: 0 } };
const CREATION = {
  method: 'POST',
  url: '/services/data/v66.0/composite/sobjects',
  body: '{}',
} as const;

/** Have this machine do something else for 20 ms each time TLS begins over a connection. */
function busyAsTlsBegins(): void {
  const nothing = new Int32Array(new SharedArrayBuffer(4));
  const { connect } = tls;
  vi.spyOn(tls, 'connect').mockImplementation(((...given: Parameters<typeof connect>) => {
    const socket = connect(...given);
    Atomics.wait(nothing, 0, 0, 20);
    return socket;
  }) as typeof connect);
}

describe('a call through a proxy of this machine that opens TLS itself', () => {
  let proxy: InspectingProxy | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    await proxy?.close();
    proxy = undefined;
  });

  it.each(EACH)(
    'reaches the org over a connection of %s whose answer came first',
    async (_whose, connect) => {
      proxy = await inspectingProxy();
      const conn = await connect(proxy);
      busyAsTlsBegins();
      expect(await conn.request('/services/data', ONCE)).toEqual({ served: 1 });
      expect(await conn.request(CREATION, ONCE)).toEqual({ served: 2 });
    },
  );

  it.each(EACH)('loses none of 200 connections of %s in a row', async (_whose, connect) => {
    proxy = await inspectingProxy();
    const conn = await connect(proxy);
    const lost: string[] = [];
    for (let sent = 0; sent < 200; sent++) {
      await conn.request(CREATION, ONCE).catch((err: Error) => lost.push(err.message));
    }
    expect(lost).toEqual([]);
    expect(await proxy.served()).toBe(200);
  });

  /** Each connection behind each proxy: its name, the proxy's, and how it listens. */
  const BEHIND = EACH.flatMap(([whose, connect]) =>
    (
      [
        ['that asks for a user and a password', { user: 'jane:s3cret' }],
        ['called over TLS', { secure: true }],
        ['called over TLS, that asks for both', { secure: true, user: 'jane.doe:s%23%40cret' }],
        ['at an IPv6 address', { host: '::1' }],
        ['at an IPv6 address, called over TLS', { host: '::1', secure: true }],
      ] as const
    ).map(([which, options]) => ({ whose, which, connect, options })),
  );
  it.each(BEHIND)('reaches the org from $whose behind one $which', async ({ connect, options }) => {
    proxy = await inspectingProxy(options);
    const conn = await connect(proxy);
    busyAsTlsBegins();
    expect(await conn.request(CREATION, ONCE)).toEqual({ served: 1 });
  });
});

describe('what Node is told of the bytes that wait on a connection', () => {
  /** A connection with bytes waiting on it, as Node keeps one. */
  class Waiting extends EventEmitter {
    readonly _handle = {
      waiting: true,
      hasPendingRead(): boolean {
        return this.waiting;
      },
    };
  }

  it('is that none is an earlier answer until one came, then what the connection says', () => {
    const socket = new Waiting();
    let answered = false;
    holdsNoEarlierAnswer(socket as unknown as Socket, () => answered);
    socket.emit('connect');
    expect(socket._handle.hasPendingRead()).toBe(false);
    // Kept for another call from here on: what waits on it would be read as that one's answer.
    answered = true;
    expect(socket._handle.hasPendingRead()).toBe(true);
    socket._handle.waiting = false;
    expect(socket._handle.hasPendingRead()).toBe(false);
  });

  it('is nothing where Node does not ask', () => {
    const socket = Object.assign(new EventEmitter(), { _handle: {} });
    holdsNoEarlierAnswer(socket as unknown as Socket, () => false);
    expect(() => socket.emit('connect')).not.toThrow();
    expect(socket._handle).toEqual({});
  });
});
