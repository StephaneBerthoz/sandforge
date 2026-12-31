/**
 * What an org says it is when asked live, and how many requests a connection
 * sends it, as the org counts them.
 *
 * The rule is the panel's (`orgTypeOf`, `orgTypeToGuardTier`): a sandbox, a
 * scratch org and a Developer Edition org are development orgs, any other a
 * production org, and so is one that will not say. The command lines read it
 * from the org itself before they write, since an alias left pointing at a
 * production org in a CI job is not one the registry ever saw; a checkpoint
 * reads it from the org as well as from the registry, and refuses unless both
 * say development. Both live here, where the extension can reach them: `cli/`
 * re-exports them, and nothing under `src/` may import from `cli/`.
 */

import type { Connection } from 'jsforce';
import { orgTypeOf, orgTypeToGuardTier } from '@sandforge/shared';
import { isAuthError } from '../common/isAuthError.js';
import { networkFailureOf } from '../common/isNetworkError.js';
import { orgNotReachedOf } from '../common/orgNotReached.js';
import { withoutWebPage } from '../common/webPage.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../connection/signInLine.js';

/** An org as a live read types it: a sandbox, or not and its edition. */
export interface TypedTarget {
  /** `Organization.Id`. */
  id: string;
  sandbox: boolean;
  /** `Organization.OrganizationType`, read only for an org that is not a sandbox. */
  edition?: string;
}

/** What the org says it is. `IsSandbox` false and no edition is a production org's. */
export async function typeTarget(conn: Pick<Connection, 'query'>): Promise<TypedTarget> {
  const answer = await conn.query<{ Id?: string; IsSandbox?: boolean }>(
    'SELECT Id, IsSandbox FROM Organization LIMIT 1',
  );
  const row = answer.records[0];
  if (typeof row?.Id !== 'string') {
    throw new Error('The org gave no Organization record: whether it is a sandbox cannot be told.');
  }
  if (row.IsSandbox === true) return { id: row.Id, sandbox: true };
  try {
    const typed = await conn.query<{ OrganizationType?: string }>(
      'SELECT OrganizationType FROM Organization LIMIT 1',
    );
    const edition = typed.records[0]?.OrganizationType;
    return typeof edition === 'string' && edition !== ''
      ? { id: row.Id, sandbox: false, edition }
      : { id: row.Id, sandbox: false };
  } catch {
    return { id: row.Id, sandbox: false };
  }
}

/** Whether the panel's guard takes an org typed so for a production org. */
export function isProductionTarget(org: TypedTarget): boolean {
  const orgType = orgTypeOf({ isSandbox: org.sandbox, edition: org.edition });
  return orgTypeToGuardTier(orgType, org.edition) === 'production';
}

/**
 * Whether the org refused its Organization record to the user the session
 * signs in as: no access to the object, or an object the user's profile does
 * not show at all. Reading it takes View Setup and Configuration.
 */
export function organizationRefused(err: unknown): boolean {
  const { errorCode, statusCode } = (typeof err === 'object' && err !== null ? err : {}) as {
    errorCode?: unknown;
    statusCode?: unknown;
  };
  const message = err instanceof Error ? err.message : String(err);
  return (
    statusCode === 403 ||
    (typeof errorCode === 'string' && /^INSUFFICIENT_ACCESS/.test(errorCode)) ||
    /\bINSUFFICIENT_ACCESS/.test(message) ||
    ((errorCode === 'INVALID_TYPE' || /\bINVALID_TYPE\b/.test(message)) &&
      /\bOrganization\b/.test(message))
  );
}

/**
 * Why an org could not be typed, where something lifts it: the session was
 * refused, the org did not answer, or its user may not read the Organization
 * record. Undefined for an org that answered and said nothing of itself,
 * which is taken for a production org.
 */
export type UntypedCause = 'auth' | 'network' | 'organizationRefused';

/** The cause of a failed {@link typeTarget}, when one lifts it. */
export function untypedCauseOf(err: unknown): UntypedCause | undefined {
  if (isAuthError(err)) return 'auth';
  if (networkFailureOf(err) !== undefined) return 'network';
  if (organizationRefused(err)) return 'organizationRefused';
  return undefined;
}

/**
 * What lets an org that could not be typed be typed, in words the page and a
 * command line both read: a guard that said "a production org, or cannot be
 * told from one … nothing lifts this" of an expired session sent the person
 * looking for a production org that was not there.
 */
export function untypedWords(orgName: string, err: unknown, cause: UntypedCause): string {
  const why = withoutWebPage(err instanceof Error ? err.message : String(err));
  const notReached = orgNotReachedOf(err);
  if (notReached !== undefined) {
    return `${orgName} was not reached. ${notReached.said} ${notReached.fix}`;
  }
  switch (cause) {
    case 'auth':
      return (
        `${orgName} refused the session SandForge holds for it (${why}): reconnect it — ` +
        `Reconnect on the Organizations page, or "${signInLine(orgName)}" for a command line, ` +
        `${SANDBOX_HOST_WORDS} — then try again.`
      );
    case 'network':
      return `${orgName} did not answer (${why}): try again once it answers.`;
    case 'organizationRefused':
      return (
        `${orgName} would not show its Organization record (${why}): reading it takes the View ` +
        'Setup and Configuration permission, which the user SandForge connects as lacks: give ' +
        'it to them, or connect as a user who has it.'
      );
  }
}

