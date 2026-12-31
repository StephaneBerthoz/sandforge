/**
 * Who answered a call of a connection: Salesforce, or a proxy in its place.
 *
 * A proxy opens a tunnel to the org for each call, or refuses it. jsforce's
 * agent hands the answer that refuses it to the call as if the org had sent
 * it: a company proxy that said 407, 403 or 502 was read as Salesforce, its
 * page printed, and a page longer than the first packet left the call waiting
 * for the rest of it, for ever. An org answers over TLS alone, so that an
 * answer to an `https:` call that came in the clear is the proxy's, whatever
 * its status and its page: a page Salesforce sends itself is never taken for
 * one. Node says which connection an answer came on (its
 * `http.client.response.finish` channel), whichever agent made it, VS Code's
 * included.
 *
 * Every call of jsforce goes through the connection's transport, whatever the
 * API: what it says there, once, every reader of the error is told.
 *
 * What answers over TLS under a certificate this machine does not take is told
 * here as well, in words of its own (`tlsNotOpened.ts`).
 *
 * A call whose connection closes before its answer came whole settles here
 * too: neither jsforce nor its agent does it. The agent of a proxy waits for
 * ever for the answer of one that hung up, and jsforce for the end of an
 * answer cut short: the run that made the call waited with it, and the timer
 * jsforce sets on each call kept a command from ending for half an hour.
 *
 * A query the org refuses comes back quoted, its filter among it: what it
 * compares with is hidden here (`filterWords.ts`).
 *
 * An update or a delete that broke so goes again, and so does any call lost
 * before it was sent (`sentAgain.ts`). Emails that name their task go in all
 * together or not at all (`emailsTogether.ts`).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import type { Connection } from 'jsforce';
import {
  neverLeft,
  notReached,
  PROXY_HUNG_UP_WORDS,
  proxyUnreadable,
  refusedByProxy,
  withoutTheAddress,
  type NamedProxy,
  type OrgNotReachedError,
  type ProxyRefusedError,
} from '../common/orgNotReached.js';
import { refusalWithoutFilterValues } from '@sandforge/shared';
import { tlsNotOpened, tlsRefusalOf } from '../common/tlsNotOpened.js';
import { holdsWebPage, refusedWithoutAnAnswer } from '../common/webPage.js';
import { sayingWhatItsAgentMet, type CallThroughAnAgent } from './editorsAgent.js';
import { goesTogether, takenTogether } from './emailsTogether.js';
import { holdsNoEarlierAnswer, onceItLeaves, type CallMade } from './freshConnection.js';
import { goesAgainUnsent, goesTwice, sendingAgain } from './sentAgain.js';

type Transport = Connection['_transport'];
type Answer = Awaited<ReturnType<Transport['httpRequest']>>;

/** What is read of an answer, as Node gives it from its headers on. */
interface Incoming {
  readonly socket: Socket;
  /** Whether it came whole. */
  readonly complete: boolean;
  readonly closed: boolean;
  once(event: 'close', listener: () => void): unknown;
}

/** A call under way. */
interface Call {
  /** Whether the last answer it was given came in the clear. */
  inTheClear: boolean;
  /** That answer, from its headers on; jsforce asks some calls again, and reads the last. */
  answer?: Incoming;
  /** Whether it went over a connection, at any of its sends; absent when Node does not say what it opens. */
  left?: boolean;
}

/** The call each answer is for, kept by Node from where the call was sent. */
const calls = new AsyncLocalStorage<Call>();

/** Whether the answers are heard: from the first connection made, once for the process. */
let hearing = false;

/**
 * Fail the connection to a proxy that ends while its agent still waits for it
 * to say yes or no, as later versions of the agent do: this one goes on
 * waiting. The agent alone reads the connection until then; the call over it
 * reads it later, and sees its end by itself. VS Code's hears that end before
 * this does, and no longer listens for an error, which nobody would catch.
 */
function failOnceHungUp(socket: Socket): void {
  socket.once('end', () => {
    if (socket.listenerCount('readable') === 0) return;
    socket.once('error', () => undefined);
    // The code of a connection never made: the org had nothing of the call.
    socket.destroy(Object.assign(new Error(PROXY_HUNG_UP_WORDS), { code: 'ECONNREFUSED' }));
  });
}

/** The error of a call the org answered, its connection lost before the end of the answer. */
function answerCut(url: string): Error {
  return Object.assign(
    new Error(`The connection to ${new URL(url).host} was cut before the end of the answer.`),
    { code: 'ECONNRESET' },
  );
}

/** Note, on the call it is for, which connection each answer comes on. */
function hearAnswers(): void {
  if (hearing) return;
  hearing = true;
  subscribe('net.client.socket', (message) => {
    const call = calls.getStore();
    if (call === undefined) return;
    const { socket } = message as { socket: Socket };
    const { answer: before } = call;
    failOnceHungUp(socket);
    holdsNoEarlierAnswer(socket, () => call.answer !== before);
  });
  subscribe('http.client.request.created', (message) => {
    const call = calls.getStore();
    if (call === undefined) return;
    call.left ??= false;
    const { request } = message as { request: CallMade & CallThroughAnAgent };
    sayingWhatItsAgentMet(request);
    onceItLeaves(request, () => {
      call.left = true;
    });
  });
  subscribe('http.client.response.finish', (message) => {
    const call = calls.getStore();
    if (call === undefined) return;
    const { response } = message as { response: Incoming };
    call.answer = response;
    call.inTheClear = (response.socket as Partial<TLSSocket>).encrypted !== true;
  });
}

