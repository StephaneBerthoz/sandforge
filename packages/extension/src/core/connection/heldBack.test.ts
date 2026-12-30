import { describe, expect, it } from 'vitest';
import { HeldBack, type CheckedWith } from './heldBack.js';
import { OrgConnectionError, type OrgConnectionErrorCode } from './OrgConnectionError.js';

const ORG = 'org-1';
const asked: CheckedWith = {
  accessToken: 'token-1',
  instanceUrl: 'https://acme.my.salesforce.com',
  proxy: 'http://user:secret@proxy.example.test:3128',
  status: 'expired',
};

/** What an org left alone for `code` is answered with, asked again with `now` changed. */
function whyAfter(
  code: OrgConnectionErrorCode,
  why?: string,
  now: Partial<CheckedWith> = {},
): OrgConnectionError | 'ask' | undefined {
  const held = new HeldBack();
  held.note(ORG, new OrgConnectionError(code, ORG, 'No.', undefined, { org: 'UAT', why }), asked);
  return held.why(ORG, { ...asked, ...now });
}

describe('HeldBack', () => {
  it('knows nothing of an org that did not fail, nor of one that answered since', () => {
    const held = new HeldBack();
    expect(held.why(ORG, asked)).toBeUndefined();
    held.note(ORG, new OrgConnectionError('ORG_AUTH_EXPIRED', ORG, 'No.'), asked);
    held.forget(ORG);
    expect(held.why(ORG, asked)).toBeUndefined();
    held.note(ORG, new OrgConnectionError('ORG_AUTH_EXPIRED', ORG, 'No.'), asked);
    held.clear();
    expect(held.why(ORG, asked)).toBeUndefined();
  });

  it.each([
    'ORG_AUTH_EXPIRED',
    'SCRATCH_ORG_EXPIRED',
    'PROXY_REFUSED',
    'ORG_UNAVAILABLE',
    'ORG_ADDRESS_EMPTY',
    'ORG_ANSWERED_PAGE',
  ] as const)('says the failure an org is left alone for again (%s)', (code) => {
    expect(whyAfter(code, '2026-01-31')).toMatchObject({
      code,
      orgId: ORG,
      message: `${code}: No.`,
      facts: { org: 'UAT', why: '2026-01-31' },
    });
  });

  it('gives each operation an error of its own, which it keeps what it did by', () => {
    const cause = new Error('underneath');
    const held = new HeldBack();
    const failed = new OrgConnectionError('PROXY_REFUSED', ORG, 'No.', { cause });
    held.note(ORG, failed, asked);
    const [one, other] = [held.why(ORG, asked), held.why(ORG, asked)];
    expect(one).toEqual(failed);
    expect(one).not.toBe(failed);
    expect(one).not.toBe(other);
    expect((one as Error).cause).toBe(cause);
  });

  it.each([
    ['ORG_NOT_REACHED', 'ECONNREFUSED'],
    ['ORG_NOT_REACHED', 'ETIMEDOUT'],
    ['ORG_NOT_REACHED', 'ECONNRESET'],
  ] as const)(
    'leaves an org that does not answer to the sentence of the pause (%s, %s)',
    (code, why) => {
      expect(whyAfter(code, why)).toBeUndefined();
    },
  );

  it('leaves to it a failure under no code of a connection', () => {
    const held = new HeldBack();
    held.note(ORG, new Error('Connection failed for "UAT": NOPE'), asked);
    expect(held.why(ORG, asked)).toBeUndefined();
  });

  it.each([
    ['CERTIFICATE_NOT_TRUSTED', 'CERT_UNTRUSTED'],
    ['CERTIFICATE_EXPIRED', 'CERT_HAS_EXPIRED'],
    ['CERTIFICATE_WRONG_NAME', 'ERR_TLS_CERT_ALTNAME_INVALID'],
    ['TLS_FAILED', 'EPROTO'],
    ['PROXY_NOT_TLS', undefined],
    ['PROXY_ADDRESS_UNREADABLE', undefined],
    ['PROXY_NOT_REACHED', 'ENOTFOUND'],
    ['PROXY_NOT_REACHED', 'ECONNREFUSED'],
    ['ORG_NOT_REACHED', 'ENOTFOUND'],
    ['ORG_NOT_REACHED', 'EAI_AGAIN'],
  ] as const)('has a call that ends on this machine tried again (%s, %s)', (code, why) => {
    expect(whyAfter(code, why)).toBe('ask');
  });

  it('holds a proxy that does not answer, where each call waits for it', () => {
    expect(whyAfter('PROXY_NOT_REACHED', 'ETIMEDOUT')).toMatchObject({ code: 'PROXY_NOT_REACHED' });
  });

  it.each([
    ['another session', { accessToken: 'token-2' }],
    ['another address', { instanceUrl: 'https://other.my.salesforce.com' }],
    ['another proxy', { proxy: undefined }],
  ])('has the org asked at once with %s, whatever it failed on', (_what, now) => {
    expect(whyAfter('ORG_AUTH_EXPIRED', undefined, now)).toBe('ask');
    expect(whyAfter('ORG_NOT_REACHED', 'ETIMEDOUT', now)).toBe('ask');
  });

  it('has an org signed in to again asked at once, on the token it had', () => {
    expect(whyAfter('ORG_AUTH_EXPIRED', undefined, { status: 'connected' })).toBe('ask');
    expect(whyAfter('PROXY_REFUSED', undefined, { status: 'connected' })).toMatchObject({
      code: 'PROXY_REFUSED',
    });
  });
});
