/**
 * A proxy of this machine that opens TLS itself, as the agent a company
 * installs on each machine to inspect what leaves it: it says yes to a
 * CONNECT, then answers in the place of the org under a certificate of its
 * own, which this process trusts until it is closed.
 *
 * It runs on a thread of its own. In the thread of the test, nothing it
 * answers could come before the test is done with what it is at, and a call
 * whose answer comes sooner than Node expects is what it is here for.
 */

import tls from 'node:tls';
import { Worker } from 'node:worker_threads';
import { selfSigned } from './companyProxy.js';

/** Named by Node 24, which runs the tests, and not yet by the types the extension is built on. */
const { getCACertificates, setDefaultCACertificates } = tls as unknown as {
  getCACertificates: (type: 'default') => string[];
  setDefaultCACertificates: (certificates: string[]) => void;
};

/** What the thread runs. It is given its certificate, so that this process can trust it. */
const PROXY = `
  const { parentPort, workerData } = require('node:worker_threads');
  const http = require('node:http');
  const https = require('node:https');
  const tls = require('node:tls');
  const { key, cert, host, secure, user } = workerData;
  let served = 0;
  const org = https.createServer({ key, cert }, (request, response) => {
    served += 1;
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ served }));
  });
  const proxy = http.createServer();
  const signsIn = user && 'Basic ' + Buffer.from(decodeURIComponent(user)).toString('base64');
  proxy.on('connect', (request, client) => {
    client.on('error', () => client.destroy());
    if (signsIn && request.headers['proxy-authorization'] !== signsIn) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\\r\\nconnection: close\\r\\n\\r\\n');
      return;
    }
    client.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
    org.emit('connection', client);
  });
  const server = secure
    ? tls.createServer({ key, cert, ALPNProtocols: ['http/1.1'] }, (client) =>
        proxy.emit('connection', client))
    : proxy;
  parentPort.on('message', () => parentPort.postMessage(served));
  server.listen(0, host, () => parentPort.postMessage(server.address().port));
`;

/** Such a proxy, listening. */
export interface InspectingProxy {
  /** Its address, as HTTPS_PROXY names it. */
  readonly url: string;
  /** Its certificate, as the file NODE_EXTRA_CA_CERTS names holds one. */
  readonly cert: string;
  /** How many calls came to it whole. */
  served: () => Promise<number>;
  close: () => Promise<void>;
}

/**
 * Such a proxy, whose certificate is good for `ORG_HOST` (`companyProxy.ts`).
 *
 * @param options.host - Where it listens: `127.0.0.1` unless told otherwise.
 * @param options.secure - Whether it is itself called over TLS, `https://`: it
 *   then hangs up on who offers it another protocol than its own.
 * @param options.user - The `user:password` it asks for, as its address
 *   writes it; none by default.
 * @param options.trusted - Whether this process trusts its certificate, as it
 *   does unless told otherwise.
 * @param options.certificate - What its certificate is good for, another host
 *   or a day gone, as `selfSigned` takes it.
 */
export async function inspectingProxy(
  options: {
    host?: string;
    secure?: boolean;
    user?: string;
    trusted?: boolean;
    certificate?: Parameters<typeof selfSigned>[0];
  } = {},
): Promise<InspectingProxy> {
  const { host = '127.0.0.1', secure = false, user, trusted = true } = options;
  const { key, cert } = selfSigned(options.certificate);
  const before = getCACertificates('default');
  if (trusted) setDefaultCACertificates([...before, cert]);
  const thread = new Worker(PROXY, { eval: true, workerData: { key, cert, host, secure, user } });
  const said = (): Promise<number> =>
    new Promise((resolve, reject) => {
      thread.once('error', reject);
      thread.once('message', (value: number) => {
        thread.off('error', reject);
        resolve(value);
      });
    });
  const port = await said();
  const at = host.includes(':') ? `[${host}]` : host;
  return {
    url: `${secure ? 'https' : 'http'}://${user === undefined ? '' : `${user}@`}${at}:${port}`,
    cert,
    served: () => {
      const answer = said();
      thread.postMessage('served');
      return answer;
    },
    close: async () => {
      if (trusted) setDefaultCACertificates(before);
      await thread.terminate();
    },
  };
}
