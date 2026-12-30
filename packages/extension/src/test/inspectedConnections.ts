import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectingProxy, type InspectingProxy } from './inspectingProxy.js';

/** What the cases below ask of a connection to an org. */
interface Connected {
  request(request: string | typeof CREATION, options: typeof ONCE): PromiseLike<unknown>;
}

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

/**
 * The cases a connection to {@link import('./companyProxy.js').ORG_HOST} holds,
 * made by `connect` through the proxy at an address, whoever makes it: the
 * panel, a command line. The proxy opens TLS itself on this machine: its
 * answer to the first bytes of a connection can be there before Node gives
 * that connection to the call it was opened for.
 */
export function holdsBehindAnInspectingProxy(
  connect: (proxyUrl: string) => Connected | Promise<Connected>,
): void {
  describe('through a proxy of this machine that opens TLS itself', () => {
    let proxy: InspectingProxy | undefined;
    afterEach(async () => {
      vi.restoreAllMocks();
      await proxy?.close();
      proxy = undefined;
    });

    it('reaches the org over a connection whose answer came first', async () => {
      proxy = await inspectingProxy();
      const conn = await connect(proxy.url);
      busyAsTlsBegins();
      expect(await conn.request('/services/data', ONCE)).toEqual({ served: 1 });
      expect(await conn.request(CREATION, ONCE)).toEqual({ served: 2 });
    });

    it('loses none of 200 connections in a row', async () => {
      proxy = await inspectingProxy();
      const conn = await connect(proxy.url);
      const lost: string[] = [];
      for (let sent = 0; sent < 200; sent++) {
        await conn.request(CREATION, ONCE).then(undefined, (err: Error) => lost.push(err.message));
      }
      expect(lost).toEqual([]);
      expect(await proxy.served()).toBe(200);
    });

    it.each([
      ['that asks for a user and a password', { user: 'jane:s3cret' }],
      ['called over TLS', { secure: true }],
      ['called over TLS, that asks for both', { secure: true, user: 'jane.doe:s%23%40cret' }],
      ['at an IPv6 address', { host: '::1' }],
      ['at an IPv6 address, called over TLS', { host: '::1', secure: true }],
    ])('reaches the org behind one %s', async (_which, options) => {
      proxy = await inspectingProxy(options);
      const conn = await connect(proxy.url);
      busyAsTlsBegins();
      expect(await conn.request(CREATION, ONCE)).toEqual({ served: 1 });
    });
  });
}
