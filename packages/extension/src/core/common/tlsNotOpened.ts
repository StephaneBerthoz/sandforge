/**
 * An encrypted connection to an org that was never opened: something on the
 * way, a company proxy or an antivirus that reads what leaves the machine,
 * answered under a certificate this machine does not know, one past its date
 * or one of another address; or what answered does not speak TLS.
 *
 * Node's words for it went to the reader as they came: "request to … failed,
 * reason: self signed certificate; if the root CA is installed locally, try
 * running Node.js with --use-system-ca", in English, with an advice nobody
 * can follow in VS Code. Each reason has a sentence here, and one thing to
 * do, for the panel as for a terminal.
 */

import { tlsRefusalIn, tlsRefusalOfCode, type TlsRefusal } from '@sandforge/shared';
import { messageThrown } from './extractErrorMessage.js';
import {
  OrgNotReachedError,
  proxyFact,
  type NamedProxy,
  type RefusedOnTheWay,
} from './orgNotReached.js';

/** Why the connection `err` is of was not opened: by its code, its message, or what caused it. */
export function tlsRefusalOf(err: unknown): TlsRefusal | undefined {
  if (typeof err === 'string') return tlsRefusalIn(err);
  if (typeof err !== 'object' || err === null) return undefined;
  const { code, cause } = err as { code?: unknown; cause?: unknown };
  const coded = typeof code === 'string' ? tlsRefusalOfCode(code) : undefined;
  return coded ?? tlsRefusalIn(messageThrown(err)) ?? tlsRefusalOf(cause);
}

/** What to do about a certificate this machine does not know. */
export const TRUST_IT =
  'Ask whoever runs it for its root certificate, name that file (PEM) in the NODE_EXTRA_CA_CERTS ' +
  'variable of this machine, then run the command again, or start VS Code again.';

/** What happened and what to do, by reason, `org` being what the connection was for. */
const SENTENCES: Readonly<
  Record<TlsRefusal['code'], (org: string, system: string) => readonly [string, string]>
> = {
  CERTIFICATE_NOT_TRUSTED: (org, system) => [
    `The certificate presented for ${org} is not recognized (${system}): a company proxy or an ` +
      'antivirus probably opens the connection.',
    TRUST_IT,
  ],
  CERTIFICATE_EXPIRED: (org, system) => [
    `The certificate presented for ${org} is not valid on the date of this machine (${system}).`,
    'Set the date and the time of this machine right. If they are, ask whoever runs the proxy or ' +
      'the antivirus that opens its connections to renew that certificate. Then try again.',
  ],
  CERTIFICATE_WRONG_NAME: (org, system) => [
    `The certificate presented for ${org} is one of another address (${system}): something on ` +
      'the way answered in its place.',
    'Open the org in a browser on this machine: a network that asks to sign in shows its page ' +
      'there. Then try again.',
  ],
  TLS_FAILED: (org, system) => [
    `No encrypted connection to ${org} could be opened (${system}): what answered does not speak TLS.`,
    'Ask whoever runs the network of this machine to let *.salesforce.com through on port 443, ' +
      'then try again.',
  ],
};

/**
 * The error of a call whose connection was refused so: nothing of it was sent,
 * and it is not sent again, what refused it being there still.
 *
 * @param org - What the org is called, or its host.
 * @param proxy - The proxy the call goes through, when it goes through one.
 */
export function tlsNotOpened(
  { code, system }: TlsRefusal,
  org: string,
  proxy?: NamedProxy,
): OrgNotReachedError {
  const refused = (
    refusedAs: RefusedOnTheWay,
    [said, fix]: readonly [string, string],
  ): OrgNotReachedError =>
    new OrgNotReachedError(said, fix, {
      code: system,
      refusedAs,
      words: { code: refusedAs, facts: { org, why: system, ...proxyFact(proxy) } },
    });
  // Most proxies are called in the clear, one that opens encrypted connections included.
  if (code === 'TLS_FAILED' && proxy?.address?.startsWith('https://')) {
    return refused('PROXY_NOT_TLS', [
      `The proxy ${proxy.namedBy} names, ${proxy.address}, does not speak TLS (${system}), which ` +
        'the https:// of its address asks for.',
      `Write its address with http:// in ${proxy.namedBy}, then try again.`,
    ]);
  }
  return refused(code, SENTENCES[code](org, system));
}
