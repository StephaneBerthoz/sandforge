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
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { Connection } from 'jsforce';
import {
  notReached,
  proxyHungUp,
  proxyUnreadable,
  refusedByProxy,
  type NamedProxy,
  type ProxyRefusedError,
} from '../common/orgNotReached.js';
import { holdsWebPage, refusedWithoutAnAnswer } from '../common/webPage.js';

type Transport = Connection['_transport'];
type Answer = Awaited<ReturnType<Transport['httpRequest']>>;

/** A call under way. */
interface Call {
  /** Whether the last answer it was given came in the clear. */
  inTheClear: boolean;
  /** Told that a connection made for it was closed with nothing said and no error. */
  hungUp: () => void;
}

/** The call each answer is for, kept by Node from where the call was sent. */
const calls = new AsyncLocalStorage<Call>();

/** Whether the answers are heard: from the first connection made, once for the process. */
let hearing = false;

/**
 * Note, on the call it is for, which connection each answer comes on, and one
 * closed without a word: the agent waits for ever for what a proxy that hangs
 * up will say, and a script ended there with nothing said and exit code 0.
 */
function hearAnswers(): void {
  if (hearing) return;
  hearing = true;
  subscribe('net.client.socket', (message) => {
    const call = calls.getStore();
    if (call === undefined) return;
    const { socket } = message as { socket: Socket };
    socket.once('close', (failed: boolean) => {
      if (!failed && socket.bytesRead === 0) call.hungUp();
    });
  });
  subscribe('http.client.response.finish', (message) => {
    const call = calls.getStore();
    if (call === undefined) return;
    const { response } = message as { response: { socket: Partial<TLSSocket> } };
    call.inTheClear = response.socket.encrypted !== true;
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

/** `answer`, its web page or its silence replaced by the sentence that says it, when it refuses the call. */
function saidInWords(answer: Answer): Answer {
  const { statusCode, headers, body } = answer;
  if (statusCode < 400) return answer;
  if (body.trim() !== '' && !isWebPage(String(headers?.['content-type'] ?? ''), body)) {
    return answer;
  }
  return {
    ...answer,
    headers: { ...headers, 'content-type': 'text/plain' },
    body: refusedWithoutAnAnswer(statusCode, body),
  };
}

/**
 * Have each call of `conn` that a proxy refuses, or that finds no way to its
 * host, fail on an error that says so and what to do, and each web page it is
 * refused with come as one sentence. A connection with no transport, a
 * test's, is left as it is.
 *
 * @param proxyOf - The proxy the calls to an address go through, when something names one.
 */
export function sayingWhoAnswered<C extends object>(
  conn: C,
  proxyOf: (url: string) => NamedProxy | undefined,
): C {
  const transport = (conn as Partial<Connection>)._transport;
  if (typeof transport?.httpRequest !== 'function') return conn;
  hearAnswers();
  const carry = transport.httpRequest.bind(transport);
  transport.httpRequest = (request, options) => {
    const { url } = request;
    const proxy = proxyOf(url);
    // Before the call: read as it is, the address sends it to the user as if
    // it were a host, or throws out of reach of whoever waits for the answer.
    if (proxy?.unreadable === true) throw proxyUnreadable(proxy);
    const call: Call = { inTheClear: false, hungUp: () => undefined };
    const answer = calls.run(call, () => carry(request, options));
    const refusal = (status: number): ProxyRefusedError | undefined =>
      // No server but a proxy says 407, over TLS or not.
      status === 407 || (status >= 300 && call.inTheClear && /^https:/i.test(url))
        ? refusedByProxy(status, new URL(url).host, proxy)
        : undefined;
    const said = new Promise<Answer>((resolve, reject) => {
      if (proxy !== undefined) {
        call.hungUp = () => {
          reject(proxyHungUp(proxy));
        };
      }
      // At its headers: the page of a refusal may never come whole.
      answer.stream().once('response', ({ statusCode }: { statusCode: number }) => {
        const refused = refusal(statusCode);
        if (refused !== undefined) reject(refused);
      });
      answer.then(
        (whole) => {
          resolve(saidInWords(whole));
        },
        (err: unknown) => {
          reject(notReached(err, url, proxy) ?? (err as Error));
        },
      );
    });
    return Object.assign(said, { stream: () => answer.stream() }) as ReturnType<
      Transport['httpRequest']
    >;
  };
  return conn;
}
