import type { Connection } from 'jsforce';
import type { ConnectionConfig, OrgType, SalesforceOrg, UUID } from '@sandforge/shared';
import { orgDisplayName, SF_LIMITS } from '@sandforge/shared';
import type { OrgRegistry } from './OrgRegistry';
import type { OrgManager } from './OrgManager';
import { ConnectionPool } from './ConnectionPool';
import { CircuitBreaker } from './CircuitBreaker';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isAuthError } from '../common/isAuthError.js';
import { networkFailureOf } from '../common/isNetworkError.js';
import { beforeItsCall, PROXY_REFUSED } from '../common/orgNotReached.js';
import { connectionCheck } from './connectionChecks.js';
import { connectionTroubleOf } from './connectionTrouble.js';
import { type CheckedWith, HeldBack } from './heldBack.js';
import { OrgConnectionError } from './OrgConnectionError.js';
import { sessionNotRenewed, sfDocumentOf } from './sfDocument.js';
import { SfNoAnswerError } from './SfNoAnswerError.js';
import { signInLine } from './signInLine.js';
import { askSf } from './sfRun.js';
import { expiredScratchDate } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { orgNameOf, proxiedConnection } from './proxiedConnection.js';
import { proxyInForce } from './proxyFor.js';
import { describingOnce } from './readOnce.js';
import { hearRefusedSession, noteRefusedSession, noteTakenSession } from './refusedSession.js';
import { tallyInForce } from './requestTally.js';

/**
 * Longest an identity() round-trip may take. jsforce sets no request timeout
 * of its own, so an org whose instance accepts the TCP connection and never
 * answers kept the await open indefinitely. Past this the check counts as a
 * connection failure, breaker included.
 */
const IDENTITY_TIMEOUT_MS = 20_000;

/**
 * Settle with `promise`, or reject with `message` once `ms` has elapsed. The
 * underlying request is not cancelled (jsforce exposes no abort for it); the
 * caller simply stops waiting, and the timer is cleared on either outcome.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Module-level singleton connection pool */
const connectionPool = new ConnectionPool();

/**
 * Max age of a pooled connection before its access token must be re-validated.
 *
 * A pool hit used to be handed back blind for the whole VS Code session: once
 * the org's token expired mid-session, every subsequent call rebuilt a
 * Connection around the same dead token, the org stayed unusable until the
 * window was reloaded, and nothing told the user why. Re-validating on every
 * call would cost an identity() round-trip per request, so pooled entries
 * simply age out instead: past this window the next call falls through to the
 * normal identity() + CLI-refresh path, which replaces the pooled entry (and
 * the vault token) exactly like a cold connection.
 */
const POOL_REVALIDATE_AFTER_MS = 5 * 60 * 1000;

/**
 * Epoch ms of the last successful identity() validation, per orgId.
 *
 * Kept here rather than on the pooled entry because `ConnectionPool.acquire()`
 * preserves `createdAt` when it refreshes an existing entry — reusing it would
 * mark the connection permanently stale and re-validate on every call.
 */
const lastValidatedAt = new Map<string, number>();

/** Circuit breaker config — identical for every org. */
const BREAKER_CONFIG = {
  failureThreshold: 3,
  resetTimeout: 30_000,
} as const;

/**
 * Per-org circuit breakers for identity validation calls, keyed by orgId.
 * A shared singleton let one failing org block connections to every other
 * org; per-org instances isolate the blast radius.
 */
const circuitBreakers = new Map<string, CircuitBreaker>();

/** What each org a breaker holds back failed on, said again in the place of the breaker. */
const heldBack = new HeldBack();

/** Get the singleton ConnectionPool instance (for testing/monitoring) */
export function getConnectionPool(): ConnectionPool {
  return connectionPool;
}

/**
 * Get the CircuitBreaker for a given org, creating it on first access
 * (for testing/monitoring).
 */
export function getCircuitBreaker(orgId: string): CircuitBreaker {
  let breaker = circuitBreakers.get(orgId);
  if (!breaker) {
    breaker = new CircuitBreaker({ ...BREAKER_CONFIG });
    circuitBreakers.set(orgId, breaker);
  }
  return breaker;
}

/** Forget every recorded validation timestamp, and the checks under way (for testing). */
export function resetConnectionValidation(): void {
  lastValidatedAt.clear();
  checksInFlight.clear();
}

