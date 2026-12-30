import { describe, expect, it } from 'vitest';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError';
import { answersLater } from './answersLater';

describe('answersLater', () => {
  it.each([
    'ORG_NOT_REACHED',
    'PROXY_NOT_REACHED',
    'ORG_TEMPORARILY_UNREACHABLE',
    'ORG_UNAVAILABLE',
  ] as const)('waits for an org that is not there now: %s', (code) => {
    expect(answersLater(new OrgConnectionError(code, 'org-1', 'not now'))).toBe(true);
  });

  it.each([
    'ORG_AUTH_EXPIRED',
    'CERTIFICATE_NOT_TRUSTED',
    'PROXY_REFUSED',
    'ORG_ADDRESS_EMPTY',
    'SCRATCH_ORG_EXPIRED',
  ] as const)('does not wait for one that refuses until someone does something: %s', (code) => {
    // Its words may quote the network's, which do not decide.
    const err = new OrgConnectionError(code, 'org-1', 'refused (ECONNRESET)');
    expect(answersLater(err)).toBe(false);
  });

  it('takes the words of a call the network broke, and none of the org’s own', () => {
    expect(answersLater(new Error('getaddrinfo ENOTFOUND org.invalid'))).toBe(true);
    expect(answersLater(new Error('401::Authentication invalid'))).toBe(false);
  });
});
