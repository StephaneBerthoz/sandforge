/**
 * A company network on this machine: a proxy that opens the tunnels it is
 * asked for, or answers in the place of the org, and an org that answers over
 * TLS as Salesforce does. Whether an answer is the org's or the proxy's is
 * told by the TLS it came over, so that no server in the clear can stand in
 * for the org there.
 *
 * The certificate is written here, DER and all: `openssl` is not on every
 * machine that runs the tests, and a key kept in the repository is one a scan
 * of secrets finds.
 */

import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type RequestListener } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import tls from 'node:tls';

/** Named by Node 24, which runs the tests, and not yet by the types the extension is built on. */
const { getCACertificates, setDefaultCACertificates } = tls as unknown as {
  getCACertificates: (type: 'default') => string[];
  setDefaultCACertificates: (certificates: string[]) => void;
};

/** One DER value: its tag, its length, what it holds. */
function der(tag: number, ...held: Buffer[]): Buffer {
  const content = Buffer.concat(held);
  const { length } = content;
  const head =
    length < 0x80
      ? [length]
      : length < 0x100
        ? [0x81, length]
        : [0x82, Math.floor(length / 0x100), length % 0x100];
  return Buffer.concat([Buffer.from([tag, ...head]), content]);
}

const SEQUENCE = 0x30;
const hex = (bytes: string): Buffer => Buffer.from(bytes, 'hex');

/** What signs the certificate: `ecdsa-with-SHA256`. */
const SIGNED_BY = der(SEQUENCE, der(0x06, hex('2a8648ce3d040302')));

/** The host of the org, which no machine resolves: only the proxy is asked for it. */
export const ORG_HOST = 'acme--dev.sandbox.my.salesforce.test';

/**
 * A key and its self-signed certificate, for {@link ORG_HOST} and this machine.
 *
 * @param options.host - Another host for it to be good for.
 * @param options.until - Its last day, `YYMMDD`: past, it has expired.
 */
export function selfSigned(options: { host?: string; until?: string } = {}): {
  key: string;
  cert: string;
} {
  const { host = ORG_HOST, until = '490101' } = options;
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = der(
    SEQUENCE,
    der(0x31, der(SEQUENCE, der(0x06, hex('550403')), der(0x0c, Buffer.from('sandforge test')))),
  );
  const extension = (id: string, value: Buffer): Buffer =>
    der(SEQUENCE, der(0x06, hex(id)), der(0x04, value));
  const about = der(
    SEQUENCE,
    der(0xa0, der(0x02, hex('02'))),
    der(0x02, hex('01')),
    SIGNED_BY,
    name,
    der(
      SEQUENCE,
      der(0x17, Buffer.from('200101000000Z')),
      der(0x17, Buffer.from(`${until}000000Z`)),
    ),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      der(
        SEQUENCE,
        // Its own authority, and the names it is good for: a host, two addresses.
        extension('551d13', der(SEQUENCE, der(0x01, hex('ff')))),
        extension(
          '551d11',
          der(
            SEQUENCE,
            der(0x82, Buffer.from(host)),
            der(0x87, hex('7f000001')),
            der(0x87, hex('00000000000000000000000000000001')),
          ),
        ),
      ),
    ),
  );
  const signature = sign('sha256', about, privateKey);
  const whole = der(SEQUENCE, about, SIGNED_BY, der(0x03, hex('00'), signature));
  const lines = whole.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n'),
  };
}

/** A server of this machine, to close once the test is done. */
export interface Served {
  port: number;
  close: () => void;
}

/** An org that answers over TLS at `host`, trusted by this process until it is closed. */
export async function orgOverTls(answer: RequestListener, host = ORG_HOST): Promise<Served> {
  const { key, cert } = selfSigned({ host });
  const trusted = getCACertificates('default');
  setDefaultCACertificates([...trusted, cert]);
  const server = createTlsServer({ key, cert }, answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      setDefaultCACertificates(trusted);
      server.closeAllConnections();
      server.close();
    },
  };
}

/** A proxy, with the hosts it was asked for. */
export interface CompanyProxy extends Served {
  /** The `host:port` of each CONNECT, in order. */
  asked: string[];
}

/**
 * A proxy of this machine.
 *
 * @param refusal - What it writes in answer to a CONNECT, piece by piece;
 *   nothing to hang up without a word.
 * @param options.tunnelTo - The port of this machine every tunnel leads to,
 *   for a proxy that opens them; `refusal` is then not read.
 * @param options.cut - How many of its first tunnels close at the first bytes
 *   that come through them, none of which is let through.
 */
export async function companyProxy(
  refusal: readonly string[],
  options: { tunnelTo?: number; cut?: number } = {},
): Promise<CompanyProxy> {
  let toCut = options.cut ?? 0;
  const asked: string[] = [];
  const open = new Set<Socket>();
  const server = createServer((_request, response) => {
    response.writeHead(405);
    response.end();
  });
  const answer = (request: IncomingMessage, client: Socket, head: Buffer): void => {
    asked.push(request.url ?? '');
    open.add(client);
    client.once('error', () => client.destroy());
    if (options.tunnelTo === undefined) {
      const [first, ...rest] = refusal;
      if (first === undefined) {
        client.end();
        return;
      }
      client.write(first);
      // In packets of their own, as a page longer than one comes.
      const later = setTimeout(() => client.end(rest.join('')), 50);
      client.once('close', () => clearTimeout(later));
      return;
    }
    if (toCut > 0) {
      toCut -= 1;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      client.once('data', () => client.destroy());
      return;
    }
    const org = connect(options.tunnelTo, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      org.write(head);
      org.pipe(client);
      client.pipe(org);
    });
    open.add(org);
    org.once('error', () => client.destroy());
  };
  server.on('connect', answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    asked,
    close: () => {
      server.off('connect', answer);
      for (const socket of open) socket.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
}

/** What a proxy writes to refuse a call: its status, a page of its own, `html` unless told otherwise. */
export function refusalPage(status: string, page: string, type = 'text/html'): string {
  return (
    `HTTP/1.1 ${status}\r\ncontent-type: ${type}\r\ncontent-length: ${Buffer.byteLength(page)}` +
    `\r\nconnection: close\r\n\r\n${page}`
  );
}

/** A port of this machine nothing listens on. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