/** Reset and drop all per-org breakers (for testing). */
export function resetCircuitBreakers(): void {
  for (const breaker of circuitBreakers.values()) {
    breaker.reset();
  }
  circuitBreakers.clear();
  heldBack.clear();
}

/** What the identity check of a new connection said about the org it reached. */
export interface ValidatedIdentity {
  /** The identity answer's `organization_id`: the org the credentials opened. */
  organizationId: string;
}

/** Hears, for a registered org, which org its newly validated connection reached. */
export type IdentityObserver = (orgId: string, identity: ValidatedIdentity) => void;

let identityObserver: IdentityObserver | undefined;

/**
 * Be told which org each connection validated from now on reached; one
 * observer at a time, `undefined` to stop.
 *
 * Every new connection is checked with an identity call, and its answer names
 * the org. After a sandbox refresh that is another org than before, under the
 * same username: the CLI token refresh below reconnects to it without a word,
 * and this is where it can be noticed at no extra cost.
 */
export function observeValidatedIdentities(observer: IdentityObserver | undefined): void {
  identityObserver = observer;
}

/** Where the person who reads why a session could not be renewed renews it. */
export type SessionRenewer = 'panel' | 'command line';

let sessionRenewer: SessionRenewer = 'panel';

/**
 * Say from now on what renews a session in the words of `renewer`. The hosts
 * of the command lines (`cli/panelHost.ts`) run the panel's handlers, and a
 * session that could not be renewed there sent the reader of a terminal to
 * the Organizations page and its Reconnect, which a terminal has neither.
 */
export function renewSessionsFrom(renewer: SessionRenewer): void {
  sessionRenewer = renewer;
}

/**
 * What renews the session with `alias` when the CLI could not: Reconnect on
 * its card in the panel; on a command line, `sf`'s sign-in, then the command
 * again. Exported so it can be tested.
 */
export function sessionRenewalWords(
  alias: string,
  orgType: OrgType,
  renewer: SessionRenewer = sessionRenewer,
): string {
  return renewer === 'panel'
    ? 'Reconnect it on the Organizations page (Try Reconnect on its card).'
    : `Sign in to it again with "${signInLine(alias, orgType)}" (in a CI job, ` +
        '"sf org login jwt" or "sf org login sfdx-url"), then run the command again, with its ' +
        '--resume if it stopped a run part way.';
}

/**
 * What replaces a scratch org that expired: a new one, imported in the panel;
 * on a command line, created with `sf` and named by its alias. Exported so it
 * can be tested.
 */
export function expiredScratchWords(renewer: SessionRenewer = sessionRenewer): string {
  return renewer === 'panel'
    ? 'Create a new one and import it.'
    : 'Create a new one ("sf org create scratch") and give its alias.';
}

/** Hand an identity answer to the observer. Never throws: the connection is good either way. */
function reportIdentity(orgId: string, identity: unknown): void {
  const organizationId = (identity as { organization_id?: unknown } | null)?.organization_id;
  if (!identityObserver || typeof organizationId !== 'string') return;
  try {
    identityObserver(orgId, { organizationId });
  } catch (err: unknown) {
    logger.warn('Identity observer threw', { orgId, error: extractErrorMessage(err) });
  }
}

/** Fresh credentials as currently known by the SF CLI. */
export interface CliCredentials {
  accessToken: string;
  /** Present when the CLI reports one (always in practice) — may differ from the stored URL. */
  instanceUrl?: string;
  /**
   * The requests the read's `sf` commands sent the org: one for each that
   * answered, none for one that failed. Asked live, each `sf org display`
   * and `sf org auth show-access-token` asked the org for its API versions
   * once, which the org counts against its day; a scratch org's display read
   * its Dev Hub as well, on the Dev Hub's day. Absent from a reader that
   * runs no `sf`.
   */
  sfRequests?: number;
  /**
   * The CLI could not renew the session, and this is the token it had stored:
   * the org may refuse it. Absent when the org took the token as it was read.
   */
  notRenewed?: true;
}

/**
 * What the CLI prints where an access token was: "[REDACTED] Use 'sf org auth
 * show-access-token' to view". CLI 2.150 does so in `sf org list`, `sf org
 * display` and the login commands; only `sf org auth show-access-token` still
 * prints the token itself.
 */
const REDACTED_TOKEN_PREFIX = '[REDACTED]';

/**
 * Whether `token` can be sent to Salesforce as an access token. The CLI's
 * placeholder is a sentence, and a real token holds no space; a token missing
 * altogether is no more usable than a hidden one.
 */
