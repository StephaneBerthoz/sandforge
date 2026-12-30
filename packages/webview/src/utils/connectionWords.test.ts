import { describe, expect, it, vi } from 'vitest';
import { translateError } from '@sandforge/shared';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import fr from '../i18n/locales/fr.json';
import {
  connectionFactsOf,
  endedSessionWords,
  hintNotSaid,
  saidFacts,
  targetLostWords,
} from './connectionWords';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);
const RENEW = i18n.t('errors.orgAuthExpired.action');

describe('connectionFactsOf', () => {
  it('reads what the host said of a connection, and nothing of what is no such field', () => {
    const facts = { org: 'UAT', proxy: 'HTTPS_PROXY', why: 'ENOTFOUND', status: 503 };
    expect(connectionFactsOf(facts)).toEqual(facts);
    expect(connectionFactsOf({ org: 3, status: '503', other: 'x' })).toEqual({});
    expect(connectionFactsOf('UAT')).toEqual({});
  });
});

describe('saidFacts', () => {
  it('writes a day as the reader does, the one Salesforce counts, and leaves any other word', () => {
    expect(saidFacts({ org: 'UAT', why: '2026-01-31' })).toEqual({
      org: 'UAT',
      why: 'Jan 31, 2026',
    });
    expect(saidFacts({ org: 'UAT', why: 'ENOTFOUND' })).toEqual({ org: 'UAT', why: 'ENOTFOUND' });
    expect(saidFacts({ org: 'UAT' })).toEqual({ org: 'UAT' });
  });
});

describe('endedSessionWords', () => {
  const error = {
    message:
      'Account could not be described: Session expired or invalid. The session with "UAT" ' +
      'expired while it was used. Reconnect it on the Organizations page.',
    said: 'Account could not be described: Session expired or invalid.',
    connection: { org: 'UAT' },
    sessionEnded: true,
  };

  it('keeps what the error says beside the refusal, then the org and what renews its session, once', () => {
    expect(endedSessionWords(error, t)).toBe(
      'Account could not be described: Session expired or invalid. The session with UAT has ' +
        `expired. ${RENEW}`,
    );
  });

  it('takes the page’s own words of what the error says beside it, when it has some', () => {
    const known = vi.fn(() => 'Account n’a pas pu être décrit.');
    expect(endedSessionWords(error, t, known)).toMatch(/^Account n’a pas pu être décrit\. The /);
    expect(known).toHaveBeenCalledExactlyOnceWith(error.said);
  });

  it.each([
    ['of an error with no session ended', { ...error, sessionEnded: undefined }],
    ['of one that says no more than the refusal', { ...error, said: undefined }],
    ['of one whose org the host did not name', { ...error, connection: undefined }],
  ])('says nothing %s', (_case, payload) => {
    expect(endedSessionWords(payload, t)).toBeUndefined();
  });
});