/** The types the API answers its data in: JSON, or XML for the Metadata, SOAP and older Bulk APIs. */
const DATA_TYPE = /^(?:application|text)\/(?!xhtml)(?:[\w.-]+\+)?(?:json|xml)\b/i;

/** A web page from its first word, whatever type it was sent under. */
const STARTS_AS_A_PAGE = /^\s*<(?:!doctype\s+html|html)\b/i;

/**
 * Whether what came with a refusal is a web page. The API quotes the values
 * it refuses, a rich text or the HTML of an email among them: its errors are
 * left whole, since a run reads which record was refused, and why, in them.
 */
function isWebPage(type: string, body: string): boolean {
  if (STARTS_AS_A_PAGE.test(body)) return true;
  if (DATA_TYPE.test(type)) return false;
  return /^text\/html\b/i.test(type) || holdsWebPage(body);
}

/**
 * `answer`, when it refuses the call: its web page or its silence replaced by
 * the sentence that says it, and the values of the query it quotes hidden, a
 * filter naming people there as often as not. What reads the error, a log, a
 * run's file or a report, never has them.
 */
function saidInWords(answer: Answer): Answer {
  const { statusCode, headers, body } = answer;
  if (statusCode < 400) return answer;
  if (body.trim() !== '' && !isWebPage(String(headers?.['content-type'] ?? ''), body)) {
    const said = refusalWithoutFilterValues(body);
    return said === body ? answer : { ...answer, body: said };
  }
  return {
    ...answer,
    headers: { ...headers, 'content-type': 'text/plain' },
    body: refusedWithoutAnAnswer(statusCode, body),
  };
}

/**
 * Have each call of `conn` that a proxy refuses, that finds no way to its
 * host, or whose certificate is refused, fail on an error that says so and
 * what to do, and each web page it is refused with come as one sentence, and
 * each update or delete the network breaks go again. What breaks once the call
 * is out names the org, and not the address of the call. A connection with no
 * transport, a test's, is left as it is.
 *
 * @param proxyOf - The proxy the calls to an address go through, when something names one.
 * @param org - What the org is called where the error is read: its alias.
 */
export function sayingWhoAnswered<C extends object>(
  conn: C,
  proxyOf: (url: string) => NamedProxy | undefined,
  org?: string,
): C {
  const transport = (conn as Partial<Connection>)._transport;
  if (typeof transport?.httpRequest !== 'function') return conn;
  hearAnswers();
  const carry = transport.httpRequest.bind(transport);
  const once: Transport['httpRequest'] = (request, options) => {
    const { url } = request;
    const proxy = proxyOf(url);
    const call: Call = { inTheClear: false };
    const answer = calls.run(call, () => carry(request, options));
    const refusal = (status: number): ProxyRefusedError | undefined =>
      // No server but a proxy says 407, over TLS or not.
      status === 407 || (status >= 300 && call.inTheClear && /^https:/i.test(url))
        ? refusedByProxy(status, new URL(url).host, proxy)
        : undefined;
    // A certificate is read before anything is sent. What breaks TLS later may
    // have had the call out: it is said as the network's.
    const notOpened = (err: unknown, left: boolean | undefined): OrgNotReachedError | undefined => {
      const refused = tlsRefusalOf(err);
      if (refused === undefined || (refused.code === 'TLS_FAILED' && left !== false)) {
        return undefined;
      }
      return tlsNotOpened(refused, org ?? new URL(url).host, proxy);
    };
    const said = new Promise<Answer>((resolve, reject) => {
      // At its headers: the page of a refusal may never come whole.
      answer.stream().once('response', ({ statusCode }: { statusCode: number }) => {
        const refused = refusal(statusCode);
        if (refused !== undefined) reject(refused);
        // From there on jsforce reads it to an end it may never have. Said on
        // the stream, the cut would be a rejection of jsforce's own reading,
        // which nothing of its catches.
        const { answer: given } = call;
        const closed = (): void => {
          if (given?.complete === false) reject(answerCut(url));
        };
        if (given?.closed === true) closed();
        else given?.once('close', closed);
      });
      answer.then(
        (whole) => {
          resolve(saidInWords(whole));
        },
        (err: unknown) => {
          const unreached = notReached(err, url, proxy, org) ?? notOpened(err, call.left);
          if (unreached !== undefined) {
            reject(unreached);
            return;
          }
          const named = err instanceof Error ? withoutTheAddress(err, url, org) : err;
          reject(call.left === false ? neverLeft(named, url, proxy, org) : named);
        },
      );
    });
    return Object.assign(said, { stream: () => answer.stream() }) as ReturnType<
      Transport['httpRequest']
    >;
  };
  const { again, untilItLeaves, heard } = sendingAgain(once);
  transport.httpRequest = (request, options) => {
    const proxy = proxyOf(request.url);
    // Before the call: read as it is, the address sends it to the user as if
    // it were a host, or throws out of reach of whoever waits for the answer.
    if (proxy?.unreadable === true) throw proxyUnreadable(proxy);
    const send = goesTwice(request, options)
      ? again
      : goesAgainUnsent(request, options)
        ? untilItLeaves
        : undefined;
    // Read whole, its answer: no send of it is one to stream.
    const readWhole = (answer: Promise<Answer>) =>
      Object.assign(answer, { stream: () => new PassThrough() }) as ReturnType<
        Transport['httpRequest']
      >;
    const onItsOwn = (...call: Parameters<Transport['httpRequest']>) => {
      const given = once(...call);
      given.then(heard, () => undefined);
      return given;
    };
    if (goesTogether(request)) {
      return readWhole(takenTogether(send ?? onItsOwn, request, options));
    }
    return send ? readWhole(send(request, options)) : onItsOwn(request, options);
  };
  return conn;
}