export function isUsableAccessToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    token.length > 0 &&
    !token.startsWith(REDACTED_TOKEN_PREFIX) &&
    !/\s/.test(token)
  );
}

/** `sf` answered, and gave no token Salesforce takes: the org is to be signed in to again. */
export class NoSfTokenError extends Error {
  /** @param said - What `sf` said as it gave none, when it said why. */
  constructor(readonly said?: string) {
    super(
      'Neither "sf org auth show-access-token" nor "sf org display" returned an access token' +
        `${said ? ` (${said.replace(/[.\s]+$/, '')})` : ''}. The org session may have expired — ` +
        'try re-authenticating with "sf org login".',
    );
    this.name = 'NoSfTokenError';
  }
}

/**
 * Refresh credentials via the SF CLI.
 *
 * Token source: `sf org auth show-access-token` — the ONLY CLI command that
 * guarantees a live token (it refreshes through the stored OAuth session when
 * the cached one is expired). `sf org display` merely dumps the stored
 * accessToken as-is: proven on a live org (2026-08, CLI 2.146) that a
 * "Connected" org's display token can be rejected with HTTP 403 while
 * show-access-token's token is accepted — that difference is what Org
 * Browser gets right and this extension previously got wrong.
 *
 * URL source: `sf org display` (its instanceUrl is the org's CURRENT
 * instance — after a sandbox refresh or My Domain change the stored URL
 * points at the wrong instance and even a fresh token is rejected there).
 *
 * Falls back to the legacy display-token behavior on CLIs too old to have
 * `org auth show-access-token`. A CLI recent enough to have it prints a
 * placeholder in display's token instead, which is never returned as one.
 * Throws when no usable session exists.
 *
 * @param shown - What an `sf org display` of this user has just shown: its
 *   instance URL, which is then not asked again. One less start of `sf`, some
 *   ten seconds where the machine checks each program it starts.
 */
export async function refreshTokenViaCli(
  username: string,
  shown?: { instanceUrl: string },
): Promise<CliCredentials> {
  // Validate username (defense in depth — argv-as-array on POSIX makes
  // shell-injection moot, but the regex still catches obviously malformed
  // input early and is the only defense on the Windows shell branch below).
  if (!/^[\w.@+-]+$/.test(username)) {
    throw new Error(`Invalid username format: "${username}"`);
  }

  /**
   * What the `sf` commands that answered sent the org: one request each time
   * one ran. One that failed is taken to have sent none: a CLI too old for
   * show-access-token refuses the command before reaching any org.
   */
  let sfRequests = 0;
  /** Whether the last command that answered could not renew the session. */
  let notRenewed = false;
  const ask = async (command: string, orgFlag: string): Promise<Record<string, unknown>> => {
    const answer = await askSf([...command.split(' '), orgFlag, username, '--json']);
    const document = sfDocumentOf(answer.stdout);
    // What sf said of its failure: Node's own words name the command line only.
    if (answer.failure) throw new Error(document?.message?.trim() || answer.failure.message);
    sfRequests += answer.runs;
    if (!document) {
      throw new Error(
        `Failed to parse "sf ${command}" output: no JSON found. Ensure Salesforce CLI (sf) is installed and the org is authenticated.`,
      );
    }
    notRenewed = sessionNotRenewed(document);
    return (document.result ?? {}) as Record<string, unknown>;
  };

  // The org's current instance URL (local store read — token field ignored).
  let instanceUrl = shown?.instanceUrl;
  const read = (accessToken: string): CliCredentials => ({
    accessToken,
    instanceUrl,
    sfRequests,
    ...(notRenewed ? { notRenewed } : {}),
  });
  if (!instanceUrl) {
    try {
      const result = await ask('org display', '-u');
      instanceUrl = typeof result.instanceUrl === 'string' ? result.instanceUrl : undefined;
    } catch (err: unknown) {
      // An sf that hung or said nothing here would do the same on the two reads below.
      if (err instanceof SfNoAnswerError) throw err;
      // Non-fatal: the stored URL stays as fallback.
    }
  }

  // The live token. Preferred: show-access-token (refreshing). Legacy
  // fallback for old CLIs: display's stored token (may be stale — the
  // identity() revalidation in the caller is the safety net either way).
  let said: string | undefined;
  try {
    const result = await ask('org auth show-access-token', '-o');
    if (isUsableAccessToken(result.accessToken)) {
      return read(result.accessToken);
    }
  } catch (err: unknown) {
    // A network that failed says nothing of the session: the display after it
    // gave no token either, and the org was said to be signed in to again.
    if (err instanceof SfNoAnswerError || networkFailureOf(err) !== undefined) throw err;
    // Older CLI without `org auth show-access-token` — fall through to legacy.
    said = extractErrorMessage(err);
  }

  const legacy = await ask('org display', '-u');
  // On a CLI that hides it, display's token is the placeholder. Returned as a
  // token, it cost a doomed identity call here, whose failure then stood as
  // the cause, and it would be stored as the token of an org being imported.
  if (!isUsableAccessToken(legacy.accessToken)) {
    throw new NoSfTokenError(said);
  }
  if (!instanceUrl && typeof legacy.instanceUrl === 'string') {
    instanceUrl = legacy.instanceUrl;
  }
  return read(legacy.accessToken);
}

