import { describe, expect, it } from 'vitest';
import { NoSfTokenError } from './ConnectionHelper';
import { refusedByProxy } from '../common/orgNotReached';
import { PanelWordedError, nextOf, orgFailureOf, orgReasonOf } from './orgFailure';
import { SfNoAnswerError } from './SfNoAnswerError';

describe('orgReasonOf', () => {
  it("gives SandForge's own reasons a code, with the seconds sf was waited for", () => {
    const late = new SfNoAnswerError('timeout', 'sf did not answer within 30 s', 30_000);
    expect(orgReasonOf(late)).toEqual({
      text: 'sf did not answer within 30 s',
      code: 'cliTimedOut',
      params: { seconds: 30 },
    });
    expect(orgReasonOf(new SfNoAnswerError('silent', 'printed nothing'))).toEqual({
      text: 'printed nothing',
      code: 'cliSilent',
    });
    expect(orgReasonOf(new NoSfTokenError())).toMatchObject({ code: 'noToken' });
  });

  it('keeps what the CLI, Salesforce or the network answered as it came, under no code', () => {
    expect(orgReasonOf(new Error('Unable to refresh session: ended'))).toEqual({
      text: 'Unable to refresh session: ended',
    });
    // The CLI's own word on the token it did not give, without the advice around it.
    expect(orgReasonOf(new NoSfTokenError('expired access/refresh token'))).toEqual({
      text: 'expired access/refresh token',
    });
  });

  it('gives a certificate, a proxy and a network that failed a code each, never the advice of Node', () => {
    for (const [said, code] of [
      [
        'self-signed certificate in certificate chain; if the root CA is installed locally, try running Node.js with --use-system-ca',
        'certificateNotTrusted',
      ],
      ['certificate has expired', 'certificateExpired'],
      ["Hostname/IP does not match certificate's altnames: Host: x.", 'certificateWrongName'],
      ['write EPROTO 00:error:0A00010B:SSL routines::wrong version number', 'tlsFailed'],
    ] as const) {
      const failed = `request to https://acme.example.test/ failed, reason: ${said}`;
      for (const err of [new Error(failed), new NoSfTokenError(failed)]) {
        const reason = orgReasonOf(err);
        expect(reason.code).toBe(code);
        expect(reason.text).not.toMatch(/use-system-ca|https:/);
      }
    }
    expect(orgReasonOf(refusedByProxy(407, 'acme.example.test', undefined))).toMatchObject({
      code: 'proxyRefused',
      params: { status: 407 },
    });
    expect(orgReasonOf(new Error('getaddrinfo EAI_AGAIN acme.example.test'))).toMatchObject({
      code: 'networkFailed',
      params: { why: 'EAI_AGAIN' },
    });
  });

  it('gives the narrower reason an error holds in place of its whole message', () => {
    const worded = new PanelWordedError('no token for dev@acme.test: too slow', {
      reason: { text: 'too slow' },
    });
    expect(orgReasonOf(worded)).toEqual({ text: 'too slow' });
  });
});

describe('orgFailureOf', () => {
  it('gives the code of a sentence of SandForge, and nothing for an answer', () => {
    const expired = new PanelWordedError('The code expired.', {
      failure: { code: 'deviceCodeExpired' },
    });
    expect(orgFailureOf(expired)).toEqual({ failure: { code: 'deviceCodeExpired' } });
    expect(orgFailureOf(new SfNoAnswerError('missing', 'no sf'))).toEqual({
      failure: { code: 'cliMissing' },
    });
    expect(orgFailureOf(new Error('invalid_grant'))).toEqual({});
    // What an sf that printed nothing is, for a bug report: shown as it came.
    expect(orgFailureOf(new SfNoAnswerError('silent', '"sf org list" printed nothing'))).toEqual(
      {},
    );
  });
});

describe('orgFailureOf, of a call that did not reach Salesforce', () => {
  it('gives why it did not, for the page to say it and what to do', () => {
    expect(orgFailureOf(new Error('getaddrinfo ENOTFOUND login.example.test'))).toMatchObject({
      failure: {
        code: 'salesforceNotReached',
        reason: { code: 'networkFailed', params: { why: 'ENOTFOUND' } },
      },
    });
    expect(orgFailureOf(new Error('self-signed certificate'))).toMatchObject({
      failure: { code: 'salesforceNotReached', reason: { code: 'certificateNotTrusted' } },
    });
  });
});

describe('nextOf', () => {
  it('sends to the certificate of the proxy, and to no login, where it is not recognized', () => {
    const said = orgReasonOf(new Error('self-signed certificate'));
    expect(nextOf(said.text, said, true)).toBe('trustCertificate');
    const expired = orgReasonOf(new Error('certificate has expired'));
    expect(nextOf(expired.text, expired, true)).toBe('checkNetwork');
  });

  it.each([
    ['importAgain', 'sf did not answer within 30 s — check the Salesforce CLI', false],
    ['logIn', 'the CLI reports RefreshTokenAuthError', true],
    ['logIn', 'expired access/refresh token', false],
    ['checkNetwork', 'getaddrinfo ENOTFOUND acme.my.salesforce.com', true],
  ])('answers %s for "%s"', (next, reason, unreached) => {
    expect(nextOf(reason, { text: reason }, unreached)).toBe(next);
  });

  it('asks for no login where the network failed the call to the org, and for one where it ended', () => {
    const said = (code: 'notReached' | 'loginEnded') =>
      nextOf('no word of the network here', { text: '', code }, true);
    expect(said('notReached')).toBe('checkNetwork');
    expect(said('loginEnded')).toBe('logIn');
  });

  it('says to create a new one of a scratch org that expired or was deleted, and of no other', () => {
    const gone = 'a scratch org';
    expect(nextOf(gone, { text: gone, code: 'scratchExpired' }, true)).toBe('createNew');
    expect(nextOf(gone, { text: gone, code: 'scratchExpiredUndated' }, true)).toBe('createNew');
    const reported = (status: string) =>
      nextOf(gone, { text: gone, code: 'scratchStatus', params: { status } }, true);
    expect(reported('Deleted')).toBe('createNew');
    expect(reported('Error')).toBe('logIn');
    expect(nextOf(gone, { text: gone, code: 'scratchGone' }, true)).toBe('createNew');
    // An org whose address changed answers the same at the old one: a login finds the new one.
    expect(nextOf('no org', { text: 'no org', code: 'orgGone' }, true)).toBe('logIn');
  });
});
