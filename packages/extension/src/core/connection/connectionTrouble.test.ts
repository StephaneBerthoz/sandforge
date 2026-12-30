import { describe, expect, it } from 'vitest';
import { notReached, refusedByProxy } from '../common/orgNotReached.js';
import { connectionTroubleOf } from './connectionTrouble.js';

const URL_ASKED = 'https://acme.my.salesforce.com/services/data';
const failed = (code: string, reason: string): Error =>
  Object.assign(new Error(`request to ${URL_ASKED} failed, reason: ${reason}`), { code });

describe('connectionTroubleOf', () => {
  it('names the org by its alias, and why nothing answered', () => {
    const err = notReached(
      failed('ENOTFOUND', 'getaddrinfo ENOTFOUND acme.my.salesforce.com'),
      URL_ASKED,
      undefined,
    );
    expect(connectionTroubleOf(err, 'uat')).toEqual({
      code: 'ORG_NOT_REACHED',
      facts: { org: 'uat', why: 'ENOTFOUND' },
      notReached: err,
    });
    for (const [code, reason] of [
      ['ECONNRESET', 'socket hang up'],
      ['ETIMEDOUT', 'connect ETIMEDOUT'],
      ['EAI_AGAIN', 'getaddrinfo EAI_AGAIN'],
    ] as const) {
      expect(connectionTroubleOf(failed(code, reason), 'uat')).toEqual({
        code: 'ORG_NOT_REACHED',
        facts: { org: 'uat', why: code },
      });
    }
  });

  it('takes a check past its time for a network that does not answer', () => {
    expect(
      connectionTroubleOf(new Error('identity check did not answer within 15 s'), 'uat'),
    ).toEqual({ code: 'ORG_NOT_REACHED', facts: { org: 'uat', why: 'ETIMEDOUT' } });
  });

  it('keeps the status a proxy refused with, of its error or of the words made of it', () => {
    const proxy = { namedBy: 'HTTPS_PROXY', address: 'http://proxy.example:8080', signsIn: false };
    const refused = refusedByProxy(407, 'acme.my.salesforce.com', proxy);
    expect(connectionTroubleOf(refused, 'uat')).toMatchObject({
      code: 'PROXY_REFUSED',
      facts: { org: 'uat', proxy: 'http://proxy.example:8080 (HTTPS_PROXY)', status: 407 },
    });
    expect(connectionTroubleOf(new Error(refused.message), 'uat')).toEqual({
      code: 'PROXY_REFUSED',
      facts: { org: 'uat', status: 407 },
    });
  });

  it('knows a certificate refused in the words sf relays', () => {
    expect(
      connectionTroubleOf(
        new Error(`request to ${URL_ASKED} failed, reason: self-signed certificate`),
        'uat',
      ),
    ).toMatchObject({
      code: 'CERTIFICATE_NOT_TRUSTED',
      facts: { org: 'uat', why: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
      notReached: { refusedAs: 'CERTIFICATE_NOT_TRUSTED' },
    });
  });

  it.each([
    [{ errorCode: 'ERROR_HTTP_503' }, 'ORG_UNAVAILABLE', 503],
    [{ errorCode: 'SERVER_UNAVAILABLE' }, 'ORG_UNAVAILABLE', 503],
    [{ errorCode: 'ERROR_HTTP_420' }, 'ORG_ADDRESS_EMPTY', 420],
    [{ errorCode: 'ERROR_HTTP_404' }, 'ORG_ADDRESS_EMPTY', 404],
    [{ errorCode: 'ERROR_HTTP_403' }, 'ORG_ANSWERED_PAGE', 403],
  ])('reads what the status of %o says of the org', (fields, code, status) => {
    expect(connectionTroubleOf(Object.assign(new Error('refused'), fields), 'uat')).toEqual({
      code,
      facts: { org: 'uat', status },
    });
  });

  it('reads the status a sentence of SandForge starts with', () => {
    expect(
      connectionTroubleOf(
        new Error('HTTP 503 Service Unavailable, with a web page where the API answers data.'),
        'uat',
      ),
    ).toMatchObject({ code: 'ORG_UNAVAILABLE', facts: { status: 503 } });
  });

  it('leaves the org its own words', () => {
    for (const err of [
      Object.assign(new Error('The REST API is not enabled for this Organization.'), {
        errorCode: 'API_DISABLED_FOR_ORG',
      }),
      new Error('INVALID_LOGIN_IP: login from this address is not allowed'),
      new Error('identity check answered no user'),
    ]) {
      expect(connectionTroubleOf(err, 'uat')).toBeUndefined();
    }
  });
});
