import { describe, expect, it } from 'vitest';
import { extractErrorCode, extractErrorMessage } from './extractErrorMessage.js';
import { isNetworkError, networkFailureOf } from './isNetworkError.js';
import {
  alsoSaying,
  beforeItsCall,
  CHECK_NETWORK,
  neverLeft,
  neverMade,
  notReached,
  orgNotReachedOf,
  OrgNotReachedError,
  proxyHungUp,
  proxyRefusalOf,
  proxyUnreadable,
  refusedByProxy,
  sentNothing,
  type NamedProxy,
  withoutTheAddress,
} from './orgNotReached.js';
import { isPassingFailure, mayPassByTheNextRun } from './passingFailure.js';
import { whatTheWriteLeft } from './thrownWrite.js';

const HOST = 'acme.my.salesforce.com';
const URL_OF_THE_CALL = `https://${HOST}/services/data/v66.0/query?q=SELECT+Id`;
const PROXY: NamedProxy = {
  namedBy: 'HTTPS_PROXY',
  address: 'http://proxy.example.test:8080',
  signsIn: false,
};

/** What node-fetch throws of a call that failed for `reason`, under `code`. */
function failed(reason: string, code?: string): Error {
  return Object.assign(new Error(`request to ${URL_OF_THE_CALL} failed, reason: ${reason}`), {
    name: 'FetchError',
    ...(code === undefined ? {} : { code }),
  });
}

describe('a call a proxy refused', () => {
  it('says what a 407 asks for, by whether the address of the proxy signs in', () => {
    expect(refusedByProxy(407, HOST, PROXY)).toMatchObject({
      said:
        'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, refused the call to ' +
        'acme.my.salesforce.com: it asks for a user and a password (HTTP 407 Proxy ' +
        'Authentication Required).',
      fix:
        'Put the user and the password it asks for in HTTPS_PROXY, before its host ' +
        '(http://<user>:<password>@<host>:<port>, each special character as its %XX code), or ' +
        'name a proxy there that takes this machine without them. Then try again.',
      status: 407,
    });
    const signed = refusedByProxy(407, HOST, { ...PROXY, signsIn: true });
    expect(signed.said).toContain('did not take the user and the password it was given');
    expect(signed.fix).toMatch(/^Check the user and the password in HTTPS_PROXY/);
  });

  it('says the host a 403 is to allow, and that a proxy answering 502 does not reach Salesforce', () => {
    expect(refusedByProxy(403, HOST, PROXY).fix).toBe(
      'Ask whoever runs that proxy to allow *.salesforce.com on port 443, acme.my.salesforce.com ' +
        'among them. Then try again.',
    );
    expect(refusedByProxy(502, HOST, PROXY)).toMatchObject({
      said:
        'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, could not reach ' +
        'acme.my.salesforce.com (HTTP 502 Bad Gateway).',
      fix: expect.stringMatching(/^Try again in a moment\./) as unknown,
    });
  });

  it('is said of a proxy nothing names, or whose address cannot be told from its password', () => {
    expect(refusedByProxy(407, HOST, undefined).message).toMatch(
      /^PROXY_REFUSED: The proxy this machine goes through refused the call to acme/,
    );
    expect(refusedByProxy(403, HOST, { namedBy: 'https_proxy', signsIn: true }).said).toBe(
      'The proxy https_proxy names refused the call to acme.my.salesforce.com (HTTP 403 Forbidden).',
    );
  });

  it('is read under its code by every reader of an error, whole or by its message', () => {
    const refused = refusedByProxy(403, HOST, PROXY);
    const inWords = new Error(`Connection failed for "Acme (UAT)": ${refused.message}`);
    expect(extractErrorMessage(refused)).toBe(refused.message);
    expect(extractErrorCode(refused.message)).toBe('PROXY_REFUSED');
    for (const err of [refused, inWords, inWords.message, new Error('x', { cause: refused })]) {
      expect(proxyRefusalOf(err)).toBe(403);
      expect(networkFailureOf(err)).toBe('the proxy answered HTTP 403');
      // Not queued to go again when the network is back: it never went.
      expect(isNetworkError(err)).toBe(false);
      // The org holds none of what the call carried.
      expect(whatTheWriteLeft(err)).toBe('not-received');
    }
    expect(isPassingFailure(refused)).toBe(false);
    expect(mayPassByTheNextRun(refused)).toBe(true);
    for (const err of [undefined, null, new Error('no'), 'PROXY_REFUSED', { message: 407 }]) {
      expect(proxyRefusalOf(err)).toBeUndefined();
    }
  });
});

