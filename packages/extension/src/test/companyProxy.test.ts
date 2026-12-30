import { describe, expect, it } from 'vitest';
import { X509Certificate } from 'node:crypto';
import { get } from 'node:https';
import { closedPort, ORG_HOST, orgOverTls, selfSigned } from './companyProxy.js';

describe('the org of a company network', () => {
  it('signs a certificate for its host and for this machine', () => {
    const { cert } = selfSigned();
    const read = new X509Certificate(cert);

    expect(read.checkHost(ORG_HOST)).toBe(ORG_HOST);
    expect(read.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(read.checkIP('::1')).toBe('::1');
    expect(read.verify(read.publicKey)).toBe(true);
  });

  it('answers over TLS, trusted until it is closed', async () => {
    const org = await orgOverTls((_request, response) => response.end('{}'));
    const ask = (): Promise<string> =>
      new Promise((resolve, reject) => {
        get({ host: '127.0.0.1', port: org.port, agent: false }, (response) => {
          response.resume();
          resolve(String(response.statusCode));
        }).on('error', reject);
      });

    try {
      await expect(ask()).resolves.toBe('200');
    } finally {
      org.close();
    }
    expect(await closedPort()).toBeGreaterThan(0);
  });
});
