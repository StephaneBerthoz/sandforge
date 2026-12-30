/**
 * The proxy a connection to an org goes through, as curl reads the
 * environment: one rule for the command lines (`cli/sfSession.ts`) and the
 * panel (`proxiedConnection.ts`). It imports nothing of jsforce, which the
 * extension loads off its activation path.
 *
 * `sf` does not read NO_PROXY: behind a local proxy, with the org's domain in
 * NO_PROXY (`salesforce.com` or `.salesforce.com`), sf 2.154.4 still sent its
 * own calls to the org through the proxy, where SandForge's went straight. A
 * proxy that refuses Salesforce fails sf's own read of the session (`sf org
 * display`) before SandForge sends a call, whatever NO_PROXY says.
 */

import type { NamedProxy } from '../common/orgNotReached.js';

/** A variable of the environment as curl reads it: the lowercase name first, then the uppercase one. */
function variableOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = (env[name.toLowerCase()] ?? env[name.toUpperCase()] ?? '').trim();
  return value === '' ? undefined : value;
}

/**
 * Whether NO_PROXY sends `target` past the proxy: `*`, or an entry that is
 * its host or a domain above it (`salesforce.com`, `.salesforce.com` and
 * `*.salesforce.com` alike take `acme.my.salesforce.com`), on any port or the
 * one the entry names.
 */
function bypassesProxy(target: URL, noProxy: string | undefined): boolean {
  if (noProxy === undefined) return false;
  const host = target.hostname.toLowerCase();
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  return noProxy
    .split(/[\s,]+/)
    .filter((entry) => entry !== '')
    .some((entry) => {
      if (entry === '*') return true;
      const [, name = '', entryPort] = /^(.*?)(?::(\d+))?$/.exec(entry.toLowerCase()) ?? [];
      if (entryPort !== undefined && entryPort !== port) return false;
      const domain = name.replace(/^\*?\.?/, '');
      return domain !== '' && (host === domain || host.endsWith(`.${domain}`));
    });
}

/**
 * The proxy a connection to `url` goes through, or nothing for a direct one:
 * HTTPS_PROXY for an https address, HTTP_PROXY otherwise and when HTTPS_PROXY
 * is not set, as jsforce reads them; none for a host NO_PROXY names.
 *
 * jsforce 3.10.14 reads HTTPS_PROXY and HTTP_PROXY itself as it loads
 * (`lib/transport.js`, its request defaults) and never NO_PROXY: with
 * Salesforce in NO_PROXY, every call of a connection built with no proxy of
 * its own still went to the proxy.
 */
export function proxyFor(url: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  const proxy =
    target.protocol === 'https:'
      ? (variableOf(env, 'https_proxy') ?? variableOf(env, 'http_proxy'))
      : variableOf(env, 'http_proxy');
  if (proxy === undefined) return undefined;
  return bypassesProxy(target, variableOf(env, 'no_proxy')) ? undefined : proxy;
}

/** The environment as `sf` reads its proxy from it: NO_PROXY unread. */
export function sfEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ['no_proxy', 'NO_PROXY']) delete env[name];
  return env;
}

/** Whether `sf` goes to `url` through a proxy SandForge's own calls go past, NO_PROXY naming its host. */
export function sfGoesAnotherWay(url: string): boolean {
  return proxyFor(url) !== proxyFor(url, sfEnvironment());
}

/** An address as a proxy's is written, less what comes before its last `@`: a host, and a port. */
const HOST_AND_PORT = /^((?:[\w-]+\.)*[\w-]+|\[[\da-f:.]+\])(?::(\d+))?\/?$/i;