/**
 * An org whose user may not read its Organization record, in the words of
 * {@link untypedWords}. The code is the one a refusal of such an org already
 * answers under.
 */
export class OrgUntypedError extends Error {
  readonly code = 'ORG_UNTYPED';

  /** @param orgName - The org, as its user calls it, for a page to name it in its words. */
  constructor(
    readonly orgName: string,
    err: unknown,
  ) {
    super(untypedWords(orgName, err, 'organizationRefused'), { cause: err });
    this.name = 'OrgUntypedError';
  }
}

/**
 * What `read` answers of `orgName`'s Organization record; a record its user
 * may not read is an {@link OrgUntypedError}. Salesforce answers that read
 * "sObject type 'Organization' is not supported.", which names no permission.
 * Any other failure, a refused session or a network's, is thrown as it came:
 * its own words are read further on.
 */
export async function organizationRead<T>(orgName: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err: unknown) {
    if (untypedCauseOf(err) !== 'organizationRefused') throw err;
    throw new OrgUntypedError(orgName, err);
  }
}

/** The path of a SOAP endpoint: the partner API's, the Metadata API's, any other. */
const SOAP_ENDPOINT = /\/services\/Soap\//;

/** The path of a Bulk API 2.0 job's endpoint: an ingest or a query job, and each of its parts. */
const BULK_JOB_ENDPOINT = /\/services\/data\/v\d+\.\d+\/jobs\/(?:ingest|query)(?:[/?]|$)/;

/** The same path as `request` takes it from the API's version root, which it puts before it. */
const BULK_JOB_FROM_VERSION_ROOT = /^\/jobs\/(?:ingest|query)(?:[/?]|$)/;

/** The URL a call of the connection's `request` names, as a string or as a request's. */
function urlOf(request: Parameters<Connection['request']>[0] | undefined): string {
  return typeof request === 'string' ? request : (request?.url ?? '');
}

/** Whether the URL a call of the connection's `request` names is a job's. */
function isBulkJobCall(request: Parameters<Connection['request']>[0] | undefined): boolean {
  const url = urlOf(request);
  return BULK_JOB_ENDPOINT.test(url) || BULK_JOB_FROM_VERSION_ROOT.test(url);
}

/** The path of a Tooling API endpoint: its queries and their next pages, its objects, any other. */
const TOOLING_ENDPOINT = /\/services\/data\/v\d+\.\d+\/tooling(?:\/|$)/;

/** The same path as `request` takes it from the API's version root. */
const TOOLING_FROM_VERSION_ROOT = /^\/tooling(?:\/|$)/;

/**
 * What the org counts a Tooling request for. Asked live, five Tooling queries
 * cost the org ten of its day's requests, where the count said five: the
 * same org counted every other call once. Measured for a query; its next
 * pages and the list of its objects go to the same API and are weighed as it
 * is, which a live count has yet to confirm.
 */
export const TOOLING_REQUEST_WEIGHT = 2;

/**
 * What asking who a session is costs the org (jsforce's `identity`, on a
 * connection that has not asked it before): the API's version root, for the
 * identity URL, which counts, then that URL on the login host, which does not
 * ({@link requestCost}).
 */
export const IDENTITY_REQUESTS = 1;

