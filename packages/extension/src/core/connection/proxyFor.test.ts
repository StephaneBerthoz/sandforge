import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  asItsAgentTakes,
  namedProxyFor,
  proxyFor,
  proxyInForce,
  readEditorProxyBy,
} from './proxyFor.js';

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

describe('proxyInForce', () => {
  const at = 'https://acme.my.salesforce.com';

  afterEach(() => {
    readEditorProxyBy(() => undefined);
    vi.unstubAllEnvs();
  });

  it('is the proxy of the editor when it names one, and the environment’s otherwise', () => {
    for (const name of ['https_proxy', 'http_proxy', 'HTTP_PROXY', 'no_proxy', 'NO_PROXY'])
      vi.stubEnv(name, undefined);
    vi.stubEnv('HTTPS_PROXY', 'http://env.example.test:3128');
    expect(proxyInForce(at)).toBe('http://env.example.test:3128');
    readEditorProxyBy(() => ' http://editor.example.test:8080 ');
    expect(proxyInForce(at)).toBe('http://editor.example.test:8080');
    readEditorProxyBy(() => '');
    vi.stubEnv('NO_PROXY', '.salesforce.com');
    expect(proxyInForce(at)).toBeUndefined();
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

  it('names it as the environment writes it, where Windows reads a variable in any case', () => {
    const onWindows = (written: Record<string, string>): NodeJS.ProcessEnv =>
      new Proxy(written, {
        get: (held, name) =>
          held[
            Object.keys(held).find((key) => key.toLowerCase() === String(name).toLowerCase()) ?? ''
          ],
      });

    for (const name of ['HTTPS_PROXY', 'https_proxy', 'Https_Proxy', 'HTTP_PROXY']) {
      expect(namedProxyFor(at, onWindows({ [name]: 'http://proxy:3128' }))?.namedBy).toBe(name);
    }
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
        ...(/[/#]/.test(secret) ? { unreadable: true } : {}),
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

  it('tells an address nothing can read, a special character of its user or password as it is', () => {
    const unreadable = (user: string, scheme = 'http://'): boolean | undefined =>
      namedProxyFor(at, { HTTPS_PROXY: `${scheme}${user}@proxy.example.test:3128` })?.unreadable;
    for (const user of [
      'jane:s#t',
      'jane:s/t',
      'jane:s?t',
      'CORP\\jane:st',
      'jane:5%t',
      'jane:%E9',
    ]) {
      expect(unreadable(user), user).toBe(true);
      expect(unreadable(user, ''), user).toBe(true);
    }
    // Read as they are written, or as the character their code stands for.
    for (const user of ['jane:s%23t', 'jane:%C3%A9', 'jane:s@t', 'jane:!$&()*+,;=~', 'jane', '']) {
      expect(unreadable(user), user).toBeUndefined();
    }
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128/a#b' })?.unreadable).toBeUndefined();
  });

  it('names the proxy of the editor first, which its calls go through', () => {
    readEditorProxyBy(() => 'http://jane:s3cret@editor.example.test:8080');
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })).toEqual({
      namedBy: 'the "http.proxy" setting of VS Code',
      setting: 'http.proxy',
      address: 'http://editor.example.test:8080',
      signsIn: true,
    });
    // An address that ends early in the environment stops no call the editor carries; one jsforce
    // throws on as it reads it stops them all.
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://jane:s#t@proxy:3128' })?.namedBy).toMatch(
      /VS Code/,
    );
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://jane:5%t@proxy:3128' })).toMatchObject({
      namedBy: 'HTTPS_PROXY',
      unreadable: true,
    });
    readEditorProxyBy(() => '');
    expect(namedProxyFor(at, { HTTPS_PROXY: 'http://proxy:3128' })?.namedBy).toBe('HTTPS_PROXY');
  });
});

describe('asItsAgentTakes', () => {
  it('gives the parts of a proxy called over TLS, with the protocol to offer it', () => {
    expect(asItsAgentTakes('https://jane:s%23cret@[::1]:3129')).toEqual({
      protocol: 'https:',
      hostname: '::1',
      port: '3129',
      auth: 'jane:s#cret',
      ALPNProtocols: ['http/1.1'],
    });
    // No port: the agent takes 443 for it.
    expect(asItsAgentTakes('https://proxy.example')).toMatchObject({ port: '' });
    expect(asItsAgentTakes('https://proxy.example')).not.toHaveProperty('auth');
  });

  it('leaves any other address as it is written', () => {
    for (const address of [
      'http://jane:pw@proxy.example:3128',
      'proxy.example:3128',
      'https://',
      'https://jane:50%cret@proxy.example:3129',
    ]) {
      expect(asItsAgentTakes(address)).toBe(address);
    }
  });
});
