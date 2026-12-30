import { describe, expect, it } from 'vitest';
import type { OrgFailureFacts, OrgLeftOut } from '@sandforge/shared';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import { orgFailureWords, saysHowToReachSalesforce } from './orgFailure';

const t = (key: string, params?: Record<string, unknown>): string => i18n.t(key, params);

const TOO_SLOW: OrgLeftOut = {
  org: 'uat',
  reason: { text: 'sf did not answer', code: 'cliTimedOut', params: { seconds: 30 } },
  next: 'importAgain',
};

describe('orgFailureWords', () => {
  it('says to import again of an org the CLI was too slow for, and nothing of a scratch org', () => {
    expect(orgFailureWords({ leftOut: [TOO_SLOW] }, t)).toBe(
      'The Salesforce CLI gave no access token for uat (the CLI did not answer within 30 s). ' +
        'Import again; if it still fails, log in again, with the CLI or with Log in with your browser.',
    );
  });

  it('tells each group of orgs what brings it in, the reason of the CLI as it came', () => {
    const words = orgFailureWords(
      {
        leftOut: [
          TOO_SLOW,
          { org: 'dev', reason: { text: 'org is locked' }, next: 'logIn' },
          { org: 'qa', reason: { text: '', code: 'userGone' }, next: 'logIn' },
          { org: 'far', reason: { text: 'getaddrinfo ENOTFOUND' }, next: 'checkNetwork' },
        ],
      },
      t,
    );
    expect(words).toContain(
      'Out of reach of the Salesforce CLI: dev (org is locked); qa (the CLI no longer holds this user). Log in again',
    );
    expect(words).toContain('The network did not reach far (getaddrinfo ENOTFOUND). Check');
    expect(words?.indexOf('dev')).toBeLessThan(words?.indexOf('uat') ?? -1);
    expect(words).not.toContain('scratch');
  });

  it('says of an org whose session the CLI could not renew what the org, or the network, answered', () => {
    const words = (reason: OrgLeftOut['reason'], next: OrgLeftOut['next']) =>
      orgFailureWords({ leftOut: [{ org: 'dev', reason, next }] }, t);
    expect(words({ text: '', code: 'loginEnded' }, 'logIn')).toContain(
      'dev (its login in the CLI has ended). Log in again',
    );
    expect(
      words({ text: '', code: 'notReached', params: { why: 'ENOTFOUND' } }, 'checkNetwork'),
    ).toContain('and the org was not reached: ENOTFOUND). Check');
    expect(
      words({ text: '', code: 'orgAnswered', params: { said: 'HTTP 503' } }, 'logIn'),
    ).toContain('and the org answered: HTTP 503)');
    expect(words({ text: '', code: 'scratchGone' }, 'createNew')).toBe(
      'No longer there: dev (Salesforce says this scratch org was deleted). Salesforce deletes a ' +
        'scratch org when it expires, and no login brings it back. Create a new one, then import it.',
    );
    expect(words({ text: '', code: 'orgGone' }, 'logIn')).toContain(
      'dev (Salesforce says no org is at this address any more). Log in again',
    );
  });

  it('says why the org of a sign-in was not read back, after what adds it', () => {
    expect(
      orgFailureWords(
        { failure: { code: 'signInOrgUnsaid', reason: { text: 'the config file is damaged' } } },
        t,
      ),
    ).toBe(
      `${en.common.orgFailure.signInOrgUnsaid} Reading the org back failed: the config file is damaged.`,
    );
    expect(orgFailureWords({ failure: { code: 'signInOrgUnsaid' } }, t)).toBe(
      en.common.orgFailure.signInOrgUnsaid,
    );
  });

  it('tells an org left out for its certificate which variable has it taken, and not to log in again', () => {
    const words = orgFailureWords(
      {
        leftOut: [
          {
            org: 'dev',
            reason: {
              text: 'the certificate presented is not recognized, SELF_SIGNED_CERT_IN_CHAIN',
              code: 'certificateNotTrusted',
            },
            next: 'trustCertificate',
          },
        ],
      },
      t,
    );
    expect(words).toContain('dev (the certificate presented is not recognized)');
    expect(words).toContain('NODE_EXTRA_CA_CERTS');
    expect(words).not.toMatch(/[Ll]og in/);
  });

  it('says what kept a sign-in from Salesforce, then what to do about it, which a hint would say again', () => {
    const untrusted: OrgFailureFacts = {
      failure: {
        code: 'salesforceNotReached',
        reason: { text: 'self signed certificate', code: 'certificateNotTrusted' },
      },
    };
    expect(orgFailureWords(untrusted, t)).toBe(
      'Salesforce was not reached: the certificate presented is not recognized. ' +
        en.common.orgFailure.trustCertificate,
    );
    expect(saysHowToReachSalesforce(untrusted)).toBe(true);
    expect(
      orgFailureWords(
        {
          failure: {
            code: 'salesforceNotReached',
            reason: { text: 'x', code: 'networkFailed', params: { why: 'ENOTFOUND' } },
          },
        },
        t,
      ),
    ).toBe(
      `Salesforce was not reached: no answer: ENOTFOUND. ${en.common.orgFailure.checkNetwork}`,
    );
    expect(saysHowToReachSalesforce({ failure: { code: 'signInNoReason' } })).toBe(false);
    expect(saysHowToReachSalesforce({})).toBe(false);
  });

  it('leaves the host its words when no code came, or one this panel does not know', () => {
    expect(orgFailureWords({}, t)).toBeUndefined();
    expect(orgFailureWords({ leftOut: [] }, t)).toBeUndefined();
    expect(
      orgFailureWords({ failure: { code: 'aCodeOfALaterHost' as 'cliMissing' } }, t),
    ).toBeUndefined();
  });
});
