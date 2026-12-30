/**
 * An encrypted connection to an org that could not be opened, told by what
 * Node, or `sf` that relays Node, says of it. Node names each reason by a code
 * and by a sentence of OpenSSL's; the build VS Code runs on words some of them
 * otherwise ("self signed certificate"). A message `sf` relays has the
 * sentence alone.
 *
 * Its advice, to run Node with `--use-system-ca`, is one nobody can follow in
 * VS Code: what to do is said in place of it.
 */

/** Why the connection was not opened, as a page and `--json` name it. */
export type TlsRefusalCode =
  /** Its certificate is signed by an authority this machine does not know. */
  | 'CERTIFICATE_NOT_TRUSTED'
  /** Its certificate is past its date, or before it, by the clock of this machine. */
  | 'CERTIFICATE_EXPIRED'
  /** Its certificate is one of another address. */
  | 'CERTIFICATE_WRONG_NAME'
  /** What answered does not speak TLS. */
  | 'TLS_FAILED';

/** Why an encrypted connection was not opened. */
export interface TlsRefusal {
  code: TlsRefusalCode;
  /** Node's own code for it, which a support team or a search engine knows. */
  system: string;
}

/** Each reason, by Node's code, with the sentence that says it. */
const REASONS: ReadonlyArray<readonly [TlsRefusalCode, string, RegExp]> = [
  [
    'CERTIFICATE_NOT_TRUSTED',
    'SELF_SIGNED_CERT_IN_CHAIN',
    /self[- ]signed certificate in certificate chain/i,
  ],
  ['CERTIFICATE_NOT_TRUSTED', 'DEPTH_ZERO_SELF_SIGNED_CERT', /self[- ]signed certificate/i],
  [
    'CERTIFICATE_NOT_TRUSTED',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    /unable to verify the first certificate/i,
  ],
  [
    'CERTIFICATE_NOT_TRUSTED',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    /unable to get local issuer certificate/i,
  ],
  ['CERTIFICATE_NOT_TRUSTED', 'UNABLE_TO_GET_ISSUER_CERT', /unable to get issuer certificate/i],
  ['CERTIFICATE_NOT_TRUSTED', 'CERT_UNTRUSTED', /certificate not trusted/i],
  ['CERTIFICATE_EXPIRED', 'CERT_HAS_EXPIRED', /certificate has expired/i],
  ['CERTIFICATE_EXPIRED', 'CERT_NOT_YET_VALID', /certificate is not yet valid/i],
  [
    'CERTIFICATE_WRONG_NAME',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    /hostname\/ip does not match certificate's altnames/i,
  ],
  ['TLS_FAILED', 'EPROTO', /(?:write|read) EPROTO\b/],
];

/** Where the reason of a failed call starts: at its message's start, or after what names the call. */
const REASON = /^(?:[\s\S]*\breason: )?([\s\S]*)$/;

/** The reason Node's `code` is, or nothing for any other code. */
export function tlsRefusalOfCode(code: string): TlsRefusal | undefined {
  // OpenSSL's own errors, each under a code of its own.
  if (/^ERR_SSL_/.test(code)) return { code: 'TLS_FAILED', system: code };
  const known = REASONS.find(([, system]) => system === code);
  return known && { code: known[0], system: known[1] };
}

/**
 * The reason `text` gives, in Node's words, for a connection not opened: read
 * at the start of what it says of the call, since a certificate is spoken of
 * in many an answer of Salesforce too.
 */
export function tlsRefusalIn(text: string): TlsRefusal | undefined {
  const reason = REASON.exec(text)?.[1] ?? '';
  const found = REASONS.map(([code, system, words]) => ({
    code,
    system,
    at: Math.max(reason.search(words), reason.startsWith(system) ? 0 : -1),
  })).find(({ at }) => at === 0);
  return found && { code: found.code, system: found.system };
}