/** The identity URL's path: the org's id, then the user's. */
const IDENTITY_PATH =
  /^\/id\/00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?\/005[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?\/?$/;

/** The host of `url`, or nothing for a URL relative to the connection's own. */
function hostOf(url: string | undefined): string | undefined {
  if (url === undefined || !/^https?:\/\//i.test(url)) return undefined;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The path of a composite batch, as `request` takes it: absolute, from the host's root or the version's. */
const COMPOSITE_BATCH = /\/composite\/batch\/?$/;

/** The subrequests of a composite batch, by the body it is sent with; one when it names none. */
function batchedUrls(body: unknown): string[] {
  let sent = body;
  try {
    if (typeof body === 'string') sent = JSON.parse(body);
  } catch {
    return [''];
  }
  const batched = (sent as { batchRequests?: unknown } | null | undefined)?.batchRequests;
  if (!Array.isArray(batched) || batched.length === 0) return [''];
  return batched.map((each: { url?: unknown } | null) => String(each?.url ?? ''));
}

/** Whether a path, its query left out, is of the Tooling API. */
export function isTooling(path: string): boolean {
  return TOOLING_ENDPOINT.test(path) || TOOLING_FROM_VERSION_ROOT.test(path);
}

/**
 * What one call through the connection's `request` costs the org: a Tooling
 * request twice ({@link TOOLING_REQUEST_WEIGHT}); the identity URL on the
 * login host nothing; a composite batch as many as it holds, where any other
 * composite is one; any other once. An identity reads the API's version
 * root on the instance, then the identity URL it names, which a sandbox's
 * names on the login host: asked live, the org counted the first and not the
 * second, which the count had added to every run that read who it writes as.
 * An identity URL on the instance's own host stays counted: no live count has
 * cleared it. Asked live too, 766 describes sent in composite batches cost
 * 730 requests of the org's day. A call of a Bulk API job is its transport's
 * to count ({@link transportCost}), for a connection that has one.
 */
export function requestCost(
  conn: Connection,
  request: Parameters<Connection['request']>[0] | undefined,
): number {
  if ((conn._transport as unknown) !== undefined && isBulkJobCall(request)) return 0;
  const url = urlOf(request);
  const path = url.split('?')[0] ?? url;
  const host = hostOf(path);
  if (host !== undefined && host !== hostOf(conn.instanceUrl)) {
    if (IDENTITY_PATH.test(new URL(path).pathname)) return 0;
  }
  if (COMPOSITE_BATCH.test(path) && !isTooling(path)) {
    const urls = batchedUrls(typeof request === 'string' ? undefined : request?.body);
    return urls.reduce(
      (cost, each) =>
        cost + (/(?:^|\/)tooling(?:\/|$)/.test(each.split('?')[0]) ? TOOLING_REQUEST_WEIGHT : 1),
      0,
    );
  }
  return isTooling(path) ? TOOLING_REQUEST_WEIGHT : 1;
}

/**
 * What a call costs that jsforce sends straight through the connection's
 * transport: one, of a SOAP endpoint or of a Bulk API job; nothing of any
 * other, which its `request` counted ({@link requestCost}).
 */
export function transportCost(url: string): number {
  return SOAP_ENDPOINT.test(url) || BULK_JOB_ENDPOINT.test(url) ? 1 : 0;
}

/** What was sent the org for a connection before it was made, until its first count takes it. */
const sentBeforeConnection = new WeakMap<Connection, number>();

/**
 * Start the first count of `conn` ({@link countRequests}) at `requests`: what
 * was sent the org for it before it was made. Loading an org from the
 * command line runs `sf`, each command asking the org for its API versions,
 * which the org counts against its day as any other call: asked live, a run's
 * count left them out for every org it loaded. A later count of the same
 * connection starts at nothing, so that two counts added together count them
 * once.
 */
export function startFirstCountAt(conn: Connection, requests: number): void {
  if (requests <= 0) return;
  sentBeforeConnection.set(conn, (sentBeforeConnection.get(conn) ?? 0) + requests);
}

/**
 * Count each request `conn` sends from now on, as the org counts it, and
 * return what reads the count.
 *
 * A query and each further page of it, a describe the connection does not
 * already hold, a write of up to 200 records, a file read or written: each
 * goes out through the connection's `request`, and is counted there, the same
 * requests whichever method sent them. A Tooling request counts twice and the
 * identity URL on the login host not at all, as the org counts them
 * ({@link requestCost}).
 *
 * SOAP calls do not. jsforce's SOAP class sends each one through an HTTP
 * client of its own, straight to the connection's transport, so the org's
 * clock (`getServerTimestamp`) and every undelete of up to 200 records went
 * uncounted: a live run made 17 such calls that the count never showed,
 * though each counts against the org's daily requests as any other call
 * does. Nor do the calls of a Bulk API 2.0 job, which jsforce's Bulk class
 * sends the same way: asked live, a job of 200 deletes cost five of the
 * day's requests — opened, its CSV sent, closed, its state read twice — the
 * records none. Both are counted at the transport, by their endpoint, once
 * per call sent; a job's call sent through `request` is counted there alone,
 * never twice. A connection with no transport of its own, as a test's
 * stand-in has, counts its `request` alone; one with no `request` either
 * sends nothing through it, and counts nothing.
 *
 * The first count of a connection starts at what was sent the org for it
 * before it was made ({@link startFirstCountAt}); a later one at nothing.
 */
export function countRequests(conn: Connection): () => number {
  let sent = sentBeforeConnection.get(conn) ?? 0;
  sentBeforeConnection.delete(conn);
  if (typeof (conn as Partial<Connection>).request !== 'function') return () => sent;
  const transport: Connection['_transport'] | undefined = conn._transport;
  const send = conn.request.bind(conn) as Connection['request'];
  conn.request = <R>(...args: Parameters<Connection['request']>) => {
    sent += requestCost(conn, args[0]);
    return send<R>(...args);
  };
  if (transport !== undefined) {
    const carry = transport.httpRequest.bind(transport);
    transport.httpRequest = (...args: Parameters<Connection['_transport']['httpRequest']>) => {
      sent += transportCost(args[0].url);
      return carry(...args);
    };
  }
  return () => sent;
}
