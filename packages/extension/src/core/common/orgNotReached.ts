/**
 * A call that never reached the org, said in one sentence for whoever reads
 * it — a command line, its `--json`, the MCP server, the panel — with what to
 * do about it: the proxy of the machine refused it or did not answer, or the
 * network has no way to the org.
 *
 * A company proxy that refuses answers a page of its own, which jsforce gives
 * as Salesforce's: the page was printed, and the reader sent to deal with
 * what "sf or the org said" when neither had spoken. A network that is down
 * was said in Node's words, with the whole address of the call.
 *
 * Made where the calls go out (`core/connection/whoAnswered.ts`), so that
 * every reader of the error finds the sentence in its message. It loads
 * nothing but Node's own, as every script loads it to start
 * (`cli/jsonFailure.ts`).
 */

import type { ConnectionFacts } from '@sandforge/shared';
import { statusWords } from './webPage.js';

/** The code of a call a proxy refused, as `--json` and the panel name it. */
export const PROXY_REFUSED = 'PROXY_REFUSED';

/**
 * The codes of a call something on the way refused, for a reason that stays:
 * a proxy, or the certificate of what answered (`tlsNotOpened.ts`). The
 * message starts with it, for whatever reads the text alone.
 */
export type RefusedOnTheWay =
  | typeof PROXY_REFUSED
  | 'CERTIFICATE_NOT_TRUSTED'
  | 'CERTIFICATE_EXPIRED'
  | 'CERTIFICATE_WRONG_NAME'
  | 'TLS_FAILED'
  | 'PROXY_NOT_TLS';

/** The same codes and those of a call nothing answered, by which the panel words each failure. */
export type NotReachedCode =
  | RefusedOnTheWay
  | 'ORG_NOT_REACHED'
  | 'PROXY_NOT_REACHED'
  | 'PROXY_ADDRESS_UNREADABLE';

/** The proxy a call goes through, as it can be said: never the user nor the password of its address. */
export interface NamedProxy {
  /** What names it: `HTTPS_PROXY`, or a setting of the editor. */
  namedBy: string;
  /** The same as every language writes it, where `namedBy` is a phrase: `http.proxy`. */
  setting?: string;
  /** Its address without a user or a password; absent when it cannot be told from them. */
  address?: string;
  /** Whether a user is in its address. */
  signsIn: boolean;
  /**
   * Whether its user or its password holds a special character written as it
   * is, for which no call through it can be made: what reads the address ends
   * it at that character, and takes the user for the host, or refuses it.
   */
  unreadable?: true;
}

/** The hosts of Salesforce a proxy has to let through, as its rules are written. */
const SALESFORCE_HOSTS = '*.salesforce.com';

/** `the proxy HTTPS_PROXY names, http://proxy.example:8080,`, to be followed by what it did. */
function proxyWords(proxy: NamedProxy | undefined): string {
  if (proxy === undefined) return 'The proxy this machine goes through';
  const address = proxy.address === undefined ? '' : `, ${proxy.address},`;
  return `The proxy ${proxy.namedBy} names${address}`;
}

/** The proxy as a page puts it in a sentence of its own: `http://proxy.example:8080 (HTTPS_PROXY)`. */
export function proxyFact(proxy: NamedProxy | undefined): Pick<ConnectionFacts, 'proxy'> {
  if (proxy === undefined) return {};
  const name = proxy.setting ?? proxy.namedBy;
  return { proxy: proxy.address === undefined ? name : `${proxy.address} (${name})` };
}

/** What a page says a call that never reached the org by, in the reader's language. */
export interface NotReachedWords {
  code: NotReachedCode;
  facts: ConnectionFacts;
}

/** A call that never reached the org: what happened, and what to do about it. */
export class OrgNotReachedError extends Error {
  /** The system's code (`ENOTFOUND`), which tells every reader the network failed. */
  readonly code?: string;
  /** The code its message starts with, of a refusal that stays: the call does not go again. */
  readonly refusedAs?: RefusedOnTheWay;
  /** What a page words it by. */
  readonly words?: NotReachedWords;

