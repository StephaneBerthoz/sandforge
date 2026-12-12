import type { ChildProcess } from 'child_process';
import type { Connection } from 'jsforce';
import type { UUID } from '@sandforge/shared';
import { SF_LIMITS } from '@sandforge/shared';
import type { OrgRegistry } from './OrgRegistry';
import type { OrgManager } from './OrgManager';
import { ConnectionPool } from './ConnectionPool';
import { CircuitBreaker } from './CircuitBreaker';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isAuthError } from '../common/isAuthError.js';
import { connectionCheck } from './connectionChecks.js';
import { OrgConnectionError } from './OrgConnectionError.js';
import { sfChildEnv } from './sfEnvironment.js';
import { expiredScratchDate } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { proxiedConnection } from './proxiedConnection.js';

const MAX_BUFFER = 10 * 1024 * 1024;

/**
 * Longest an `sf` CLI read may run before the child is killed. A cold CLI
 * start with plugins takes a few seconds and show-access-token may refresh
 * over the network; anything past this is a hung process, and without a bound
 * one stuck org held its caller (and the startup sweep behind it) forever.
 */
const CLI_TIMEOUT_MS = 30_000;

/**
 * Outer bound on one `sf` run, just past CLI_TIMEOUT_MS. The exec timeout kills
 * only the process exec started. On Windows that is the shell, and when sf's
 * own node child keeps the output pipe open, exec never calls back: every
 * caller outside the startup sweep waited forever. Past this deadline the
 * caller stops waiting and, on Windows, the whole process tree is killed.
 */
const CLI_DEADLINE_MS = CLI_TIMEOUT_MS + 2_000;

const CLI_DEADLINE_MESSAGE = `sf did not answer within ${CLI_TIMEOUT_MS / 1000} s — check the Salesforce CLI`;

/** Whether `err` is an `sf` run that overran CLI_DEADLINE_MS. */
function isCliDeadline(err: unknown): boolean {
  return err instanceof Error && err.message === CLI_DEADLINE_MESSAGE;
}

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

/** Forget every recorded validation timestamp (for testing). */
export function resetConnectionValidation(): void {
  lastValidatedAt.clear();
}

