import { describe, expect, it } from 'vitest';
import type { NamedProxy } from './orgNotReached.js';
import { tlsNotOpened, tlsRefusalOf } from './tlsNotOpened.js';

const failed = (code: string, reason: string): Error =>
  Object.assign(new Error(`request to https://acme.example.test/x failed, reason: ${reason}`), {
    code,
  });

const NOT_TRUSTED = {
  code: 'CERTIFICATE_NOT_TRUSTED',
  system: 'SELF_SIGNED_CERT_IN_CHAIN',
} as const;

describe('tlsRefusalOf', () => {
  it('reads the code of a call, its message, and what caused it', () => {
    const refused = failed(
      'SELF_SIGNED_CERT_IN_CHAIN',
      'self signed certificate in certificate chain',
    );
    expect(tlsRefusalOf(refused)).toEqual(NOT_TRUSTED);
    // What sf relays has the words alone, and the fetch of Node its code in the cause.
    expect(tlsRefusalOf(refused.message)).toEqual(NOT_TRUSTED);
    expect(tlsRefusalOf(new TypeError('fetch failed', { cause: refused }))).toEqual(NOT_TRUSTED);
  });

  it('reads nothing in another failure', () => {
    for (const err of [
      failed('ENOTFOUND', 'getaddrinfo ENOTFOUND acme.example.test'),
      new Error('socket hang up'),
      new Error('CUSTOM_VALIDATION: this certificate has expired'),
      undefined,
      null,
    ]) {
      expect(tlsRefusalOf(err)).toBeUndefined();
    }
  });
});

describe('tlsNotOpened', () => {
  it('says a certificate nothing here knows, and the variable that adds its root', () => {
    const err = tlsNotOpened(NOT_TRUSTED, 'UAT');
    expect(err.message).toBe(
      'CERTIFICATE_NOT_TRUSTED: The certificate presented for UAT is not recognized ' +
        '(SELF_SIGNED_CERT_IN_CHAIN): a company proxy or an antivirus probably opens the ' +
        'connection. Ask whoever runs it for its root certificate, name that file (PEM) in the ' +
        'NODE_EXTRA_CA_CERTS variable of this machine, then run the command again, or start VS ' +
        'Code again.',
    );
    expect(err).toMatchObject({
      code: 'SELF_SIGNED_CERT_IN_CHAIN',
      refusedAs: 'CERTIFICATE_NOT_TRUSTED',
      words: {
        code: 'CERTIFICATE_NOT_TRUSTED',
        facts: { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
      },
    });
  });

  it('says the date of one that expired, and another address of a wrong name, each with its own way out', () => {
    const expired = tlsNotOpened(
      { code: 'CERTIFICATE_EXPIRED', system: 'CERT_HAS_EXPIRED' },
      'UAT',
    );
    expect(expired.said).toBe(
      'The certificate presented for UAT is not valid on the date of this machine (CERT_HAS_EXPIRED).',
    );
    expect(expired.fix).toContain('Set the date and the time of this machine right.');
    const wrong = tlsNotOpened(
      { code: 'CERTIFICATE_WRONG_NAME', system: 'ERR_TLS_CERT_ALTNAME_INVALID' },
      'UAT',
    );
    expect(wrong.said).toContain('is one of another address (ERR_TLS_CERT_ALTNAME_INVALID)');
    expect(wrong.fix).toContain('Open the org in a browser on this machine');
    for (const { fix } of [expired, wrong]) expect(fix).not.toContain('NODE_EXTRA_CA_CERTS');
  });

  it('says the https:// of the address of a proxy that does not speak TLS, and none of its user', () => {
    const proxy: NamedProxy = {
      namedBy: 'HTTPS_PROXY',
      address: 'https://proxy.example:8080',
      signsIn: true,
    };
    const refused = { code: 'TLS_FAILED', system: 'EPROTO' } as const;
    expect(tlsNotOpened(refused, 'UAT', proxy).message).toBe(
      'PROXY_NOT_TLS: The proxy HTTPS_PROXY names, https://proxy.example:8080, does not speak TLS ' +
        '(EPROTO), which the https:// of its address asks for. Write its address with http:// in ' +
        'HTTPS_PROXY, then try again.',
    );
    for (const other of [undefined, { ...proxy, address: 'http://proxy.example:8080' }]) {
      expect(tlsNotOpened(refused, 'UAT', other).message).toMatch(
        /^TLS_FAILED: No encrypted connection to UAT could be opened \(EPROTO\)/,
      );
    }
  });
});
