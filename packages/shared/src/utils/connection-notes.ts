/**
 * What the results of a run say of a call its org did not have, or did not
 * answer as an org does: a proxy that refused it, a network with no way to the
 * org, a certificate that is not taken, a session that ended, a web page in
 * place of an answer; and of a clone stopped as its target went that way.
 * Written on each record of the call, or as the reason a run failed, by the
 * errors of the connection (`orgNotReached.ts`, `tlsNotOpened.ts`,
 * `webPage.ts`, `ConnectionHelper.ts`, `targetWatch.ts`, in the extension),
 * and told by its words, as the sentences every run writes are
 * (`run-notes.ts`), which reads these with its own. What an error's code is
 * worded by is said in the same words here (`errors.*`).
 */
import { wording, type Wording, type WordingLists } from './wordings.js';

const TRY_AGAIN_FIRST = 'Try again in a moment. If it says so again, ask whoever runs ';
const WITHOUT_THEM = 'name a proxy there that takes this machine without them. Then try again.';
const WHERE_NONE_IS_NEEDED = '{{by:namedBy}} where this machine needs no proxy. Then try again.';
const SESSION_EXPIRED = 'The session with "{{quoted}}" has expired and could not be renewed';
const RECONNECT = 'Reconnect it on the Organizations page (Try Reconnect on its card). (cause: ';
const SALESFORCE_MAY_BE_DOWN =
  'Salesforce may be down: status.salesforce.com says so. If it announces nothing, ';

/** What names a proxy: a variable of the machine, or a setting of the editor. */
const NAMED_BY: readonly Wording[] = [
  wording('runNotes.connection.named.setting', 'the "http.proxy" setting of VS Code'),
  wording('runNotes.connection.named.variable', '{{apiName}}'),
];

/** The lists a sentence of a connection holds, each item said by a key of its own. */
export const CONNECTION_LISTS: WordingLists = {
  /** The proxy that opens a sentence. */
  proxies: [
    wording('runNotes.connection.proxy.unnamed', 'The proxy this machine goes through'),
    wording('runNotes.connection.proxy.at', 'The proxy {{by:namedBy}} names, {{url}},'),
    wording('runNotes.connection.proxy.named', 'The proxy {{by:namedBy}} names'),
  ],
  /** The same, within a sentence. */
  thatProxy: [
    wording('runNotes.connection.fix.theProxyAt', 'the proxy {{by:namedBy}} names, {{url}},'),
    wording('runNotes.connection.fix.theProxy', 'the proxy {{by:namedBy}} names'),
  ],
  namedBy: NAMED_BY,
  /** Why a proxy that asks who calls refused. */
  signIns: [
    wording('runNotes.connection.notTaken', 'did not take the user and the password it was given'),
    wording('runNotes.connection.asks', 'asks for a user and a password'),
  ],
};

