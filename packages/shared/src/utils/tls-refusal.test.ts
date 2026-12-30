import { describe, expect, it } from 'vitest';
import { tlsRefusalIn, tlsRefusalOfCode } from './tls-refusal';

describe('tlsRefusalOfCode', () => {
  it.each([
    ['SELF_SIGNED_CERT_IN_CHAIN', 'CERTIFICATE_NOT_TRUSTED'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'CERTIFICATE_NOT_TRUSTED'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERTIFICATE_NOT_TRUSTED'],
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERTIFICATE_NOT_TRUSTED'],
    ['CERT_HAS_EXPIRED', 'CERTIFICATE_EXPIRED'],
    ['CERT_NOT_YET_VALID', 'CERTIFICATE_EXPIRED'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'CERTIFICATE_WRONG_NAME'],
    ['EPROTO', 'TLS_FAILED'],
    ['ERR_SSL_WRONG_VERSION_NUMBER', 'TLS_FAILED'],
  ])('knows %s', (system, code) => {
    expect(tlsRefusalOfCode(system)).toEqual({ code, system });
  });

  it('knows no other code', () => {
    for (const code of ['ENOTFOUND', 'ECONNRESET', 'INVALID_SESSION_ID', '']) {
      expect(tlsRefusalOfCode(code)).toBeUndefined();
    }
  });
});

describe('tlsRefusalIn', () => {
  const failed = (reason: string): string =>
    `request to https://acme.my.salesforce.com/services/oauth2/token failed, reason: ${reason}`;

  it.each([
    [
      'self-signed certificate; if the root CA is installed locally, try running Node.js with --use-system-ca',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
    ],
    // As the build VS Code runs on words it.
    ['self signed certificate in certificate chain', 'SELF_SIGNED_CERT_IN_CHAIN'],
    ['unable to verify the first certificate', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
    ['unable to get local issuer certificate', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'],
    ['certificate has expired', 'CERT_HAS_EXPIRED'],
    [
      "Hostname/IP does not match certificate's altnames: Host: acme.my.salesforce.com. is not in the cert's altnames",
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ],
    [
      'write EPROTO 80BB:error:0A00010B:SSL routines:ssl3_get_record:wrong version number:record.c:354:\n',
      'EPROTO',
    ],
  ])('knows the sentence "%s", alone and after the call it is of', (reason, system) => {
    const known = tlsRefusalOfCode(system);
    expect(tlsRefusalIn(reason)).toEqual(known);
    expect(tlsRefusalIn(failed(reason))).toEqual(known);
    expect(tlsRefusalIn(`sf could not show uat: ${failed(reason)}`)).toEqual(known);
  });

  it('knows the code where a message gives it alone', () => {
    expect(tlsRefusalIn(failed('CERT_HAS_EXPIRED'))?.code).toBe('CERTIFICATE_EXPIRED');
  });

  it('takes no answer of Salesforce that speaks of a certificate for one', () => {
    for (const said of [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: The certificate has expired, renew it.',
      'INVALID_FIELD: No such column Certificate_Has_Expired__c',
      'getaddrinfo ENOTFOUND acme.my.salesforce.com',
      '',
    ]) {
      expect(tlsRefusalIn(said)).toBeUndefined();
    }
  });
});
