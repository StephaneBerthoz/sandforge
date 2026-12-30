import { describe, expect, it } from 'vitest';

import { codeOfRefusal, soapRefusalOf } from './soapRefusal.js';

const refusal = (errorCode: string, message = errorCode): Error =>
  Object.assign(new Error(message), { errorCode });

describe('soapRefusalOf', () => {
  it.each([
    'API_DISABLED_FOR_ORG',
    'CLIENT_NOT_ACCESSIBLE_FOR_USER',
    'INVALID_SESSION_ID',
    'UNSUPPORTED_API_VERSION',
    'ERROR_HTTP_403',
    'ERROR_HTTP_404',
  ])('holds for the next calls: %s', (code) => {
    expect(soapRefusalOf(refusal(code))).toBe('lasts');
  });

  it('holds for the next calls when the call was refused before it was sent, or is not known', () => {
    expect(soapRefusalOf(new Error('SOAP API does not support JWT-based access tokens'))).toBe(
      'lasts',
    );
    expect(
      soapRefusalOf(refusal('soapenv:Client', 'No operation available for request {urn}update')),
    ).toBe('lasts');
  });

  it.each(['SERVER_UNAVAILABLE', 'API_CURRENTLY_DISABLED', 'UNABLE_TO_LOCK_ROW'])(
    'goes by itself: %s',
    (code) => {
      expect(soapRefusalOf(refusal(code))).toBe('passes');
    },
  );

  it.each(['UNKNOWN_EXCEPTION', 'soapenv:Client', 'REQUEST_RUNNING_TOO_LONG'])(
    'says neither: %s',
    (code) => {
      expect(soapRefusalOf(refusal(code))).toBe('untold');
    },
  );
});

describe('codeOfRefusal', () => {
  it('is the code the org gave, and none of what came with none', () => {
    expect(codeOfRefusal(refusal('SERVER_UNAVAILABLE'))).toBe('SERVER_UNAVAILABLE');
    expect(codeOfRefusal(new Error('x'))).toBeUndefined();
    expect(codeOfRefusal({ errorCode: 5 })).toBeUndefined();
    expect(codeOfRefusal(undefined)).toBeUndefined();
  });
});