/**
 * A connection to a session another connection holds, that names itself as
 * `client` in the call options of every call it makes. The org writes that
 * name into the change events the calls cause (`changeOrigin`), which is how
 * a real-time session tells its own writes from the source's.
 *
 * Built through the lazy boundary {@link getJsforceConnection} uses: the
 * bundle keeps `./jsforceEntry.js` external only when it is imported from
 * this directory by that name, and an import from anywhere else put all of
 * jsforce back in the activation path.
 *
 * @param session - The instance, token and API version to reuse.
 * @param client - The name the calls announce.
 */
export async function connectionAnnouncing(
  session: { instanceUrl: string; accessToken?: string | null; version?: string },
  client: string,
): Promise<Connection> {
  const conn = await proxiedConnection({
    orgName: orgNameOf(session),
    instanceUrl: session.instanceUrl,
    accessToken: session.accessToken ?? undefined,
    version: session.version,
    callOptions: { client },
  });
  // The same session: refused on this connection, it is on the other.
  const heard = heardRefused.get(session);
  return heard === undefined ? conn : hearRefusedSession(conn, () => heard());
}

/**
 * A connection to a session whose token the caller holds, for an org not
 * registered yet: what an import asks an org what it is through before it
 * saves it. Built through the lazy boundary {@link getJsforceConnection}
 * uses, as {@link connectionAnnouncing} is.
 */
export async function sessionConnection(session: {
  instanceUrl: string;
  accessToken: string;
  version?: string;
}): Promise<Connection> {
  return proxiedConnection({
    instanceUrl: session.instanceUrl,
    accessToken: session.accessToken,
    version: session.version,
  });
}

/**
 * The org was disconnected while {@link getJsforceConnection} was checking or
 * renewing its session. Nothing failed: neither the circuit breaker nor the
 * org's status hears of it.
 */
class DisconnectedMeanwhileError extends Error {
  constructor(alias: string) {
    super(
      `"${alias}" was disconnected while SandForge was connecting to it. ` +
        'Connect it again to use it.',
    );
    this.name = 'DisconnectedMeanwhileError';
  }
}

/**
 * Create a jsforce Connection for a given org.
 *
 * 1. Reads credentials from OrgRegistry (SecretVault)
 * 2. Builds a jsforce.Connection and validates it with a lightweight identity() call
 * 3. On an authentication error (INVALID_SESSION_ID, INVALID_AUTH_HEADER,
 *    SESSION_EXPIRED, or HTTP 401), attempts ONE token refresh via the SF CLI,
 *    persists the new token to SecretVault, and re-validates the rebuilt
 *    connection ONCE
 * 4. Propagates an actionable error when recovery fails
 *
 * Circuit breaker accounting: an auth failure recovered by the refresh is NOT
 * recorded as a failure (an expired token is not an infrastructure problem);
 * a failed refresh or failed retry IS recorded.
 *
 * Recovery scope / documented limit: authentication is recovered at connection
 * *establishment* only. A token that expires mid-operation — after this
 * function has returned its Connection — fails the call it meets with the raw
 * jsforce error: a request-level retry would require wrapping every jsforce
 * entry point used by handlers and was rejected as too invasive. The refusal
 * is noted with its org all the same ({@link usedFor}), which the error of
 * the operation then names, the org is marked expired, and the session is
 * checked, and renewed, by the next call here, which marks it connected again.
 * Pool hits still skip the identity() call, but only for POOL_REVALIDATE_AFTER_MS after
 * the last successful validation: past that the pooled entry is treated as
 * expired and goes through validation and refresh again, so an expired session
 * heals on its own instead of lasting until the window is reloaded.
 *
 * Callers that ask for the same session at once share steps 2 to 4, and its
 * failure with them; each is given a connection of its own.
 *
 * @param options.unasked - The check of every org as the first panel opens:
 *   nobody waits for the org, so one whose session ended is marked expired,
 *   and its Reconnect is not offered over the page.
 * @param options.readsAgain - The caller asks once more, on a connection
 *   asked anew, what this one is refused for its session: the org is marked
 *   expired, and its Reconnect is offered only if that one cannot renew it.
 */