  /**
   * @param said - What happened, in one sentence.
   * @param fix - What to do about it, in sentences.
   * @param options.code - The system's code of the failure.
   * @param options.refusedAs - The code of a refusal that stays, its message starting with it.
   * @param options.words - What a page words it by.
   */
  constructor(
    readonly said: string,
    readonly fix: string,
    options: { code?: string; refusedAs?: RefusedOnTheWay; words?: NotReachedWords } = {},
  ) {
    super(`${options.refusedAs === undefined ? '' : `${options.refusedAs}: `}${said} ${fix}`);
    this.name = 'OrgNotReachedError';
    if (options.code !== undefined) this.code = options.code;
    if (options.refusedAs !== undefined) this.refusedAs = options.refusedAs;
    if (options.words !== undefined) this.words = options.words;
    // A refusal, not a fault: a script that prints the stack of an error
    // would bury what to do under its frames.
    this.stack = this.message;
  }
}

/** A call the proxy refused: the org never had it. */
export class ProxyRefusedError extends OrgNotReachedError {
  /** Where jsforce puts the code of a refusal, and every reader of one looks for it. */
  readonly errorCode = PROXY_REFUSED;

  constructor(
    said: string,
    fix: string,
    /** What the proxy answered; not `statusCode`, which is read as the org's. */
    readonly status: number,
    facts: ConnectionFacts = {},
  ) {
    super(said, fix, {
      refusedAs: PROXY_REFUSED,
      words: { code: PROXY_REFUSED, facts: { ...facts, status } },
    });
    this.name = 'ProxyRefusedError';
  }
}

/** `err`, one more sentence said after what happened. */
export function alsoSaying(err: OrgNotReachedError, sentence: string): OrgNotReachedError {
  const said = `${err.said} ${sentence}`;
  return err instanceof ProxyRefusedError
    ? new ProxyRefusedError(said, err.fix, err.status, err.words?.facts)
    : new OrgNotReachedError(said, err.fix, err);
}

/** What to do about a proxy that asks who calls, by whether its address says it already. */
function signInFix(proxy: NamedProxy | undefined): string {
  const where = proxy?.namedBy ?? 'the address of that proxy';
  const asCode = 'each special character as its %XX code';
  return proxy?.signsIn === true
    ? `Check the user and the password in ${where}, ${asCode}, or name a proxy there that takes ` +
        'this machine without them. Then try again.'
    : `Put the user and the password it asks for in ${where}, before its host ` +
        `(http://<user>:<password>@<host>:<port>, ${asCode}), or name a proxy there that takes ` +
        'this machine without them. Then try again.';
}

/**
 * The error of a call the proxy answered in the place of the org: what it
 * answered, and what to do about it.
 *
 * @param host - The host the call was for.
 * @param proxy - The proxy, when something names it.
 */
export function refusedByProxy(
  status: number,
  host: string,
  proxy: NamedProxy | undefined,
): ProxyRefusedError {
  const who = proxyWords(proxy);
  const facts = { org: host, ...proxyFact(proxy) };
  if (status === 407) {
    const asks =
      proxy?.signsIn === true
        ? 'did not take the user and the password it was given'
        : 'asks for a user and a password';
    return new ProxyRefusedError(
      `${who} refused the call to ${host}: it ${asks} (${statusWords(status)}).`,
      signInFix(proxy),
      status,
      facts,
    );
  }
  if (status >= 500) {
    return new ProxyRefusedError(
      `${who} could not reach ${host} (${statusWords(status)}).`,
      `Try again in a moment. If it says so again, ask whoever runs that proxy whether it ` +
        `reaches ${SALESFORCE_HOSTS} on port 443.`,
      status,
      facts,
    );
  }
  return new ProxyRefusedError(
    `${who} refused the call to ${host} (${statusWords(status)}).`,
    `Ask whoever runs that proxy to allow ${SALESFORCE_HOSTS} on port 443, ${host} among them. ` +
      'Then try again.',
    status,
    facts,
  );
}

/** The system codes of a call that found no way to its host. */
const NO_WAY: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'EHOSTDOWN',
]);

/** What Node says of a connection never made: a name not found, a connection refused or never answered. */
const NEVER_CONNECTED = /^(?:getaddrinfo|connect) (E[A-Z_]+)(?: (\S+))?/;

/** What the agent of a proxy says of one that hung up before it said yes or no. */
export const PROXY_HUNG_UP_WORDS = 'Proxy connection ended before receiving CONNECT response';
const PROXY_HUNG_UP = /^Proxy connection ended before receiving CONNECT/;

/** What the agent of VS Code says of any failure to get a call through its proxy, before the call is sent. */
export const NO_WAY_THROUGH_WORDS = 'Failed to establish a socket connection to proxies';

