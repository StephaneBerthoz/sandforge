/**
 * A jsforce connection of the panel, through the proxy the environment names
 * for its org, or straight to it: the rule the command lines keep since
 * NO_PROXY was read there ({@link proxyFor}).
 *
 * jsforce takes HTTPS_PROXY or HTTP_PROXY as the default of every request as
 * it loads, and never reads NO_PROXY: a connection built with no proxy of its
 * own went to that proxy, an org NO_PROXY names among them. A direct
 * connection is given a proxy transport with no proxy, which jsforce's
 * request reads as none. `sf` itself does not read NO_PROXY (2.154.4): its
 * own calls, those that read the session this connection is given among
 * them, go through the proxy whatever NO_PROXY names.
 *
 * Built through the lazy boundary the extension keeps jsforce behind
 * (`jsforceEntry.ts`), imported from this directory by that name.
 */

import type { Connection, ConnectionConfig } from 'jsforce';
import { asItsAgentTakes, namedProxyFor, proxyFor } from './proxyFor.js';
import { withTokenFreeIdentity } from './tokenFreeIdentity.js';
import { sayingWhoAnswered } from './whoAnswered.js';

/** The address a connection reaches first: its instance, else where it signs in. */
const LOGIN_URL = 'https://login.salesforce.com';

/** What the org of a connection is called, for a connection made from it to call it so too. */
const orgNames = new WeakMap<object, string>();

/** What the org of `conn` is called, when {@link proxiedConnection} was told. */
export function orgNameOf(conn: object): string | undefined {
  return orgNames.get(conn);
}

/**
 * A connection for `config`, its proxy the one the environment names for the
 * org it reaches, none for a host NO_PROXY names.
 *
 * @param config.orgName - What the org is called, its alias: a call that
 *   fails on the network names it so, and never by its host.
 * @param env - The environment read; this process's unless a test gives one.
 */
export async function proxiedConnection(
  { orgName, ...config }: ConnectionConfig & { orgName?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<Connection> {
  const { jsforce, HttpProxyTransport } = await import('./jsforceEntry.js');
  const proxy = proxyFor(config.instanceUrl ?? config.loginUrl ?? LOGIN_URL, env);
  const conn = new jsforce.Connection({
    ...config,
    ...(proxy !== undefined ? { httpProxy: asItsAgentTakes(proxy) } : {}),
  });
  if (proxy === undefined) conn._transport = new HttpProxyTransport('');
  if (orgName !== undefined) orgNames.set(conn, orgName);
  return withTokenFreeIdentity(sayingWhoAnswered(conn, (url) => namedProxyFor(url, env), orgName));
}
