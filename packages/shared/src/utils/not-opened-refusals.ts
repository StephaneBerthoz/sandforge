/**
 * What a refusal says of an org whose encrypted connection was not opened, a
 * certificate this machine does not take most often, told by the sentences
 * `core/common/tlsNotOpened.ts` writes in the extension: the tables of the
 * refusals that name an org not reached read them, and a page says them in the
 * words the error catalogue has for the same failure.
 */

import { wording, type Wording } from './wordings.js';

/** Each reason: its sentence, then what to do, by the keys of the catalogue. */
const NOT_OPENED = [
  [
    ['errors.certificateNotTrusted.named', 'errors.certificateNotTrusted.action'],
    'The certificate presented for {{_}} is not recognized ({{_}}): a company proxy or an ' +
      'antivirus probably opens the connection. Ask whoever runs it for its root certificate, ' +
      'name that file (PEM) in the NODE_EXTRA_CA_CERTS variable of this machine, then run the ' +
      'command again, or start VS Code again.',
  ],
  [
    ['errors.certificateExpired.named', 'errors.certificateExpired.action'],
    'The certificate presented for {{_}} is not valid on the date of this machine ({{_}}). Set ' +
      'the date and the time of this machine right. If they are, ask whoever runs the proxy or ' +
      'the antivirus that opens its connections to renew that certificate. Then try again.',
  ],
  [
    ['errors.certificateWrongName.named', 'errors.certificateWrongName.action'],
    'The certificate presented for {{_}} is one of another address ({{_}}): something on the way ' +
      'answered in its place. Open the org in a browser on this machine: a network that asks to ' +
      'sign in shows its page there. Then try again.',
  ],
  [
    ['errors.tlsFailed.named', 'errors.tlsFailed.action'],
    'No encrypted connection to {{_}} could be opened ({{_}}): what answered does not speak TLS. ' +
      'Ask whoever runs the network of this machine to let *.salesforce.com through on port 443, ' +
      'then try again.',
  ],
  [
    ['errors.proxyNotTls.explanation', 'errors.proxyNotTls.action'],
    'The proxy {{_}} does not speak TLS ({{_}}), which the https:// of its address asks for. ' +
      'Write its address with http:// in {{_}}, then try again.',
  ],
] as const;

/**
 * The wordings of an org not reached for one of those reasons.
 *
 * @param end - What the refusal ends on, with the key that says it, where its
 *   sentences are read together.
 */
export function notOpenedRefusals(end?: { key: string; said: string }): readonly Wording[] {
  return NOT_OPENED.map(([keys, said]) =>
    wording(
      end === undefined ? keys : [...keys, end.key],
      `{{org}} was not reached. ${said}${end === undefined ? '' : ` ${end.said}`}`,
    ),
  );
}