/** What ends the part of an address its host is in, wherever it is written: `\` is read as `/`. */
const ENDS_THE_HOST = /[/?#\\]/;

/** Whether `text` holds a `%` that is no code of a character, which Node throws on. */
function holdsABareCode(text: string): boolean {
  try {
    decodeURIComponent(text);
    return false;
  } catch {
    return true;
  }
}

/** What stands before the last `@` of an address, its user and its password, less its scheme. */
function userOf(address: string): string {
  const rest = address.replace(/^[a-z][\w+.-]*:\/\//i, '');
  return rest.slice(0, Math.max(rest.lastIndexOf('@'), 0));
}

/**
 * `proxy` as the agent of jsforce is given it. One called over TLS goes in
 * parts, with the protocol it is to be offered: of its address alone, the
 * agent (`https-proxy-agent` 5.0.1) offers `http 1.1`, which is the name of
 * none, and a proxy that reads it refuses every call.
 */
export function asItsAgentTakes(proxy: string): string {
  // One nothing can read is left whole: no call is made through it, and what is wrong with it is said.
  if (!/^https:\/\//i.test(proxy) || !URL.canParse(proxy) || holdsABareCode(userOf(proxy))) {
    return proxy;
  }
  const { protocol, hostname, port, username, password } = new URL(proxy);
  const parts = {
    protocol,
    hostname: hostname.replace(/^\[|\]$/g, ''),
    port,
    ...(username === '' && password === ''
      ? {}
      : { auth: `${decodeURIComponent(username)}:${decodeURIComponent(password)}` }),
    ALPNProtocols: ['http/1.1'],
  };
  // Typed as its address alone, and handed on as it is to an agent that takes either.
  return parts as unknown as string;
}

/**
 * The proxy at `address`, named by `namedBy`, as it can be said. Its user and
 * its password are all that stands before the last `@`, a password written
 * with a `/`, a `#` or an `@` of its own among them; an address that reads as
 * none after it is not said at all.
 */
export function namedProxy(namedBy: string, address: string): NamedProxy {
  const [, scheme, rest = ''] = /^([a-z][\w+.-]*:\/\/)?(.*)$/is.exec(address) ?? [];
  const at = rest.lastIndexOf('@');
  const [, host, port] = HOST_AND_PORT.exec(rest.slice(at + 1)) ?? [];
  const user = userOf(address);
  return {
    namedBy,
    signsIn: at !== -1,
    ...(ENDS_THE_HOST.test(user) || holdsABareCode(user) ? { unreadable: true as const } : {}),
    ...(scheme === undefined || host === undefined
      ? {}
      : { address: `${scheme}${host}${port === undefined ? '' : `:${port}`}` }),
  };
}

/** What reads the proxy of the editor's settings, which its own calls go through first. */
let editorProxy: () => string | undefined = () => undefined;

/**
 * Read the editor's proxy through `read` from now on. VS Code sends the calls
 * of its extensions through the proxy of its `http.proxy` setting before the
 * environment's: a refusal is then that proxy's, whatever HTTPS_PROXY names.
 */
export function readEditorProxyBy(read: () => string | undefined): void {
  editorProxy = read;
}

/** The proxy in force for the calls to `url`, as it is set, a password in it: to compare, never to say. */
export function proxyInForce(url: string): string | undefined {
  const editors = String(editorProxy() ?? '').trim();
  return editors === '' ? proxyFor(url) : editors;
}

/**
 * The variable `name` as the environment writes it. Windows reads one in any
 * case: `HTTPS_PROXY`, read there as `https_proxy`, was said under a name its
 * user had not written.
 */
function asWritten(env: NodeJS.ProcessEnv, name: string): string {
  const names = Object.keys(env);
  if (names.includes(name)) return name;
  return names.find((held) => held.toLowerCase() === name.toLowerCase()) ?? name;
}

/** The proxy the calls to `url` go through, as a failure of it is said; nothing when none is named. */
export function namedProxyFor(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): NamedProxy | undefined {
  const editors = String(editorProxy() ?? '').trim();
  const proxy = proxyFor(url, env);
  // jsforce reads the environment's first all the same, and throws where no call hears it.
  const throws = proxy !== undefined && holdsABareCode(userOf(proxy));
  if (editors !== '' && !throws) {
    return { ...namedProxy('the "http.proxy" setting of VS Code', editors), setting: 'http.proxy' };
  }
  if (proxy === undefined) return undefined;
  const variable = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'].find(
    (name) => (env[name] ?? '').trim() === proxy,
  );
  return namedProxy(asWritten(env, variable ?? 'HTTPS_PROXY'), proxy);
}