/**
 * Whether the connection that failed was the one to the proxy: a name looked
 * up that is not the org's, or a port that is not the org's. Node says no
 * more, and with none of the two it was the proxy's, the first one made.
 */
function wasTheProxys(reason: string, target: URL): boolean {
  const asked = /(\S+)$/.exec(reason)?.[1] ?? '';
  if (reason.startsWith('getaddrinfo'))
    return asked.toLowerCase() !== target.hostname.toLowerCase();
  const port = /:(\d+)$/.exec(asked)?.[1];
  return port === undefined || port !== (target.port || '443');
}

/** What to do about a host nothing reached, no proxy being to blame. */
export const CHECK_NETWORK =
  'Check the network of this machine, then try again. Where it goes out through a proxy, ' +
  'HTTPS_PROXY names it.';

/** What to do about a proxy that gave no answer at all. */
function noAnswerFix(proxy: NamedProxy): string {
  // An address that cannot be said is most often one with no scheme, whose port is read as the host.
  const check =
    proxy.address === undefined
      ? 'Write its address as http://<host>:<port>'
      : 'Check that address';
  return `${check}, or empty ${proxy.namedBy} where this machine needs no proxy. Then try again.`;
}

/**
 * The error of a call not made, its proxy's address being one nothing can
 * read ({@link NamedProxy.unreadable}). Which character it is stays unsaid: it
 * is one of the password's.
 */
export function proxyUnreadable(proxy: NamedProxy): OrgNotReachedError {
  return new OrgNotReachedError(
    `${proxyWords(proxy)} was not called: the user or the password in its address holds a ` +
      'special character written as it is, and the address cannot be read.',
    `Write each one as its %XX code in ${proxy.namedBy}: %23 for #, %2F for /, %3F for ?, ` +
      '%5C for \\, %25 for %. Then try again.',
    {
      code: 'ECONNREFUSED',
      words: { code: 'PROXY_ADDRESS_UNREADABLE', facts: proxyFact(proxy) },
    },
  );
}

/**
 * What Node says of a proxy that did not answer, whole when all it names is
 * the address already said, and its code alone otherwise: the name it looked
 * up, or the port, is then a piece of what stands before the host.
 */
function whyNoAnswer(reason: string, code: unknown, proxy: NamedProxy): string {
  const [, system, name] = NEVER_CONNECTED.exec(reason) ?? [];
  const address = proxy.address ?? '';
  const [, host, port] = /:\/\/(.+?)(?::(\d+))?$/.exec(address) ?? [];
  if (name === undefined || host === undefined) return String(system ?? code);
  const known = reason.startsWith('getaddrinfo')
    ? name.toLowerCase() === host.toLowerCase()
    : name.endsWith(`:${port ?? (address.startsWith('https:') ? '443' : '80')}`);
  return known ? reason : String(system);
}

/** What a page says of a proxy that did not answer, by the system's word for it. */
const proxySilent = (proxy: NamedProxy, why: string): NotReachedWords => ({
  code: 'PROXY_NOT_REACHED',
  facts: { ...proxyFact(proxy), why },
});

/** What is said of a proxy that hung up before it said yes or no. */
const HUNG_UP_WORDS = ' hung up without an answer.';

/** The error of a call whose proxy hung up before it said yes or no: it was never sent. */
export function proxyHungUp(proxy: NamedProxy): OrgNotReachedError {
  return new OrgNotReachedError(`${proxyWords(proxy)}${HUNG_UP_WORDS}`, noAnswerFix(proxy), {
    code: 'ECONNREFUSED',
    words: proxySilent(proxy, 'ECONNREFUSED'),
  });
}

/** What a page says of an org nothing reached, by the system's word for it. */
export const orgSilent = (org: string, why: string): NotReachedWords => ({
  code: 'ORG_NOT_REACHED',
  facts: { org, why },
});

/**
 * The error of a call that failed before it was sent, reworded; nothing for
 * any other failure, one that broke once the call was out among them: whether
 * the org had it is said by the run that made it.
 *
 * @param err - What jsforce threw, its reason after "failed, reason: ".
 * @param url - The address of the call.
 * @param proxy - The proxy the call goes through, when it goes through one.
 * @param org - What the org is called: named in the place of its host.
 */
