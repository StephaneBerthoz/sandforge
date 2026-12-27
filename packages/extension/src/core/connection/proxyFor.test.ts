import { afterEach, describe, expect, it } from 'vitest';
import { namedProxyFor, proxyFor, readEditorProxyBy } from './proxyFor.js';

describe('proxyFor', () => {
  it('takes HTTPS_PROXY for an https instance, HTTP_PROXY failing it, and none NO_PROXY names', () => {
    const at = 'https://acme.my.salesforce.com';
    expect(proxyFor(at, {})).toBeUndefined();
    expect(proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })).toBe('http://proxy:3128');
    expect(proxyFor(at, { HTTP_PROXY: 'http://plain:3128' })).toBe('http://plain:3128');
    expect(proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: '.salesforce.com' })).toBe(
      undefined,
    );
    expect(proxyFor(at, { HTTPS_PROXY: 'http://proxy:3128', no_proxy: 'force.com' })).toBe(
      'http://proxy:3128',
    );
    expect(proxyFor('not a url', { HTTPS_PROXY: 'http://proxy:3128' })).toBeUndefined();
  });
});

describe('namedProxyFor', () => {
  const at = 'https://acme.my.salesforce.com';

  afterEach(() => {
    readEditorProxyBy(() => undefined);
  });

  it('names the variable the proxy was read from, and its address', () => {
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy.example.test:3128' })).toEqual({
      namedBy: 'HTTPS_PROXY',
      address: 'http://proxy.example.test:3128',
      signsIn: false,
    });
    expect(namedProxyFor(at, { https_proxy: 'http://low:1/', HTTPS_PROXY: 'http://up:2' })).toEqual(
      { namedBy: 'https_proxy', address: 'http://low:1', signsIn: false },
    );
    expect(namedProxyFor(at, { HTTP_PROXY: 'http://plain' })).toMatchObject({
      namedBy: 'HTTP_PROXY',
      address: 'http://plain',
    });
    expect(namedProxyFor(at, {})).toBeUndefined();
    expect(
      namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: '.salesforce.com' }),
    ).toBeUndefined();
  });

  it('never says a user nor a password, however they are written', () => {
    for (const secret of [
      'jane:s3cret',
      'jane:s3/cret',
      'jane:s3#cret',
      'jane:s@3cret',
      'jane',
      ':',
    ]) {
      const named = namedProxyFor(at, { HTTPS_PROXY: `http://${secret}@proxy.example.test:3128` });
      expect(named).toEqual({
        namedBy: 'HTTPS_PROXY',
        address: 'http://proxy.example.test:3128',
        signsIn: true,
      });
    }
    // What reads as no host and port after them is not said at all.
    for (const address of [
      'http://jane:s3cret@',
      'http://jane:s3cret',
      'http://jane s3cret:3128',
      'jane:s3cret',
      'http://proxy:3128/jane?s3cret',
    ]) {
      const named = namedProxyFor(at, { HTTPS_PROXY: address });
      expect(JSON.stringify(named)).not.toContain('s3cret');
      expect(named?.namedBy).toBe('HTTPS_PROXY');
    }
  });

  it('names the proxy of the editor first, which its calls go through', () => {
    readEditorProxyBy(() => 'http://jane:s3cret@editor.example.test:8080');
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })).toEqual({
      namedBy: 'the "http.proxy" setting of VS Code',
      address: 'http://editor.example.test:8080',
      signsIn: true,
    });
    readEditorProxyBy(() => '');
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })?.namedBy).toBe('HTTPS_PROXY');
  });
});
