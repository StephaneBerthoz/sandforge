import { describe, expect, it, vi } from 'vitest';
import { translateError } from '@sandforge/shared';
import i18n from '../i18n';
import { connectionFactsOf, endedSessionWords, hintNotSaid, saidFacts } from './connectionWords';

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
