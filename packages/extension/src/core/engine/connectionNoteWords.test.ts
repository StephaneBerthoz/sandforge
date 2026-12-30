import { runNoteWords, type SyncNoteWords } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import {
  neverLeft,
  notReached,
  proxyHungUp,
  proxyUnreadable,
  refusedByProxy,
  type NamedProxy,
} from '../common/orgNotReached.js';
import { tlsNotOpened } from '../common/tlsNotOpened.js';
import { refusedWithoutAnAnswer } from '../common/webPage.js';
import { sessionRenewalWords } from '../connection/ConnectionHelper.js';
import { OrgConnectionError } from '../connection/OrgConnectionError.js';
import { namedProxy } from '../connection/proxyFor.js';
import { sessionEndedWords } from '../connection/refusedSession.js';
import { ForgeTargetLostError, type TargetLoss } from '../../modules/forge/targetWatch.js';
import { sendUntilAnswered } from './sameSentTwice.js';

/** The keys the panel says a line by, those of what its sentences hold among them, in order. */
function keysIn(words: readonly SyncNoteWords[] | undefined): string[] {
  return (words ?? []).flatMap(({ key, params }) => [
    key.replace(/^runNotes\.connection\./, ''),
    ...Object.values(params).flatMap((held) => (typeof held === 'object' ? keysIn(held) : [])),
  ]);
}

const HOST = 'acme.my.salesforce.com';
const URL_OF_THE_CALL = `https://${HOST}/services/data/v66.0/composite/sobjects`;
/** What a user calls an org: words, a point among them. */
const NAMED = 'Sales UAT 2.0';
const PROXY = namedProxy('HTTPS_PROXY', 'http://proxy.example.test:8080');
const SIGNED = namedProxy('HTTPS_PROXY', 'http://user:pass@proxy.example.test:8080');
const OF_THE_EDITOR = namedProxy(
  'the "http.proxy" setting of VS Code',
  'http://proxy.example.test:8080',
);
const NO_ADDRESS: NamedProxy = { namedBy: 'HTTPS_PROXY', signsIn: false };

const lost = (code: string, reason: string): Error =>
  Object.assign(new Error(`request to ${URL_OF_THE_CALL} failed, reason: ${reason}`), { code });

const messageOf = (err: unknown): string => (err as Error).message;