describe('a call that found no way to its host', () => {
  it('says the host, less the address of the call and what is in it', () => {
    const err = notReached(
      failed(`getaddrinfo EAI_AGAIN ${HOST}`, 'EAI_AGAIN'),
      URL_OF_THE_CALL,
      undefined,
    );
    expect(err?.message).toBe(
      'acme.my.salesforce.com could not be reached (getaddrinfo EAI_AGAIN acme.my.salesforce.com). ' +
        'Check the network of this machine, then try again. Where it goes out through a proxy, ' +
        'HTTPS_PROXY names it.',
    );
    expect(err?.code).toBe('EAI_AGAIN');
    expect(err?.cause).toBeUndefined();
    expect(isNetworkError(err)).toBe(true);
    expect(whatTheWriteLeft(err)).toBe('not-received');
  });

  it('says the org by its name, and not its host, once told what it is called', () => {
    const err = notReached(
      failed(`getaddrinfo EAI_AGAIN ${HOST}`, 'EAI_AGAIN'),
      URL_OF_THE_CALL,
      undefined,
      'uat',
    );
    expect(err?.message).toMatch(/^uat could not be reached \(getaddrinfo EAI_AGAIN\)\. Check/);
    expect(networkFailureOf(err)).toBe('EAI_AGAIN');
  });

  it('names the proxy when it is the one that was not found or did not answer', () => {
    for (const [reason, code] of [
      ['getaddrinfo ENOTFOUND proxy.example.test', 'ENOTFOUND'],
      ['connect ECONNREFUSED 10.0.0.9:8080', 'ECONNREFUSED'],
      ['', 'ECONNREFUSED'],
    ] as const) {
      expect(notReached(failed(reason, code), URL_OF_THE_CALL, PROXY)).toMatchObject({
        said:
          'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, did not answer ' +
          `(${reason === '' ? code : reason}).`,
        code,
      });
    }
    // The org's own name, or its port: the proxy was not on the way.
    for (const reason of [`getaddrinfo ENOTFOUND ${HOST}`, 'connect ETIMEDOUT 13.110.0.1:443']) {
      expect(notReached(failed(reason), URL_OF_THE_CALL, PROXY)?.said).toMatch(
        /^acme\.my\.salesforce\.com could not be reached/,
      );
    }
    expect(
      notReached(
        new Error('Proxy connection ended before receiving CONNECT response'),
        URL_OF_THE_CALL,
        PROXY,
      )?.message,
    ).toBe(proxyHungUp(PROXY).message);
  });

  it('says the code alone where the name or the port it called is not the one of the proxy', () => {
    for (const [address, reason] of [
      ['http://proxy.example.test:8080', 'getaddrinfo ENOTFOUND jane.doe'],
      ['http://proxy.example.test:8080', 'connect ENOTFOUND 10.0.0.9:12'],
      ['http://proxy.example.test', 'connect ENOTFOUND 10.0.0.9:12'],
      [undefined, 'getaddrinfo ENOTFOUND jane.doe'],
    ] as const) {
      const named = { namedBy: 'HTTPS_PROXY', signsIn: true };
      const proxy = address === undefined ? named : { ...named, address };
      const said = notReached(failed(reason, 'ENOTFOUND'), URL_OF_THE_CALL, proxy)?.said;
      expect(said).toBe(
        `The proxy HTTPS_PROXY names${address === undefined ? '' : `, ${address},`} did not ` +
          'answer (ENOTFOUND).',
      );
    }
    const onItsOwnPort = { ...PROXY, address: 'https://proxy.example.test' };
    expect(
      notReached(
        failed('connect ECONNREFUSED 10.0.0.9:443', 'ECONNREFUSED'),
        'https://acme.my.salesforce.com:8443/services',
        onItsOwnPort,
      )?.said,
    ).toContain('did not answer (connect ECONNREFUSED 10.0.0.9:443)');
  });

  it('says how to write the address of a proxy that names no host', () => {
    // Node reads "proxy.example.test:8080", with no scheme, as the host 8080.
    const err = notReached(failed('connect ETIMEDOUT 0.0.31.144:80'), URL_OF_THE_CALL, {
      namedBy: 'HTTPS_PROXY',
      signsIn: false,
    });
    expect(err?.message).toBe(
      'The proxy HTTPS_PROXY names did not answer (ETIMEDOUT). Write its address as ' +
        'http://<host>:<port>, or empty HTTPS_PROXY where this machine needs no proxy. Then try again.',
    );
  });

  it('says a proxy whose address nothing can read, as a call that was never sent', () => {
    const err = proxyUnreadable({ ...PROXY, signsIn: true, unreadable: true });
    expect(err.said).toBe(
      'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, was not called: the user or ' +
        'the password in its address holds a special character written as it is, and the address ' +
        'cannot be read.',
    );
    expect(err.fix).toMatch(/^Write each one as its %XX code in HTTPS_PROXY: %23 for #/);
    expect(isNetworkError(err)).toBe(true);
    expect(whatTheWriteLeft(err)).toBe('not-received');
  });

  it('leaves alone what broke once the call was out, and what the org said', () => {
    for (const err of [
      failed('read ECONNRESET', 'ECONNRESET'),
      failed('socket hang up', 'ECONNRESET'),
      Object.assign(new Error('INVALID_SESSION_ID: expired'), { errorCode: 'INVALID_SESSION_ID' }),
      'connect ECONNREFUSED 127.0.0.1:9',
    ]) {
      expect(notReached(err, URL_OF_THE_CALL, PROXY)).toBeUndefined();
    }
    expect(notReached(failed('connect ECONNREFUSED ::1:443'), '/services', PROXY)).toBeUndefined();
  });

  it('says a connection lost before the call was sent, and what to do about it', () => {
    const lost = failed('socket hang up', 'ECONNRESET');
    expect(neverLeft(lost, URL_OF_THE_CALL, undefined)).toMatchObject({
      said: `The connection to ${HOST} was lost before the call was sent: the org never had it.`,
      fix: CHECK_NETWORK,
      code: 'ECONNRESET',
    });
    expect(neverLeft(lost, URL_OF_THE_CALL, PROXY)).toMatchObject({
      fix:
        'Try again in a moment. If it says so again, ask whoever runs the proxy HTTPS_PROXY ' +
        'names, http://proxy.example.test:8080, why it closes connections to *.salesforce.com.',
    });
    // Known by its alias, the org is not named by its host.
    expect(neverLeft(lost, URL_OF_THE_CALL, undefined, 'dev')).toMatchObject({
      said: 'The connection to dev was lost before the call was sent: the org never had it.',
    });
    // The address of one that would show its password is not said.
    const hidden = neverLeft(lost, URL_OF_THE_CALL, { namedBy: 'HTTPS_PROXY', signsIn: true });
    expect((hidden as OrgNotReachedError).fix).toContain('the proxy HTTPS_PROXY names, why it');
  });

  it('keeps the words of a call that sent nothing for a reason that stays', () => {
    const untrusted = failed('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT');
    expect(sentNothing(untrusted)).toBe(false);
    expect(neverLeft(untrusted, URL_OF_THE_CALL, PROXY)).toBe(untrusted);
    expect(sentNothing(untrusted)).toBe(true);
    expect(sentNothing(new Error('made of it', { cause: untrusted }))).toBe(false);
    expect(neverLeft('not an error', URL_OF_THE_CALL, PROXY)).toBe('not an error');
  });

  it('knows a call never made, its session not checked, from one that broke in the same words', () => {
    const broken = failed('socket hang up', 'ECONNRESET');
    expect(neverMade(broken)).toBe(false);
    expect(beforeItsCall(broken)).toBe(broken);
    expect(neverMade(broken)).toBe(true);
    expect(neverMade(new Error('made of it', { cause: broken }))).toBe(false);
  });

  it('takes one more sentence before what to do about it, and stays the failure it was', () => {
    const refused = alsoSaying(refusedByProxy(403, HOST, PROXY), 'sf goes through it too.');
    expect(refused.message).toMatch(
      /^PROXY_REFUSED: .* \(HTTP 403 Forbidden\)\. sf goes through it too\. Ask whoever/,
    );
    expect(proxyRefusalOf(refused)).toBe(403);
    const down = alsoSaying(proxyHungUp(PROXY), 'sf goes through it too.');
    expect(down.said).toMatch(/hung up without an answer\. sf goes through it too\.$/);
    expect(down.code).toBe('ECONNREFUSED');
    expect(proxyRefusalOf(down)).toBeUndefined();
  });

  it('is found in an error made of it', () => {
    const cause = new OrgNotReachedError('Not reached.', 'Try again.');
    expect(orgNotReachedOf(cause)).toBe(cause);
    expect(orgNotReachedOf(new Error('Connection failed', { cause }))).toBe(cause);
    expect(orgNotReachedOf(new Error('no', { cause: new Error('other') }))).toBeUndefined();
    expect(orgNotReachedOf('Not reached.')).toBeUndefined();
  });
});

describe('withoutTheAddress', () => {
  it('names the org where the error quotes the address of the call, its host, or both', () => {
    for (const [said, left] of [
      [
        `request to ${URL_OF_THE_CALL}+FROM+Contact failed, reason: socket hang up`,
        'request to uat failed, reason: socket hang up',
      ],
      [
        `Invalid response body while trying to fetch ${URL_OF_THE_CALL}: aborted`,
        'Invalid response body while trying to fetch uat: aborted',
      ],
      [
        `invalid json response body at ${URL_OF_THE_CALL} reason: Unexpected end of JSON input`,
        'invalid json response body at uat reason: Unexpected end of JSON input',
      ],
      [`network timeout at: ${URL_OF_THE_CALL}`, 'network timeout at: uat'],
      [`write EPIPE ${HOST}`, 'write EPIPE'],
      // Another host is not the org's, and the words of the org are left as they are.
      [
        'request to https://example.com/x failed, reason: aborted',
        'request to https://example.com/x failed, reason: aborted',
      ],
      ['INVALID_FIELD: no such column', 'INVALID_FIELD: no such column'],
    ] as const) {
      const err = Object.assign(new Error(said), { code: 'ECONNRESET' });
      expect(withoutTheAddress(err, URL_OF_THE_CALL, 'uat')).toBe(err);
      expect(err.message).toBe(left);
      expect(err.code).toBe('ECONNRESET');
      if (said !== left) expect(err.stack).not.toContain(HOST);
    }
  });

  it('leaves the error as it is where the address of the call cannot be read', () => {
    const err = new Error('Only absolute URLs are supported');
    expect(withoutTheAddress(err, '/services/data', 'uat').message).toBe(
      'Only absolute URLs are supported',
    );
  });
});