describe('targetLostWords', () => {
  const { errors } = en;
  const RESUME = errors.targetLost.thenResume;
  const lost = (
    loss: string,
    code: string | undefined,
    connection?: Record<string, unknown>,
    resumable = true,
  ) => ({
    message: 'The target could no longer be written to (…), and the run stopped there.',
    code: 'EXECUTE_ERROR',
    targetLost: { loss, ...(code ? { code } : {}) },
    ...(connection ? { connection } : {}),
    result: { forgeId: 'f-1', ...(resumable ? { resumable: true } : {}) },
  });

  it.each([
    [
      'a session that ended',
      lost('session', 'ORG_AUTH_EXPIRED', { org: 'UAT' }),
      `The session with UAT has expired. ${RENEW} ${RESUME}`,
    ],
    [
      'one whose org the host did not name',
      lost('session', undefined),
      `${errors.orgAuthExpired.explanation} ${RENEW} ${RESUME}`,
    ],
    [
      'a certificate refused',
      lost('unreached', 'CERTIFICATE_NOT_TRUSTED', { org: 'UAT', why: 'CERT_UNTRUSTED' }),
      `${errors.certificateNotTrusted.named.replace('{{org}}', 'UAT').replace('{{why}}', 'CERT_UNTRUSTED')} ${errors.certificateNotTrusted.action} ${RESUME}`,
    ],
    [
      'a name not found',
      lost('unreached', 'ORG_NOT_REACHED', { org: 'UAT', why: 'ENOTFOUND' }),
      `${errors.orgNotReached.named.replace('{{org}}', 'UAT').replace('{{why}}', 'ENOTFOUND')} ${errors.orgNotReached.action} ${RESUME}`,
    ],
    [
      'an org that does not answer',
      lost('unreached', 'ORG_TEMPORARILY_UNREACHABLE'),
      `${errors.orgTemporarilyUnreachable.explanation} ${errors.orgTemporarilyUnreachable.action} ${RESUME}`,
    ],
    [
      'what the host has no code for',
      lost('unreached', undefined),
      `${errors.orgNotReached.explanation} ${errors.orgNotReached.action} ${RESUME}`,
    ],
    [
      'its API requests, all given',
      lost('requests', undefined),
      `${errors.targetLost.requests} ${RESUME}`,
    ],
  ])('says %s, and that the run is then resumed', (_what, payload, said) => {
    expect(targetLostWords(payload, t)).toBe(said);
  });

  it('offers no resume of a run kept in no journal, nor into a scratch org past its date', () => {
    const ended = `The session with UAT has expired. ${RENEW}`;
    const gone = { org: 'UAT', why: '2026-01-31' };
    expect(targetLostWords(lost('session', 'ORG_AUTH_EXPIRED', { org: 'UAT' }, false), t)).toBe(
      ended,
    );
    expect(
      targetLostWords(
        { ...lost('session', 'ORG_AUTH_EXPIRED', { org: 'UAT' }), result: undefined },
        t,
      ),
    ).toBe(ended);
    expect(targetLostWords(lost('unreached', 'SCRATCH_ORG_EXPIRED', gone), t)).toMatch(
      /^The scratch org UAT expired on Jan 31, 2026: .* disconnect the one that expired\.$/,
    );
  });

  it('leaves any other error as it is', () => {
    expect(targetLostWords({ message: 'No such column', code: 'EXECUTE_ERROR' }, t)).toBe(
      undefined,
    );
    expect(targetLostWords({ targetLost: { loss: 'moved' } }, t)).toBeUndefined();
    expect(targetLostWords({ targetLost: 'session' }, t)).toBeUndefined();
  });

  it('is the one thing a banner says, with no hint of the same under it', () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    const french = i18n.getFixedT('fr');
    const inFrench = (key: string, options?: Record<string, unknown>) => french(key, options);
    expect(targetLostWords(lost('session', 'ORG_AUTH_EXPIRED', { org: 'UAT' }), inFrench)).toBe(
      'La session avec UAT a expiré. Reconnectez-la depuis la page Organisations (Reconnecter, ' +
        "sur sa carte). Reprenez ensuite l'exécution : ce qu'elle a écrit est gardé.",
    );
    const said = [
      ['session', 'ORG_AUTH_EXPIRED', { org: 'UAT' }],
      ['unreached', 'ORG_NOT_REACHED', { org: 'UAT', why: 'ENOTFOUND' }],
      ['unreached', 'ORG_NOT_REACHED', { org: 'UAT', why: 'ECONNREFUSED' }],
      ['unreached', 'PROXY_REFUSED', { org: 'UAT', status: 407 }],
      ['unreached', 'CERTIFICATE_EXPIRED', { org: 'UAT', why: 'CERT_HAS_EXPIRED' }],
      ['unreached', 'ORG_UNAVAILABLE', { org: 'UAT', status: 503 }],
      ['requests', undefined, undefined],
    ] as const;
    for (const [loss, code, facts] of said) {
      const words = targetLostWords(lost(loss, code, facts), inFrench) ?? '';
      expect(words.endsWith(fr.errors.targetLost.thenResume)).toBe(true);
      const hint = translateError(words, { code: 'EXECUTE_ERROR', module: 'forge' });
      expect([words, hintNotSaid(hint, words, inFrench)]).toEqual([words, null]);
    }
  });
});

describe('hintNotSaid', () => {
  const refused = 'INVALID_SESSION_ID: Session expired or invalid';

  it('drops the hint of a refused session under a message that says how it is renewed', () => {
    const hint = translateError(refused);
    expect(hint?.code).toBe('INVALID_SESSION_ID');
    expect(hintNotSaid(hint, `${refused}. ${RENEW}`, t)).toBeNull();
    expect(hintNotSaid(hint, refused, t)).toBe(hint);
  });

  it('keeps the hint of any other error, and none for none', () => {
    const locked = translateError('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access');
    expect(hintNotSaid(locked, `The record is locked. ${RENEW}`, t)).toBe(locked);
    expect(hintNotSaid(null, RENEW, t)).toBeNull();
  });
});