export function notReached(
  err: unknown,
  url: string,
  proxy: NamedProxy | undefined,
  org?: string,
): OrgNotReachedError | undefined {
  if (!(err instanceof Error)) return undefined;
  const { code } = err as { code?: unknown };
  const reason = (/ failed, reason:\s*([\s\S]*)$/.exec(err.message)?.[1] ?? err.message).trim();
  const known = typeof code === 'string' && NO_WAY.has(code);
  const why = reason === '' ? String(code) : reason;
  if (!NEVER_CONNECTED.test(reason) && !PROXY_HUNG_UP.test(reason) && !(known && reason === '')) {
    return undefined;
  }
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  // The error is not kept as the cause: its message quotes the whole address
  // of the call, a query's or an identity's, whose token no one is to read.
  const options = typeof code === 'string' ? { code } : {};
  const system = String(NEVER_CONNECTED.exec(reason)?.[1] ?? code);
  if (proxy !== undefined && PROXY_HUNG_UP.test(reason)) return proxyHungUp(proxy);
  if (proxy !== undefined && wasTheProxys(reason, target)) {
    return new OrgNotReachedError(
      `${proxyWords(proxy)} did not answer (${whyNoAnswer(reason, code, proxy)}).`,
      noAnswerFix(proxy),
      { ...options, words: proxySilent(proxy, system) },
    );
  }
  return new OrgNotReachedError(
    `${org ?? target.host} could not be reached (${org === undefined ? why : withoutHost(why, target)}).`,
    CHECK_NETWORK,
    { ...options, words: orgSilent(org ?? target.host, system) },
  );
}

/** The system codes of a connection the network broke, or could not make. */
const CONNECTION_LOST: ReadonlySet<string> = new Set([
  ...NO_WAY,
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
]);

/** What is said of a call whose connection was lost before anything of it went. */
export const NEVER_LEFT_WORDS = 'was lost before the call was sent';

/** Whether `message`, all that is left of an error, says that the network failed a call before it was sent. */
export function saysItNeverLeft(message: string): boolean {
  return [NEVER_LEFT_WORDS, HUNG_UP_WORDS, NO_WAY_THROUGH_WORDS].some((said) =>
    message.includes(said),
  );
}

/** What a call threw with nothing of it sent, for a reason that stays: see {@link neverLeft}. */
const nothingSent = new WeakSet<object>();

/**
 * The error of a call that failed with nothing of it sent: its connection was
 * still being made. Lost by the network, the call may go again, a creation as
 * well, and the error says so in place of Node's words, which are those of a
 * call the org may have had ("socket hang up"). Failed for a reason that
 * stays, the time the call was given among them, it keeps its own words and
 * is known by {@link sentNothing}.
 *
 * @param org - What the org is called: named in the place of its host.
 */
export function neverLeft(
  err: unknown,
  url: string,
  proxy: NamedProxy | undefined,
  org?: string,
): unknown {
  if (!(err instanceof Error)) return err;
  const { code } = err as { code?: unknown };
  if (typeof code !== 'string' || !CONNECTION_LOST.has(code)) {
    nothingSent.add(err);
    return err;
  }
  const address = proxy?.address === undefined ? '' : `, ${proxy.address}`;
  return new OrgNotReachedError(
    `The connection to ${org ?? new URL(url).host} ${NEVER_LEFT_WORDS}: the org never had it.`,
    proxy === undefined
      ? CHECK_NETWORK
      : 'Try again in a moment. If it says so again, ask whoever runs the proxy ' +
          `${proxy.namedBy} names${address}, why it closes connections to ${SALESFORCE_HOSTS}.`,
    { code, words: orgSilent(org ?? new URL(url).host, code) },
  );
}

/**
 * Whether `err` itself is of a call that failed with nothing of it sent, for a
 * reason that stays: a certificate refused among them, whose connection was
 * never opened.
 */
export function sentNothing(err: unknown): boolean {
  if (err instanceof OrgNotReachedError && err.refusedAs !== undefined) {
    return !(err instanceof ProxyRefusedError);
  }
  return err instanceof Error && nothingSent.has(err);
}

/** What the check of a session threw, the network having broken it: see {@link beforeItsCall}. */
const beforeTheCall = new WeakSet<object>();

/**
 * `err`, of a session the network kept from being checked: the call the
 * session was asked for was never made, though Node's words are those of one
 * the org may have had ("socket hang up").
 */