describe('what a run says of a call that never reached the org, as the panel is told it', () => {
  it.each<[what: string, message: string, keys: string[]]>([
    [
      'a proxy that asks who calls',
      messageOf(refusedByProxy(407, HOST, PROXY)),
      ['refused.signIn', 'proxy.at', 'named.variable', 'asks', 'fix.putUser', 'named.variable'],
    ],
    [
      'one that refused who called',
      messageOf(refusedByProxy(407, HOST, SIGNED)),
      [
        'refused.signIn',
        'proxy.at',
        'named.variable',
        'notTaken',
        'fix.checkUser',
        'named.variable',
      ],
    ],
    [
      'one nothing names',
      messageOf(refusedByProxy(407, HOST, undefined)),
      ['refused.signIn', 'proxy.unnamed', 'asks', 'fix.putUserThere'],
    ],
    [
      'one that lets no call to Salesforce through',
      messageOf(refusedByProxy(403, HOST, OF_THE_EDITOR)),
      ['refused.whole', 'proxy.at', 'named.setting', 'fix.allow'],
    ],
    [
      'one that does not reach Salesforce',
      messageOf(refusedByProxy(502, HOST, NO_ADDRESS)),
      ['refused.beyond', 'proxy.named', 'named.variable', 'fix.askWhetherItReaches'],
    ],
    [
      'one whose address no call can be made through',
      messageOf(proxyUnreadable(PROXY)),
      ['notCalled', 'proxy.at', 'named.variable', 'fix.writeCodes', 'named.variable'],
    ],
    [
      'one that hung up',
      messageOf(proxyHungUp(PROXY)),
      ['hungUp', 'proxy.at', 'named.variable', 'fix.checkAddress', 'named.variable'],
    ],
    [
      'one that hung up, its address one that cannot be said',
      messageOf(proxyHungUp(NO_ADDRESS)),
      ['hungUp', 'proxy.named', 'named.variable', 'fix.writeAddress', 'named.variable'],
    ],
    [
      'one that did not answer',
      messageOf(
        notReached(
          lost('ECONNREFUSED', 'connect ECONNREFUSED 192.0.2.7:8080'),
          URL_OF_THE_CALL,
          PROXY,
        ),
      ),
      ['noAnswer', 'proxy.at', 'named.variable', 'fix.checkAddress', 'named.variable'],
    ],
    [
      'an org nothing reached',
      messageOf(
        notReached(lost('ENOTFOUND', `getaddrinfo ENOTFOUND ${HOST}`), URL_OF_THE_CALL, undefined),
      ),
      ['notReached', 'fix.checkNetwork'],
    ],
    [
      'a connection lost before the call was sent',
      messageOf(neverLeft(lost('ECONNRESET', 'socket hang up'), URL_OF_THE_CALL, undefined)),
      ['neverSent', 'fix.checkNetwork'],
    ],
    [
      'an org nothing reached, by the name its user gave it',
      messageOf(
        notReached(
          lost('ENOTFOUND', `getaddrinfo ENOTFOUND ${HOST}`),
          URL_OF_THE_CALL,
          undefined,
          NAMED,
        ),
      ),
      ['notReached', 'fix.checkNetwork'],
    ],
    [
      'one a proxy lost',
      messageOf(neverLeft(lost('ECONNRESET', 'socket hang up'), URL_OF_THE_CALL, PROXY)),
      ['neverSent', 'fix.askWhyItCloses', 'fix.theProxyAt', 'named.variable'],
    ],
    [
      'one a proxy lost, its address one that cannot be said',
      messageOf(neverLeft(lost('ECONNRESET', 'socket hang up'), URL_OF_THE_CALL, NO_ADDRESS)),
      ['neverSent', 'fix.askWhyItCloses', 'fix.theProxy', 'named.variable'],
    ],
  ])('says of %s what happened and what to do about it', (_, message, keys) => {
    const said = runNoteWords(message);
    expect(keysIn(said?.words)).toEqual(keys);
    expect(said?.before).toBe(message.startsWith('PROXY_REFUSED: ') ? 'PROXY_REFUSED: ' : '');
  });

  it.each([
    ['CERTIFICATE_NOT_TRUSTED', 'SELF_SIGNED_CERT_IN_CHAIN', 'errors.certificateNotTrusted'],
    ['CERTIFICATE_EXPIRED', 'CERT_HAS_EXPIRED', 'errors.certificateExpired'],
    ['CERTIFICATE_WRONG_NAME', 'ERR_TLS_CERT_ALTNAME_INVALID', 'errors.certificateWrongName'],
    ['TLS_FAILED', 'EPROTO', 'errors.tlsFailed'],
  ] as const)(
    'says of a connection not opened for %s what the page says of its code',
    (code, system, words) => {
      const { message, said, fix } = tlsNotOpened({ code, system }, NAMED);
      const read = runNoteWords(message);
      expect(read).toEqual({
        before: `${code}: `,
        words: [
          { key: `${words}.named`, params: { org: NAMED, why: system } },
          { key: `${words}.action`, params: {} },
        ],
        after: '',
      });
      // As the connection that failed says it, the org before.
      expect(
        keysIn(runNoteWords(`${code}: "${NAMED}" was not reached. ${said} ${fix}`)?.words),
      ).toEqual(['session.notReached', `${words}.named`, `${words}.action`]);
    },
  );

  it('says of a proxy called with https:// that does not speak TLS what to write', () => {
    const secured = namedProxy('HTTPS_PROXY', 'https://proxy.example.test:8443');
    const { message } = tlsNotOpened({ code: 'TLS_FAILED', system: 'EPROTO' }, HOST, secured);
    const read = runNoteWords(message);
    expect(read?.before).toBe('PROXY_NOT_TLS: ');
    expect(keysIn(read?.words)).toEqual([
      'notTls',
      'proxy.at',
      'named.variable',
      'fix.writeHttp',
      'named.variable',
    ]);
  });

  it('says of a session refused in use that it ended, and what renews it', () => {
    const ended = sessionEndedWords({
      org: 'org-1',
      alias: NAMED,
      renewal: sessionRenewalWords(NAMED, 'Sandbox', 'panel'),
    });
    const named = { key: 'errors.orgAuthExpired.named', params: { org: NAMED } };
    const action = { key: 'errors.orgAuthExpired.action', params: {} };
    expect(runNoteWords(`Contact was not described. ${ended}`)).toEqual({
      before: 'Contact was not described. ',
      words: [named, action],
      after: '',
    });
    expect(runNoteWords(`${ended} (cause: Session expired or invalid)`)?.words).toEqual([
      named,
      action,
      { key: 'runNotes.connection.session.cause', params: { why: 'Session expired or invalid' } },
    ]);
  });

  it('says of a clone whose target went what took it, then what to do before it is taken up', () => {
    const stopped = (cause: unknown, loss: TargetLoss) => {
      const [lost, ...then] =
        runNoteWords(messageOf(new ForgeTargetLostError(cause, loss)))?.words ?? [];
      return { why: String(lost?.params.why), keys: keysIn(lost && [lost, ...then]) };
    };
    const refused = tlsNotOpened(
      { code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' },
      NAMED,
    );
    const certificate = stopped(refused, 'unreached');
    expect(certificate.keys).toEqual(['target.lost', 'target.doThatFirst', 'target.thenResume']);
    expect(certificate.why).toBe(refused.message);

    const ended = new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-1', 'It has expired.');
    expect(stopped(ended, 'session').keys).toEqual(['target.lost', 'target.session']);
    expect(stopped(new Error('socket hang up'), 'unreached').keys).toEqual([
      'target.lost',
      'target.unreached',
    ]);
    expect(stopped(new Error('REQUEST_LIMIT_EXCEEDED: no more'), 'requests').keys).toEqual([
      'target.lost',
      'target.requests',
    ]);
    const gone = new OrgConnectionError('SCRATCH_ORG_EXPIRED', 'org-1', 'It expired.');
    expect(stopped(gone, 'unreached').keys).toEqual(['target.lost', 'target.goneForGood']);
  });

  it.each<[what: string, message: string, keys: string[]]>([
    ['a page of Salesforce', refusedWithoutAnAnswer(503, '<html>'), ['page', 'downOrAPage']],
    ['nothing in the answer', refusedWithoutAnAnswer(503, ''), ['nothing', 'down']],
    ['an address with no org', refusedWithoutAnAnswer(404, ''), ['nothing', 'checkTheOrg']],
    ['a page of someone else', refusedWithoutAnAnswer(403, '<html>'), ['page', 'readThePage']],
    ['a refusal with no words', refusedWithoutAnAnswer(400, ''), ['nothing']],
  ])('says of %s what came with the status', (_, message, keys) => {
    expect(keysIn(runNoteWords(message)?.words)).toEqual(keys.map((key) => `answer.${key}`));
  });

  it('names the org a call never reached as its user does', () => {
    const [words] =
      runNoteWords(
        messageOf(
          neverLeft(lost('ECONNRESET', 'socket hang up'), URL_OF_THE_CALL, undefined, NAMED),
        ),
      )?.words ?? [];
    expect(words).toEqual({ key: 'runNotes.connection.neverSent', params: { org: NAMED } });
  });

  it('says of a call sent again after its answer was lost what each send came to', async () => {
    const thrown = [
      lost('ECONNRESET', 'socket hang up'),
      neverLeft(lost('ECONNRESET', 'socket hang up'), URL_OF_THE_CALL, undefined),
    ];
    const err = await sendUntilAnswered(
      () => Promise.reject(thrown.length > 1 ? thrown.shift() : thrown[0]),
      { sameTwice: true, wait: () => Promise.resolve() },
    ).catch((broke: unknown) => broke);
    const [words] = runNoteWords(messageOf(err))?.words ?? [];
    expect(words.key).toBe('runNotes.connection.sentAgain');
    expect(keysIn(runNoteWords(String(words.params.again))?.words)).toEqual([
      'neverSent',
      'fix.checkNetwork',
    ]);
  });
});