export async function getJsforceConnection(
  orgId: string,
  orgRegistry: OrgRegistry,
  orgManager: OrgManager,
  options: ConnectionOptions = {},
): Promise<Connection> {
  // Lazy boundary: keeps jsforce and its 107-package cluster out of the
  // activation path (`proxiedConnection` imports it). See jsforceEntry.ts for
  // why the named export matters.

  const uid = orgId as UUID;

  const org = orgManager.getOrg(orgId);
  if (!org) {
    throw new Error(`Org not found: ${orgId}`);
  }

  const credentials = await orgRegistry.getCredentials(orgId);
  if (!credentials?.accessToken || !credentials.instanceUrl) {
    throw new Error(`No credentials for org "${org.alias}" (${orgId}). Reconnect the org.`);
  }

  const apiVersion = org.metadata.apiVersion || SF_LIMITS.DEFAULT_API_VERSION;

  // Check the pool for an existing connection with a matching token. The entry
  // is trusted only while its last identity() validation is recent: past
  // POOL_REVALIDATE_AFTER_MS it counts as expired and is rebuilt below.
  const pooled = connectionPool.get(uid);
  const pooledIsFresh = Date.now() - (lastValidatedAt.get(orgId) ?? 0) < POOL_REVALIDATE_AFTER_MS;
  if (pooled && pooled.active && pooled.accessToken === credentials.accessToken && pooledIsFresh) {
    pooled.lastUsedAt = Date.now();
    const conn = await proxiedConnection({
      orgName: orgDisplayName(org, 'the org'),
      instanceUrl: pooled.instanceUrl,
      accessToken: pooled.accessToken,
      version: apiVersion,
    });
    return usedFor(org, conn, pooled.accessToken, orgRegistry, orgManager, options);
  }

  // Requests that met the same expired session at once each renewed it, with
  // two starts of `sf` apiece at least. The first checks and renews it; the
  // others wait, and connect with the session it kept.
  const checking = checksInFlight.get(orgId);
  if (
    checking &&
    checking.accessToken === credentials.accessToken &&
    checking.instanceUrl === credentials.instanceUrl
  ) {
    const kept = await checking.kept;
    const conn = await proxiedConnection({
      orgName: orgDisplayName(org, 'the org'),
      instanceUrl: kept.instanceUrl,
      accessToken: kept.accessToken ?? undefined,
      version: apiVersion,
    });
    return usedFor(org, conn, kept.accessToken ?? undefined, orgRegistry, orgManager, options);
  }
  const { accessToken, instanceUrl } = credentials;
  const session = { ...credentials, accessToken, instanceUrl };
  const check: SessionCheck = {
    accessToken,
    instanceUrl,
    kept: checkedConnection(orgId, org, session, apiVersion, orgRegistry, orgManager, options),
  };
  checksInFlight.set(orgId, check);
  try {
    return await check.kept;
  } finally {
    if (checksInFlight.get(orgId) === check) checksInFlight.delete(orgId);
  }
}

/** The date `org` expired on, for a scratch org past it. */
function scratchExpiredToday(org: SalesforceOrg): string | undefined {
  return expiredScratchDate(org, new Date().toISOString().slice(0, 10));
}

/** How a connection is asked for: see {@link getJsforceConnection}. */
interface ConnectionOptions {
  unasked?: boolean;
  readsAgain?: boolean;
}

/**
 * What each connection handed to an operation does as the org refuses its
 * session: told that it is asked again, or as the connection was asked for.
 */
const heardRefused = new WeakMap<object, (renewing?: boolean) => void>();