export function beforeItsCall<E extends Error>(err: E): E {
  beforeTheCall.add(err);
  return err;
}

/** Whether `err` itself is of a call never made, its session not having been checked: it may go again. */
export function neverMade(err: unknown): boolean {
  return err instanceof Error && beforeTheCall.has(err);
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` less the host of `target` and its port, which Node ends a failed lookup on. */
function withoutHost(text: string, target: URL): string {
  return text.replace(new RegExp(`\\s*${escaped(target.hostname)}(?::\\d+)?`, 'gi'), '');
}

/**
 * Have the error of a call that broke once it was out name its org, and not
 * the address of the call: node-fetch quotes it whole ("request to
 * https://… failed, reason: socket hang up"), the host of the org and, in a
 * query, what was searched for, which a page showed and a screenshot kept.
 * Its class, its code and what else it holds stay.
 *
 * @param err - What the call threw, changed in place.
 * @param url - The address of the call.
 * @param org - What the org is called; "the org" when nothing names it.
 */
export function withoutTheAddress(err: Error, url: string, org = 'the org'): Error {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return err;
  }
  // Up to the space, or to the colon that ends the address in a sentence.
  const address = new RegExp(`https?://${escaped(target.host)}\\S*?(?=[:.,;]?(?:\\s|$))`, 'gi');
  const named = (text: string): string =>
    withoutHost(
      text.replace(address, () => org),
      target,
    );
  // The stack first: Node may write it from the message as it is read.
  if (err.stack !== undefined) err.stack = named(err.stack);
  err.message = named(err.message);
  return err;
}

/** What a message made of a refusal on the way starts it with, whatever is said before. */
const REFUSAL_IN_WORDS =
  /\b(PROXY_REFUSED|CERTIFICATE_(?:NOT_TRUSTED|EXPIRED|WRONG_NAME)|TLS_FAILED|PROXY_NOT_TLS): (?=\S)/;

/**
 * `line` less the code of the refusal on the way it says, with that code;
 * nothing for a line that says none.
 */
export function refusedOnTheWayIn(
  line: string,
): { code: RefusedOnTheWay; message: string } | undefined {
  const code = REFUSAL_IN_WORDS.exec(line)?.[1] as RefusedOnTheWay | undefined;
  if (code === undefined) return undefined;
  // Each time it is said: two calls refused alike are two sentences.
  return { code, message: line.replace(new RegExp(REFUSAL_IN_WORDS, 'g'), '') };
}

/** The code of the refusal on the way `err` is of: the error, one made of it, or its message. */
export function refusedOnTheWayOf(err: unknown): RefusedOnTheWay | undefined {
  const refused = orgNotReachedOf(err)?.refusedAs;
  if (refused !== undefined) return refused;
  const said = typeof err === 'string' ? err : (err as { message?: unknown } | null)?.message;
  return typeof said === 'string' ? refusedOnTheWayIn(said)?.code : undefined;
}

/** The error `err` is, or was made of, when the call never reached the org. */
export function orgNotReachedOf(err: unknown): OrgNotReachedError | undefined {
  if (err instanceof OrgNotReachedError) return err;
  const cause = err instanceof Error ? err.cause : undefined;
  return cause instanceof OrgNotReachedError ? cause : undefined;
}

/**
 * Whether what a proxy refused a call for may be over a moment later: it did
 * not reach the org (502, 504), was not available (503), or was asked too often
 * (429). One that asks who calls, or does not let the call through, says it
 * again however often it is asked.
 */
export function mayLetItThroughLater(status: number): boolean {
  return status === 429 || status >= 500;
}

/** What a message made of a refusal keeps of it: its code, then the status in the first brackets. */
const REFUSED_IN_WORDS = /\bPROXY_REFUSED: .*?\(HTTP (\d{3})\b/;

/**
 * The HTTP status a proxy refused the call `err` is of with: the error, one
 * made of it, or its message; nothing for any other failure.
 */
export function proxyRefusalOf(err: unknown): number | undefined {
  const refused = orgNotReachedOf(err);
  if (refused instanceof ProxyRefusedError) return refused.status;
  const said = typeof err === 'string' ? err : (err as { message?: unknown } | null)?.message;
  const status = typeof said === 'string' ? REFUSED_IN_WORDS.exec(said)?.[1] : undefined;
  return status === undefined ? undefined : Number(status);
}
