import { describe, expect, it } from 'vitest';

import { ProxyRefusedError } from '../../core/common/orgNotReached.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import {
  neverSentCode,
  neverSentOf,
  noneWrittenWords,
  ofThemNeverSent,
  withNeverSent,
} from './neverSent.js';

const coded = (code: string, message = code): Error => Object.assign(new Error(message), { code });
const answered = (errorCode: string, message: string): Error =>
  Object.assign(new Error(message), { errorCode });

const unreached = coded('ECONNREFUSED', 'connect ECONNREFUSED 192.0.2.1:443');
const cut = coded('ECONNRESET', 'read ECONNRESET');
const limit = answered('REQUEST_LIMIT_EXCEEDED', 'TotalRequests Limit exceeded.');
const session = answered('INVALID_SESSION_ID', 'Session expired or invalid');
const refused = answered('INVALID_FIELD', 'No such column');

const thrown = (err: unknown) => ({ thrown: err, left: whatTheWriteLeft(err) });

describe('the rows no call carried to the target', () => {
  it.each([
    ['no connection', unreached, 'ORG_TEMPORARILY_UNREACHABLE'],
    [
      'its proxy',
      new ProxyRefusedError('The proxy refused it.', 'Sign in to it.', 407),
      'PROXY_REFUSED',
    ],
    ['its requests spent', limit, 'REQUEST_LIMIT_EXCEEDED'],
    ['its session over', session, 'SESSION_REFUSED'],
    ['an answer lost', cut, undefined],
    ['a refusal', refused, undefined],
  ] as const)('are coded by what stops the calls: %s', (_what, err, code) => {
    expect(neverSentCode(err)).toBe(code);
  });

  it('are those of the call too when it never arrived, and those after it alone when it did', () => {
    expect(neverSentOf(thrown(unreached), 200, 50)).toEqual({
      notSent: 250,
      code: 'ORG_TEMPORARILY_UNREACHABLE',
    });
    expect(neverSentOf(thrown(limit), 200, 50)).toEqual({
      notSent: 50,
      code: 'REQUEST_LIMIT_EXCEEDED',
    });
    expect(neverSentOf(thrown(cut), 200, 50)).toEqual({ notSent: 50 });
    expect(neverSentOf(thrown(refused), 200, 0)).toBeUndefined();
  });

  it('add up over the pages of an object', () => {
    const some = { notSent: 2, code: 'PROXY_REFUSED' as const };
    expect(withNeverSent(undefined, undefined)).toBeUndefined();
    expect(withNeverSent(some, undefined)).toBe(some);
    expect(withNeverSent(undefined, some)).toBe(some);
    expect(withNeverSent(some, { notSent: 3 })).toEqual({ notSent: 5, code: 'PROXY_REFUSED' });
  });

  it('are said so, alone or among the rows the target refused', () => {
    expect(ofThemNeverSent(undefined)).toBe('');
    expect(ofThemNeverSent({ notSent: 3 })).toBe(', 3 of them never sent');
    expect(noneWrittenWords('OrderItem', 3, 0, { notSent: 3 })).toBe(
      'Sent no OrderItem record: 3 not sent',
    );
    expect(noneWrittenWords('OrderItem', 3, 2, { notSent: 3 })).toBe(
      'Sent no OrderItem record: 5 not sent',
    );
    expect(noneWrittenWords('OrderItem', 300, 0, { notSent: 100 })).toBe(
      'Failed all OrderItem records: 300 failed, 100 of them never sent',
    );
    expect(noneWrittenWords('OrderItem', 3, 1, undefined)).toBe(
      'Failed all OrderItem records: 4 failed',
    );
  });
});