/**
 * `conn`, handed to an operation on `org`: a session the org refuses from now
 * on is noted, for the operation's error to name the org and offer its
 * Reconnect, and is no longer trusted, so that the next operation checks it
 * and renews it. Trusted for the rest of its five minutes, it failed every
 * operation tried again until then. The org is marked expired, whichever
 * module met the refusal: its card said Connected, with no Reconnect, under a
 * run that said to press it.
 *
 * Asked for by nobody, or by who asks once more what it is refused, it offers
 * no Reconnect of its own: a read that went through on the session renewed a
 * moment later told every panel to reconnect the org.
 */
function usedFor(
  org: SalesforceOrg,
  conn: Connection,
  accessToken: string | undefined,
  orgRegistry: OrgRegistry,
  orgManager: OrgManager,
  { unasked = false, readsAgain = false }: ConnectionOptions,
): Connection {
  const heard = (renewing = unasked || readsAgain): void => {
    noteRefusedSession({
      org: org.id,
      alias: org.alias,
      renewal: sessionRenewalWords(org.alias, org.orgType),
    });
    // Renewed since by another operation: the session kept is not this one.
    if (connectionPool.get(org.id)?.accessToken === accessToken) {
      connectionPool.remove(org.id);
      lastValidatedAt.delete(org.id);
    }
    // The registry says it of a reconnect too, which leaves the pool as it is.
    void orgRegistry
      .getCredentials(org.id)
      .then((kept) => {
        if (kept?.accessToken !== accessToken) return;
        // A scratch org past its date is gone: no reconnect is offered of it.
        if (scratchExpiredToday(org) === undefined) orgManager.endSession(org.id, { renewing });
        else orgManager.updateStatus(org.id, 'expired');
      })
      .catch(() => undefined);
  };
  heardRefused.set(conn, heard);
  const handed = hearRefusedSession(conn, () => heard());
  // Whoever asked for it, what it sends is the work's under way.
  tallyInForce()?.count(handed);
  return describingOnce(handed);
}

/**
 * Tell what `conn` tells when the org refuses its session, of a refusal its
 * transport does not carry: the events of an org are streamed over a client of
 * their own, and opened again on a session asked anew. Nothing for a connection
 * {@link getJsforceConnection} did not give.
 */
export function sessionRefusedOn(conn: object): void {
  heardRefused.get(conn)?.(true);
}

/** A session being checked, and renewed if it expired: the one it started from, and what comes of it. */
interface SessionCheck {
  accessToken: string;
  instanceUrl: string;
  /** The connection of the session kept; rejects as the check fails. */
  kept: Promise<Connection>;
}

/** The check of each org's session under way, by org id. */
const checksInFlight = new Map<string, SessionCheck>();

/**
 * The error of an org that could not be asked for its session: under the code
 * of what kept it from being asked ({@link connectionTroubleOf}), for the
 * panel to say so in the user's language, and in the org's own words when it
 * answered something else.
 */
function connectionFailed(orgId: string, alias: string, err: unknown): Error {
  const trouble = connectionTroubleOf(err, alias);
  const said = extractErrorMessage(err);
  if (trouble === undefined) return new Error(`Connection failed for "${alias}": ${said}`);
  const { code, facts, notReached } = trouble;
  const refused = notReached?.refusedAs;
  const words =
    refused !== undefined || code === PROXY_REFUSED
      ? `"${alias}" was not reached. ` +
        (notReached ? `${notReached.said} ${notReached.fix}` : said.replace(`${code}: `, ''))
      : `Connection failed for "${alias}": ${said}`;
  const failed = new OrgConnectionError(
    code,
    orgId,
    words,
    notReached && { cause: notReached },
    facts,
  );
  return networkFailureOf(err) === undefined ? failed : beforeItsCall(failed);
}

/** The error of a scratch org past its expiration date, which `cause` found out. */
function scratchExpired(
  orgId: string,
  alias: string,
  expiredOn: string,
  cause: string,
): OrgConnectionError {
  return new OrgConnectionError(
    'SCRATCH_ORG_EXPIRED',
    orgId,
    `The scratch org "${alias}" expired on ${expiredOn}: Salesforce deletes a scratch ` +
      `org when it expires, and no reconnect brings it back. ${expiredScratchWords()} ` +
      `(cause: ${cause})`,
    undefined,
    { org: alias, why: expiredOn },
  );
}