/** Reset and drop all per-org breakers (for testing). */
export function resetCircuitBreakers(): void {
  for (const breaker of circuitBreakers.values()) {
    breaker.reset();
  }
  circuitBreakers.clear();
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
  renewer: SessionRenewer = sessionRenewer,
): string {
  return renewer === 'panel'
    ? 'Reconnect it on the Organizations page (Try Reconnect on its card).'
    : `Sign in to it again with "sf org login web --alias ${alias}" (in a CI job, ` +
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
 */
export async function refreshTokenViaCli(username: string): Promise<CliCredentials> {
  // Validate username (defense in depth — argv-as-array on POSIX makes
  // shell-injection moot, but the regex still catches obviously malformed
  // input early and is the only defense on the Windows shell branch below).
  if (!/^[\w.@+-]+$/.test(username)) {
    throw new Error(`Invalid username format: "${username}"`);
  }
  const { execFile, exec } = await import('child_process');
  const { promisify } = await import('util');
  const opts = {
    maxBuffer: MAX_BUFFER,
    // Kills the child past the bound; the rejection lands in the same catch
    // blocks as a CLI failure. On Windows it kills only the shell exec
    // spawns, which is why runInShell also has CLI_DEADLINE_MS.
    timeout: CLI_TIMEOUT_MS,
    windowsHide: true,
    env: sfChildEnv(),
  } as const;

  // POSIX: argv-as-array via execFile — no shell, no interpolation.
  const runDirect = (argsArray: string[]): Promise<{ stdout: string }> =>
    withDeadline(
      promisify(execFile)('sf', argsArray, opts) as Promise<{ stdout: string }>,
      CLI_DEADLINE_MS,
      CLI_DEADLINE_MESSAGE,
    );

  // Windows: `sf` resolves to `sf.cmd` which requires shell-based PATHEXT
  // resolution, so keep exec there; the regex above is the injection defense.
  // The callback form keeps the child, so a run past the deadline can have its
  // whole process tree killed rather than just the shell.
  const runInShell = (command: string): Promise<{ stdout: string }> => {
    let answered = false;
    let child: ChildProcess | undefined;
    const pending = new Promise<{ stdout: string }>((resolve, reject) => {
      child = exec(command, opts, (err, stdout) => {
        answered = true;
        if (err) reject(err);
        else resolve({ stdout });
      });
    });
    return withDeadline(pending, CLI_DEADLINE_MS, CLI_DEADLINE_MESSAGE).catch((err: unknown) => {
      if (!answered && child?.pid !== undefined) {
        execFile(
          'taskkill',
          ['/pid', String(child.pid), '/T', '/F'],
          { windowsHide: true },
          () => undefined,
        );
      }
      throw err;
    });
  };

  /**
   * The `sf` commands that answered, each one request to the org. One that
   * failed is taken to have sent none: a CLI too old for show-access-token
   * refuses the command before reaching any org.
   */
  let sfRequests = 0;
  const run = async (argsDisplay: string, argsArray: string[]): Promise<{ stdout: string }> => {
    const answered = await (process.platform === 'win32'
      ? runInShell(argsDisplay)
      : runDirect(argsArray));
    sfRequests++;
    return answered;
  };

  const parseResult = (stdout: string, cmdLabel: string): Record<string, unknown> => {
    // eslint-disable-next-line no-control-regex -- Intentional ANSI escape stripping
    const stripped = stdout.replace(/\[[0-9;]*m/g, '');
    const start = stripped.search(/[{[]/);
    if (start === -1) {
      throw new Error(
        `Failed to parse "${cmdLabel}" output: no JSON found. Ensure Salesforce CLI (sf) is installed and the org is authenticated.`,
      );
    }
    const parsed = JSON.parse(stripped.slice(start)) as { result?: Record<string, unknown> };
    return parsed.result ?? {};
  };

  // The org's current instance URL (local store read — token field ignored).
  let instanceUrl: string | undefined;
  try {
    const { stdout } = await run(`sf org display -u "${username}" --json`, [
      'org',
      'display',
      '-u',
      username,
      '--json',
    ]);
    const result = parseResult(stdout, 'sf org display');
    instanceUrl = typeof result.instanceUrl === 'string' ? result.instanceUrl : undefined;
  } catch (err: unknown) {
    // An sf that hung here would hang the same way on the two reads below.
    if (isCliDeadline(err)) throw err;
    // Non-fatal: the stored URL stays as fallback.
    instanceUrl = undefined;
  }

  // The live token. Preferred: show-access-token (refreshing). Legacy
  // fallback for old CLIs: display's stored token (may be stale — the
  // identity() revalidation in the caller is the safety net either way).
  try {
    const { stdout } = await run(`sf org auth show-access-token -o "${username}" --json`, [
      'org',
      'auth',
      'show-access-token',
      '-o',
      username,
      '--json',
    ]);
    const result = parseResult(stdout, 'sf org auth show-access-token');
    if (isUsableAccessToken(result.accessToken)) {
      return { accessToken: result.accessToken, instanceUrl, sfRequests };
    }
  } catch (err: unknown) {
    if (isCliDeadline(err)) throw err;
    // Older CLI without `org auth show-access-token` — fall through to legacy.
  }

  const { stdout } = await run(`sf org display -u "${username}" --json`, [
    'org',
    'display',
    '-u',
    username,
    '--json',
  ]);
  const legacy = parseResult(stdout, 'sf org display');
  // On a CLI that hides it, display's token is the placeholder. Returned as a
  // token, it cost a doomed identity call here, whose failure then stood as
  // the cause, and it would be stored as the token of an org being imported.
  if (!isUsableAccessToken(legacy.accessToken)) {
    throw new Error(
      'Neither "sf org auth show-access-token" nor "sf org display" returned an access token. The org session may have expired — try re-authenticating with "sf org login".',
    );
  }
  if (!instanceUrl && typeof legacy.instanceUrl === 'string') {
    instanceUrl = legacy.instanceUrl;
  }
  return { accessToken: legacy.accessToken, instanceUrl, sfRequests };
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
  return proxiedConnection({
    instanceUrl: session.instanceUrl,
    accessToken: session.accessToken ?? undefined,
    version: session.version,
    callOptions: { client },
  });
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
 * function has returned its Connection — surfaces to the caller as the raw
 * jsforce error. Request-level retry would require wrapping every jsforce
 * entry point used by handlers and was rejected as too invasive. Pool hits
 * still skip the identity() call, but only for POOL_REVALIDATE_AFTER_MS after
 * the last successful validation: past that the pooled entry is treated as
 * expired and goes through validation and refresh again, so an expired session
 * heals on its own instead of lasting until the window is reloaded.
 */
export async function getJsforceConnection(
  orgId: string,
  orgRegistry: OrgRegistry,
  orgManager: OrgManager,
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
    return proxiedConnection({
      instanceUrl: pooled.instanceUrl,
      accessToken: pooled.accessToken,
      version: apiVersion,
    });
  }

  const conn = await proxiedConnection({
    instanceUrl: credentials.instanceUrl,
    accessToken: credentials.accessToken,
    version: apiVersion,
  });

  // Check this org's circuit breaker before attempting validation
  const circuitBreaker = getCircuitBreaker(orgId);
  if (!circuitBreaker.acquirePermit()) {
    throw new OrgConnectionError(
      'ORG_TEMPORARILY_UNREACHABLE',
      orgId,
      `"${org.alias}" failed several times in a row, so SandForge waits a moment before ` +
        `calling it again. Try again in a minute.`,
    );
  }

  // Validate with a lightweight call, wrapped by the circuit breaker
  const start = Date.now();
  const identityTimeoutMessage = `identity check did not answer within ${IDENTITY_TIMEOUT_MS / 1000} s`;
  try {
    const identity = await connectionCheck(conn, () =>
      withDeadline(conn.identity(), IDENTITY_TIMEOUT_MS, identityTimeoutMessage),
    );
    const latency = Date.now() - start;
    circuitBreaker.recordSuccess();
    connectionPool.acquire(uid, credentials.instanceUrl, credentials.accessToken);
    connectionPool.recordLatency(uid, latency);
    lastValidatedAt.set(orgId, Date.now());
    reportIdentity(orgId, identity);
    return conn;
  } catch (err: unknown) {
    const latency = Date.now() - start;
    connectionPool.remove(uid);
    lastValidatedAt.delete(orgId);

    // Authentication failure (expired/revoked token): attempt ONE token
    // refresh via the SF CLI, then re-validate the rebuilt connection ONCE.
    if (isAuthError(err)) {
      try {
        const fresh = await refreshTokenViaCli(org.username);

        // The CLI's current instance URL wins over the stored one: after a
        // sandbox refresh or My Domain change, the vault URL points at the
        // wrong instance and even a fresh token is rejected there with
        // INVALID_AUTH_HEADER.
        const instanceUrl = fresh.instanceUrl ?? credentials.instanceUrl;

        // The CLI handed back the exact token that just failed on the SAME
        // instance — its store is stale too (no usable refresh token, e.g. a
        // strict Connected App policy). Retrying would fail identically, and
        // persisting it would overwrite the vault with a known-bad token:
        // bail out now with a precise cause instead.
        if (
          fresh.accessToken === credentials.accessToken &&
          instanceUrl === credentials.instanceUrl
        ) {
          throw new Error(
            'sf CLI token store is stale too (same expired token) — re-authenticate the org',
          );
        }

        const refreshedConn = await proxiedConnection({
          instanceUrl,
          accessToken: fresh.accessToken,
          version: apiVersion,
        });
        const refreshedIdentity = await connectionCheck(refreshedConn, () =>
          withDeadline(refreshedConn.identity(), IDENTITY_TIMEOUT_MS, identityTimeoutMessage),
        );

        // Persist only AFTER the new credentials have been validated — a CLI
        // token rejected by identity() must never reach the vault.
        await orgRegistry.saveOrg(org, {
          ...credentials,
          accessToken: fresh.accessToken,
          instanceUrl,
        });

        // Recovered: an expired token is not an infrastructure failure, so
        // it must not count towards the circuit breaker threshold.
        circuitBreaker.recordSuccess();
        connectionPool.acquire(uid, instanceUrl, fresh.accessToken);
        connectionPool.recordLatency(uid, latency);
        lastValidatedAt.set(orgId, Date.now());
        // The path a refreshed sandbox takes: its old token fails, the CLI
        // hands over one for the new org, and only this answer says so.
        reportIdentity(orgId, refreshedIdentity);
        return refreshedConn;
      } catch (recoveryErr: unknown) {
        // Refresh failed or the new token was rejected too: this DOES count
        // as a breaker failure, and the user gets an actionable message.
        circuitBreaker.recordFailure();
        const cause = extractErrorMessage(recoveryErr);
        // The org is shown as expired everywhere, its card on Organizations
        // offering Reconnect: a run that met the expiry left it "connected".
        orgManager.updateStatus(orgId, 'expired');
        // A scratch org past its expiration date is gone: Salesforce deletes
        // it. "Reconnect" sent the user to an import that leaves such an org
        // out, and the card stayed as it was.
        const expiredOn = expiredScratchDate(org, new Date().toISOString().slice(0, 10));
        if (expiredOn !== undefined) {
          throw new OrgConnectionError(
            'SCRATCH_ORG_EXPIRED',
            orgId,
            `The scratch org "${org.alias}" expired on ${expiredOn}: Salesforce deletes a scratch ` +
              `org when it expires, and no reconnect brings it back. ${expiredScratchWords()} ` +
              `(cause: ${cause})`,
          );
        }
        throw new OrgConnectionError(
          'ORG_AUTH_EXPIRED',
          orgId,
          `The session with "${org.alias}" has expired and could not be renewed. ` +
            `${sessionRenewalWords(org.alias)} (cause: ${cause})`,
        );
      }
    }

    circuitBreaker.recordFailure();
    const message = extractErrorMessage(err);
    // A scratch org that expired while the editor was open: Salesforce answers
    // its stored token with HTTP 420 and an HTML page (2026-11-13), not an
    // authentication error, and the user read only "html content".
    const expiredOn = expiredScratchDate(org, new Date().toISOString().slice(0, 10));
    if (expiredOn !== undefined) {
      orgManager.updateStatus(orgId, 'expired');
      throw new OrgConnectionError(
        'SCRATCH_ORG_EXPIRED',
        orgId,
        `The scratch org "${org.alias}" expired on ${expiredOn}: Salesforce deletes a scratch ` +
          `org when it expires, and no reconnect brings it back. ${expiredScratchWords()} ` +
          `(cause: ${message})`,
      );
    }
    throw new Error(`Connection failed for "${org.alias}": ${message}`);
  } finally {
    // Always release the half-open permit, on every success/failure/refresh
    // path. Without this a failure in half-open leaves halfOpenInFlight stuck
    // at 1 and canExecute() never returns true again — a total connection
    // lockout for the org until the extension host restarts.
    circuitBreaker.releasePermit();
  }
}
