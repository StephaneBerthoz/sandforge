import { describe, it, expect } from 'vitest';
import { isAuthError, isRefusalAlone } from './isAuthError.js';

describe('isAuthError', () => {
  it('detects Salesforce auth error codes inside the message', () => {
    expect(isAuthError(new Error('INVALID_SESSION_ID: Session expired or invalid'))).toBe(true);
    expect(isAuthError(new Error('INVALID_AUTH_HEADER'))).toBe(true);
    expect(isAuthError(new Error('SESSION_EXPIRED'))).toBe(true);
  });

  it('detects the Salesforce session expiry message', () => {
    expect(isAuthError(new Error('Session expired or invalid'))).toBe(true);
  });

  it('detects structured jsforce error properties', () => {
    expect(isAuthError(Object.assign(new Error('x'), { errorCode: 'INVALID_SESSION_ID' }))).toBe(
      true,
    );
    expect(isAuthError(Object.assign(new Error('x'), { errorCode: 'INVALID_AUTH_HEADER' }))).toBe(
      true,
    );
    expect(isAuthError(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))).toBe(true);
  });

  it('detects raw HTTP 401 Unauthorized messages', () => {
    expect(isAuthError(new Error('401 Unauthorized'))).toBe(true);
    expect(isAuthError(new Error('HTTP 401: request unauthorized'))).toBe(true);
  });

  it('detects auth codes in non-Error values', () => {
    expect(isAuthError('INVALID_SESSION_ID')).toBe(true);
  });

  it('rejects non-auth errors', () => {
    expect(isAuthError(new Error('NETWORK_ERROR'))).toBe(false);
    expect(isAuthError(new Error('REQUEST_LIMIT_EXCEEDED'))).toBe(false);
    expect(isAuthError(new Error('INSUFFICIENT_ACCESS_OR_READONLY'))).toBe(false);
    expect(isAuthError(Object.assign(new Error('boom'), { statusCode: 500 }))).toBe(false);
    expect(isAuthError(Object.assign(new Error('boom'), { errorCode: 'DUPLICATE_VALUE' }))).toBe(
      false,
    );
  });

  it('does not misclassify messages containing 401 for other reasons', () => {
    expect(isAuthError(new Error('Processed 401 records'))).toBe(false);
  });

  it('handles non-error values', () => {
    expect(isAuthError(undefined)).toBe(false);
    expect(isAuthError(null)).toBe(false);
    expect(isAuthError(42)).toBe(false);
  });
});

describe('isRefusalAlone', () => {
  const RAW = 'Session expired or invalid';

  it.each([
    ['its message', new Error(RAW)],
    ['its code and its message', new Error(`INVALID_SESSION_ID: ${RAW}`)],
    ['its code alone', new Error('INVALID_AUTH_HEADER')],
    ['a string', `INVALID_SESSION_ID: ${RAW}.`],
    ['an HTTP answer with no body to read', new Error('401 Unauthorized')],
    [
      'the error jsforce gives a REST call',
      Object.assign(new Error('This session is not valid for use with the REST API'), {
        name: 'INVALID_SESSION_ID',
        errorCode: 'INVALID_SESSION_ID',
      }),
    ],
    [
      'the fault of a SOAP call',
      Object.assign(
        new Error('INVALID_SESSION_ID: Invalid Session ID found in SessionHeader: Illegal Session'),
        { name: 'sf:INVALID_SESSION_ID', errorCode: 'sf:INVALID_SESSION_ID' },
      ),
    ],
    [
      'an answer jsforce read as text, the refusal whole in it',
      Object.assign(new Error(`[{"message":"${RAW}","errorCode":"INVALID_SESSION_ID"}]`), {
        name: 'ERROR_HTTP_401',
        errorCode: 'ERROR_HTTP_401',
      }),
    ],
    [
      'the one refusal of an answer to several calls',
      Object.assign(new Error('Multiple errors returned.'), {
        name: 'MULTIPLE_API_ERRORS',
        errorCode: 'MULTIPLE_API_ERRORS',
        data: [
          { message: RAW, errorCode: 'INVALID_SESSION_ID' },
          { message: RAW, errorCode: 'INVALID_SESSION_ID' },
        ],
      }),
    ],
  ])('holds for the refusal as the org gave it: %s', (_case, err) => {
    expect(isRefusalAlone(err)).toBe(true);
  });

  it.each([
    ['what a run did', new Error(`INVALID_SESSION_ID: ${RAW} — 12 masked before it stopped`)],
    ['what a load left', new Error(`INVALID_SESSION_ID: ${RAW}\nThe load failed after it wrote`)],
    ['what was being read', new Error(`Account could not be described: ${RAW}`)],
    [
      'another refusal of the same answer',
      Object.assign(new Error('Multiple errors returned.'), {
        name: 'MULTIPLE_API_ERRORS',
        errorCode: 'MULTIPLE_API_ERRORS',
        data: [
          { message: RAW, errorCode: 'INVALID_SESSION_ID' },
          { message: 'No such column', errorCode: 'INVALID_FIELD' },
        ],
      }),
    ],
    ['nothing of a session', new Error('No such column')],
    ['nothing at all', undefined],
  ])('does not for an error that says %s', (_case, err) => {
    expect(isRefusalAlone(err)).toBe(false);
  });
});