/** Steps 2 to 4 of {@link getJsforceConnection}, for the credentials stored of `org`. */
async function checkedConnection(
  orgId: string,
  org: SalesforceOrg,
  credentials: ConnectionConfig & { accessToken: string; instanceUrl: string },
  apiVersion: string,
  orgRegistry: OrgRegistry,
  orgManager: OrgManager,
  options: ConnectionOptions,
): Promise<Connection> {
  const uid = orgId as UUID;
  const conn = await proxiedConnection({
    orgName: orgDisplayName(org, 'the org'),
    instanceUrl: credentials.instanceUrl,
    accessToken: credentials.accessToken,
    version: apiVersion,
  });

  // Check this org's circuit breaker before attempting validation
  const circuitBreaker = getCircuitBreaker(orgId);
  const asked: CheckedWith = {
    accessToken: credentials.accessToken,
    instanceUrl: credentials.instanceUrl,
    proxy: proxyInForce(credentials.instanceUrl),
    status: org.status,
  };
  if (!circuitBreaker.acquirePermit()) {
    const why = heldBack.why(orgId, asked);
    if (why !== 'ask') {
      throw (
        why ??
        new OrgConnectionError(
          'ORG_TEMPORARILY_UNREACHABLE',
          orgId,
          `"${org.alias}" failed several times in a row, so SandForge waits a moment before ` +
            `calling it again. Try again in a minute.`,
        )
      );
    }
    circuitBreaker.reset();
  }
  const failedOn = (failed: Error): Error => {
    circuitBreaker.recordFailure();
    heldBack.note(orgId, failed, {
      ...asked,
      status: orgManager.getOrg(orgId)?.status ?? asked.status,
    });
    return failed;
  };
  const answered = (): void => {
    circuitBreaker.recordSuccess();
    heldBack.forget(orgId);
  };

  // Validate with a lightweight call, wrapped by the circuit breaker
  const start = Date.now();
  // Asked again before a session is kept: a renewal takes seconds, and one that
  // ended after a disconnect put the org and its token back.
  const refuseIfDisconnected = (): void => {
    if (!orgManager.getOrg(orgId)) throw new DisconnectedMeanwhileError(org.alias);
  };
  const identityTimeoutMessage = `identity check did not answer within ${IDENTITY_TIMEOUT_MS / 1000} s`;
  try {
    const identity = await connectionCheck(conn, () =>
      withDeadline(conn.identity(), IDENTITY_TIMEOUT_MS, identityTimeoutMessage),
    );
    const latency = Date.now() - start;
    answered();
    refuseIfDisconnected();
    connectionPool.acquire(uid, credentials.instanceUrl, credentials.accessToken);
    connectionPool.recordLatency(uid, latency);
    lastValidatedAt.set(orgId, Date.now());
    noteTakenSession(orgId);
    reportIdentity(orgId, identity);
    // Shown as expired or out of reach by a call before this one.
    const shown = orgManager.getOrg(orgId)?.status;
    if (shown === 'expired' || shown === 'error') orgManager.updateStatus(orgId, 'connected');
    return usedFor(org, conn, credentials.accessToken, orgRegistry, orgManager, options);
  } catch (err: unknown) {
    const latency = Date.now() - start;
    connectionPool.remove(uid);
    lastValidatedAt.delete(orgId);
    if (err instanceof DisconnectedMeanwhileError) throw err;

    // Authentication failure (expired/revoked token): attempt ONE token
    // refresh via the SF CLI, then re-validate the rebuilt connection ONCE.
    if (isAuthError(err)) {
      // sf could not renew the session, which it says without saying why.
      let notRenewed = false;
      try {
        const fresh = await refreshTokenViaCli(org.username);
        notRenewed = fresh.notRenewed === true;

        // The CLI's current instance URL wins over the stored one: after a
        // sandbox refresh or My Domain change, the vault URL points at the
        // wrong instance and even a fresh token is rejected there with
        // INVALID_AUTH_HEADER.
        const instanceUrl = fresh.instanceUrl ?? credentials.instanceUrl;

        // The CLI handed back the exact token that just failed on the SAME
        // instance — its store is stale too (no usable refresh token, e.g. a
        // strict Connected App policy). Retrying would fail identically, and
        // persisting it would overwrite the vault with a known-bad token:
        // bail out now with a precise cause instead. Not when sf says that it
        // could not renew the session: the network may have failed it as well
        // as a login that ended, and asking the org again tells one from the other.
        if (
          !notRenewed &&
          fresh.accessToken === credentials.accessToken &&
          instanceUrl === credentials.instanceUrl
        ) {
          throw new Error(
            'sf CLI token store is stale too (same expired token) — re-authenticate the org',
          );
        }

        const refreshedConn = await proxiedConnection({
          orgName: orgDisplayName(org, 'the org'),
          instanceUrl,
          accessToken: fresh.accessToken,
          version: apiVersion,
        });
        const refreshedIdentity = await connectionCheck(refreshedConn, () =>
          withDeadline(refreshedConn.identity(), IDENTITY_TIMEOUT_MS, identityTimeoutMessage),
        );

        refuseIfDisconnected();

        // Persist only AFTER the new credentials have been validated — a CLI
        // token rejected by identity() must never reach the vault.
        // The org is connected again: its status was read before the check.
        await orgRegistry.saveOrg(
          { ...org, status: 'connected' },
          { ...credentials, accessToken: fresh.accessToken, instanceUrl },
        );
        if (!orgManager.getOrg(orgId)) {
          // Disconnected as the token was being stored: it goes again.
          await orgRegistry.removeOrg(orgId);
          refuseIfDisconnected();
        }

        // Recovered: an expired token is not an infrastructure failure, so
        // it must not count towards the circuit breaker threshold.
        answered();
        connectionPool.acquire(uid, instanceUrl, fresh.accessToken);
        connectionPool.recordLatency(uid, latency);
        lastValidatedAt.set(orgId, Date.now());
        noteTakenSession(orgId);
        // The path a refreshed sandbox takes: its old token fails, the CLI
        // hands over one for the new org, and only this answer says so.
        reportIdentity(orgId, refreshedIdentity);
        return usedFor(org, refreshedConn, fresh.accessToken, orgRegistry, orgManager, options);
      } catch (recoveryErr: unknown) {
        if (recoveryErr instanceof DisconnectedMeanwhileError) throw recoveryErr;
        // A scratch org past its expiration date is gone, whatever failed here:
        // Salesforce deletes it. "Reconnect" sent the user to an import that
        // leaves such an org out, and the card stayed as it was.
        const expiredOn = scratchExpiredToday(org);
        // The network failed as the session was being renewed, which says
        // nothing of the login: the org is not marked expired for it.
        if (
          expiredOn === undefined &&
          (networkFailureOf(recoveryErr) !== undefined ||
            extractErrorMessage(recoveryErr) === identityTimeoutMessage)
        ) {
          throw failedOn(connectionFailed(orgId, org.alias, recoveryErr));
        }
        // Refresh failed or the new token was rejected too: this DOES count
        // as a breaker failure, and the user gets an actionable message.
        const cause = extractErrorMessage(recoveryErr);
        // The org is shown as expired everywhere, its card on Organizations
        // offering Reconnect: a run that met the expiry left it "connected".
        // A run can meet it here too, each time its session is checked again,
        // and Reconnect is offered then as for a session refused in use.
        if (options.unasked === true || expiredOn !== undefined) {
          orgManager.updateStatus(orgId, 'expired');
        } else orgManager.endSession(orgId);
        if (expiredOn !== undefined) {
          throw failedOn(scratchExpired(orgId, org.alias, expiredOn, cause));
        }
        throw failedOn(
          new OrgConnectionError(
            'ORG_AUTH_EXPIRED',
            orgId,
            `The session with "${org.alias}" has expired and could not be renewed` +
              (notRenewed
                ? ': its login has ended, or sf did not reach Salesforce. Try again first. If it ' +
                  'still fails: '
                : '. ') +
              `${sessionRenewalWords(org.alias, org.orgType)} (cause: ${cause})`,
            undefined,
            { org: org.alias },
          ),
        );
      }
    }

    const message = extractErrorMessage(err);
    // A scratch org that expired while the editor was open: Salesforce answers
    // its stored token with HTTP 420 and an HTML page (2026-11-13), not an
    // authentication error, and the user read only "html content".
    const expiredOn = scratchExpiredToday(org);
    if (expiredOn !== undefined) {
      orgManager.updateStatus(orgId, 'expired');
      throw failedOn(scratchExpired(orgId, org.alias, expiredOn, message));
    }
    throw failedOn(connectionFailed(orgId, org.alias, err));
  } finally {
    // Always release the half-open permit, on every success/failure/refresh
    // path. Without this a failure in half-open leaves halfOpenInFlight stuck
    // at 1 and canExecute() never returns true again — a total connection
    // lockout for the org until the extension host restarts.
    circuitBreaker.releasePermit();
  }
}