/** Every sentence a connection that failed says. */
export const CONNECTION_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.connection.refused.signIn',
    '{{who:proxies}} refused the call to {{host}}: it {{asks:signIns}} ({{httpStatus}}).',
  ),
  wording(
    'runNotes.connection.refused.whole',
    '{{who:proxies}} refused the call to {{host}} ({{httpStatus}}).',
  ),
  wording(
    'runNotes.connection.refused.beyond',
    '{{who:proxies}} could not reach {{host}} ({{httpStatus}}).',
  ),
  wording(
    'runNotes.connection.notCalled',
    '{{who:proxies}} was not called: the user or the password in its address holds a special ' +
      'character written as it is, and the address cannot be read.',
  ),
  wording('runNotes.connection.hungUp', '{{who:proxies}} hung up without an answer.'),
  wording(
    'runNotes.connection.notTls',
    '{{who:proxies}} does not speak TLS ({{why}}), which the https:// of its address asks for.',
  ),
  // The certificate of what answered.
  wording(
    'errors.certificateNotTrusted.named',
    'The certificate presented for {{org}} is not recognized ({{why}}): a company proxy or an ' +
      'antivirus probably opens the connection.',
  ),
  wording(
    'errors.certificateNotTrusted.action',
    'Ask whoever runs it for its root certificate, name that file (PEM) in the ' +
      'NODE_EXTRA_CA_CERTS variable of this machine, then run the command again, or start VS ' +
      'Code again.',
  ),
  wording(
    'errors.certificateExpired.named',
    'The certificate presented for {{org}} is not valid on the date of this machine ({{why}}).',
  ),
  wording(
    'errors.certificateExpired.action',
    'Set the date and the time of this machine right. If they are, ask whoever runs the proxy or ' +
      'the antivirus that opens its connections to renew that certificate. Then try again.',
  ),
  wording(
    'errors.certificateWrongName.named',
    'The certificate presented for {{org}} is one of another address ({{why}}): something on the ' +
      'way answered in its place.',
  ),
  wording(
    'errors.certificateWrongName.action',
    'Open the org in a browser on this machine: a network that asks to sign in shows its page ' +
      'there. Then try again.',
  ),
  wording(
    'errors.tlsFailed.named',
    'No encrypted connection to {{org}} could be opened ({{why}}): what answered does not speak TLS.',
  ),
  wording(
    'errors.tlsFailed.action',
    'Ask whoever runs the network of this machine to let *.salesforce.com through on port 443, ' +
      'then try again.',
  ),
  wording('runNotes.connection.noAnswer', '{{who:proxies}} did not answer ({{why}}).'),
  wording('runNotes.connection.notReached', '{{org}} could not be reached ({{why}}).'),
  wording(
    'runNotes.connection.neverSent',
    'The connection to {{org}} was lost before the call was sent: the org never had it.',
  ),
  wording('runNotes.connection.sentAgain', '{{why}}; sent again: {{again}}'),
  // What to do about each.
  wording(
    'runNotes.connection.fix.checkUser',
    'Check the user and the password in {{by:namedBy}}, each special character as its %XX code, ' +
      `or ${WITHOUT_THEM}`,
  ),
  wording(
    'runNotes.connection.fix.putUserThere',
    'Put the user and the password it asks for in the address of that proxy, before its host ' +
      `(http://<user>:<password>@<host>:<port>, each special character as its %XX code), or ` +
      WITHOUT_THEM,
  ),
  wording(
    'runNotes.connection.fix.putUser',
    'Put the user and the password it asks for in {{by:namedBy}}, before its host ' +
      `(http://<user>:<password>@<host>:<port>, each special character as its %XX code), or ` +
      WITHOUT_THEM,
  ),
  wording(
    'runNotes.connection.fix.askWhetherItReaches',
    `${TRY_AGAIN_FIRST}that proxy whether it reaches *.salesforce.com on port 443.`,
  ),
  wording(
    'runNotes.connection.fix.askWhyItCloses',
    `${TRY_AGAIN_FIRST}{{who:thatProxy}}[,|] why it closes connections to *.salesforce.com.`,
  ),
  wording(
    'runNotes.connection.fix.allow',
    'Ask whoever runs that proxy to allow *.salesforce.com on port 443, {{host}} among them. ' +
      'Then try again.',
  ),
  wording(
    'runNotes.connection.fix.checkNetwork',
    'Check the network of this machine, then try again. Where it goes out through a proxy, ' +
      'HTTPS_PROXY names it.',
  ),
  wording(
    'runNotes.connection.fix.writeAddress',
    `Write its address as http://<host>:<port>, or empty ${WHERE_NONE_IS_NEEDED}`,
  ),
  wording(
    'runNotes.connection.fix.checkAddress',
    `Check that address, or empty ${WHERE_NONE_IS_NEEDED}`,
  ),
  wording(
    'runNotes.connection.fix.writeHttp',
    'Write its address with http:// in {{by:namedBy}}, then try again.',
  ),
  wording(
    'runNotes.connection.fix.writeCodes',
    'Write each one as its %XX code in {{by:namedBy}}: %23 for #, %2F for /, %3F for ?, %5C for ' +
      '\\, %25 for %. Then try again.',
  ),
  // The session of an org, and an org that failed several times.
  wording('runNotes.connection.session.expired', `${SESSION_EXPIRED}. ${RECONNECT}{{why}})`),
  wording(
    'runNotes.connection.session.expiredOrUnreached',
    `${SESSION_EXPIRED}: its login has ended, or sf did not reach Salesforce. Try again first. ` +
      `If it still fails: ${RECONNECT}{{why}})`,
  ),
  wording(
    'runNotes.connection.session.scratchExpired',
    'The scratch org "{{quoted}}" expired on {{date}}: Salesforce deletes a scratch org when it ' +
      'expires, and no reconnect brings it back. Create a new one and import it. (cause: {{why}})',
  ),
  wording(
    'runNotes.connection.session.waits',
    '"{{quoted}}" failed several times in a row, so SandForge waits a moment before calling it ' +
      'again. Try again in a minute.',
  ),
  wording('errors.orgAuthExpired.named', 'The session with "{{org}}" expired while it was used.'),
  wording(
    'errors.orgAuthExpired.action',
    'Reconnect it on the Organizations page (Try Reconnect on its card).',
  ),
  wording('runNotes.connection.session.cause', '(cause: {{why}})'),
  wording('runNotes.connection.session.failed', 'Connection failed for "{{quoted}}": {{why}}'),
  wording('runNotes.connection.session.notReached', '"{{quoted}}" was not reached.'),
  // A clone stopped as its target went, and what there is to do before it is taken up.
  wording(
    'runNotes.connection.target.lost',
    'The target could no longer be written to ({{why}}), and the run stopped there: what it ' +
      'wrote is kept, and nothing after it was sent.',
  ),
  wording(
    'runNotes.connection.target.session',
    'Its session is over: connect to the target org again, then resume the run.',
  ),
  wording(
    'runNotes.connection.target.unreached',
    'No call reaches it: resume the run once the target org answers again.',
  ),
  wording(
    'runNotes.connection.target.requests',
    'It gives no more API requests until its last 24 hours hold fewer: resume the run once it does.',
  ),
  wording(
    'runNotes.connection.target.goneForGood',
    'What the run wrote went with that org: run the clone again into another one.',
  ),
  wording('runNotes.connection.target.doThatFirst', 'Do that first.'),
  wording('runNotes.connection.target.thenResume', 'Then resume the run.'),
  // A page, or nothing, where Salesforce answers data.
  wording(
    'runNotes.connection.answer.page',
    '{{httpStatus}}, with a web page where the API of Salesforce answers data.',
  ),
  wording('runNotes.connection.answer.nothing', '{{httpStatus}}, with nothing in the answer.'),
  wording(
    'runNotes.connection.answer.checkTheOrg',
    'Check that the org still exists, at this address.',
  ),
  wording(
    'runNotes.connection.answer.downOrAPage',
    `${SALESFORCE_MAY_BE_DOWN}open the org in a browser on this machine to see whose page it is.`,
  ),
  wording('runNotes.connection.answer.down', `${SALESFORCE_MAY_BE_DOWN}try again in a moment.`),
  wording(
    'runNotes.connection.answer.readThePage',
    'Open the org in a browser on this machine to read that page.',
  ),
];
