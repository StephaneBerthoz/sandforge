import type { SalesforceOrg, ConnectionConfig, OrgReason } from '@sandforge/shared';
import {
  SF_CLI_MISSING_MESSAGE,
  SF_LIMITS,
  orgRegistrationOf,
  orgTypeOf,
  parseSalesforceLoginUrl,
} from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { withoutSecrets } from '../common/withoutSecrets.js';
import { withoutWebPage } from '../common/webPage.js';
import { typeTarget } from '../precheck/orgKindLive.js';
import type { TypedTarget } from '../precheck/orgKindLive.js';
import { isUsableAccessToken, refreshTokenViaCli, withDeadline } from './ConnectionHelper.js';
import type { CliCredentials } from './ConnectionHelper.js';
import { HeldSessionError, askTheOrg, sessionTheOrgTakes } from './heldSession.js';
import type { HeldSessionAsk } from './heldSession.js';
import { notOpenedReason, PanelWordedError, orgReasonOf } from './orgFailure.js';
import {
  describeSfVariables,
  locateSf,
  sfChildEnv,
  sfInstallsIn,
  withoutPersonalDetails,
} from './sfEnvironment.js';
import type { SfLocation } from './sfEnvironment.js';
import {
  MAX_BUFFER,
  SF_READ_TIMEOUT_MS,
  askSf,
  childProcessModule,
  execAsync,
  fileRunSaid,
  quoteForCmd,
  quoted,
  readThroughFiles,
  seconds,
} from './sfRun.js';
import type { FileRun } from './sfRun.js';
import type { SfDocument } from './sfDocument.js';
import { sessionNotRenewed, sfDocumentOf } from './sfDocument.js';
import { SfNoAnswerError, sfIsMissing } from './SfNoAnswerError.js';
import { runBrowserLogin } from './sfBrowserLogin.js';
import { homedir } from 'node:os';
import { logger } from '../../logger.js';
import { listCliOrgs, type CliOrgOnFile } from './sfCliOrgs.js';
import { proxiedConnection } from './proxiedConnection.js';
import { processTreeStopped } from './stopProcessTree.js';

/** How long `sf --version` may take before the CLI is said to be missing. */
const CLI_VERSION_TIMEOUT_MS = 30_000;

/**
 * Longest `sf org list` may run: a CLI start and a call to every org it holds,
 * all at once, each given up on after 32 s where the network is down.
 */
const ORG_LIST_TIMEOUT_MS = SF_READ_TIMEOUT_MS;

/**
 * Longest `sf org login jwt` or `sf org login sfdx-url` may run: a CLI start,
 * one token request, an identity call and the auth file written.
 */
const CLI_LOGIN_TIMEOUT_MS = 60_000;

/**
 * Longest `sf org login web` may run: the user signs in in the browser the CLI
 * opens. The page that asked waits 180 s for the whole connection.
 */
const CLI_WEB_LOGIN_TIMEOUT_MS = 120_000;

/**
 * How many orgs may have their token read from the CLI at once. A read runs
 * `sf` twice, one run after the other, each a Node process of its own: a few
 * at a time keeps an import of many orgs short without starting a dozen of
 * them together.
 */
const TOKEN_READS_AT_ONCE = 4;

/**
 * Longest an org found by its user is given to say what it is, as an import
 * gives an org the CLI could not type (OrgHandler's `TYPE_ON_IMPORT_TIMEOUT_MS`).
 */
const KIND_READ_TIMEOUT_MS = 15_000;

/**
 * How long past its own timeout a login run started without a shell may keep
 * the caller waiting: Node stops that process alone, and one it started may
 * hold the output pipe open. Past this the run is abandoned.
 */
const CLI_LOGIN_GRACE_MS = 2_000;

/**
 * The shape the CLI accepts for the client id and the refresh token of an
 * SFDX authorization URL (`AuthInfo.parseSfdxAuthUrl` in @salesforce/core).
 */
const SFDX_AUTH_URL_PART = /^[A-Za-z0-9._-]+={0,2}$/;

/** Error from exec that includes stdout/stderr even on non-zero exit */
interface ExecError extends Error {
  stdout?: string;
  stderr?: string;
  code?: number;
}

/** Why an `sf` run failed: a non-zero exit, a timeout (`killed`), or a process that never started. */
interface SfFailure {
  message: string;
  /** Its exit code, or Node's code for a process that never started. */
  code?: unknown;
  killed?: boolean;
}

/** What one `sf` run produced. `failure` is set when it did not succeed. */
interface SfRun {
  stdout: string;
  stderr: string;
  failure?: SfFailure;
}

/**
 * Run `sf` with `args`, writing `input` to its stdin, and settle with what it
 * printed — even when it exits non-zero: with `--json` the CLI's error is a
 * JSON document on stdout, and its message is what the user should read.
 *
 * POSIX: `execFile` with argv. No shell is involved, so a key file path with
 * spaces, quotes or `$(…)` in it reaches the CLI as one untouched argument.
 *
 * Windows: `sf` is `sf.cmd`, and Node refuses to start a `.cmd` without a
 * shell (CVE-2024-27980), so the command goes through `cmd.exe` as `exec`
 * builds it — the one place a command line is written, as ConnectionHelper
 * also does. Every argument is double-quoted after the characters cmd.exe
 * would still act on are refused ({@link quoteForCmd}). Past its limit the
 * shell and the CLI under it are stopped ({@link processTreeStopped}), where
 * `exec` itself would stop the shell alone and leave the CLI running.
 *
 * stdin is always ended: nothing the CLI might prompt for can hold the run
 * open. `input` is how a secret reaches the CLI without ever appearing on a
 * command line, where any process on the machine can read it.
 *
 * @param args - The arguments after `sf`, each with a role for the Windows error message.
 */
async function runSf(
  args: ReadonlyArray<{ value: string; role: string }>,
  options: { timeoutMs: number; input?: string },
): Promise<SfRun> {
  const { exec, execFile } = await childProcessModule();
  const onWindows = process.platform === 'win32';
  return new Promise<SfRun>((resolve) => {
    const execOptions = {
      encoding: 'utf8' as const,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      env: sfChildEnv(),
    };
    const deadline: { timer?: ReturnType<typeof setTimeout> } = {};
    let settled = false;
    let late = false;
    const settle = (run: SfRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline.timer);
      resolve(run);
    };
    const done = (error: SfFailure | null, stdout: string, stderr: string): void => {
      // Stopped at its limit, the shell ends on an exit code of its own.
      if (late) return;
      settle({
        stdout: String(stdout),
        stderr: String(stderr),
        ...(error
          ? { failure: { message: error.message, code: error.code, killed: error.killed } }
          : {}),
      });
    };

    const child = onWindows
      ? exec(
          ['sf', ...args.map((arg) => quoteForCmd(arg.value, arg.role))].join(' '),
          execOptions,
          done,
        )
      : execFile(
          'sf',
          args.map((arg) => arg.value),
          { ...execOptions, timeout: options.timeoutMs },
          done,
        );

    deadline.timer = setTimeout(
      () => {
        late = true;
        const stopped = (): void =>
          settle({
            stdout: '',
            stderr: '',
            failure: {
              message: `sf did not finish within ${Math.round(options.timeoutMs / 1000)} s`,
              killed: true,
            },
          });
        if (onWindows && child.pid !== undefined) {
          void processTreeStopped(child.pid, execFile).then(stopped);
        } else {
          stopped();
        }
      },
      onWindows ? options.timeoutMs : options.timeoutMs + CLI_LOGIN_GRACE_MS,
    );

    // A CLI that exits before reading its input closes the pipe; the write
    // then fails with EPIPE, which must not surface as an uncaught error. A
    // writable stream emits 'error' at most once, so one listener is enough.
    child.stdin?.once('error', () => undefined);
    child.stdin?.end(options.input ?? '');
  });
}

/**
 * Why a run failed, in the CLI's words when it gave any: its JSON message,
 * else that it ran out of time, else the first line of stderr.
 */
function cliFailureOf(
  run: SfRun,
  document: SfDocument | undefined,
  command: string,
  timeoutMs: number,
): Error {
  const cliMessage = document?.message?.trim();
  if (cliMessage) return new Error(cliMessage);
  if (sfIsMissing({ ...run.failure, stderr: run.stderr })) {
    return new PanelWordedError(SF_CLI_MISSING_MESSAGE, { failure: { code: 'cliMissing' } });
  }
  if (run.failure?.killed) {
    return new PanelWordedError(`${command} did not finish within ${timeoutMs / 1000} s.`, {
      failure: { code: 'signInTimedOut', params: { seconds: timeoutMs / 1000 } },
    });
  }
  const firstStderrLine = withoutWebPage(run.stderr)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const said = firstStderrLine ?? run.failure?.message;
  if (said !== undefined) return new Error(said);
  return new PanelWordedError(`${command} failed without saying why.`, {
    failure: { code: 'signInNoReason' },
    reason: { code: 'cliNoReason' },
  });
}

/**
 * The fields of `sf org display --json` read of one org. A scratch org's carry
 * its Dev Hub's word (`devHubId`, `status`, `expirationDate`, `edition`) in
 * place of `connectedStatus`; no answer says whether the org is a sandbox, nor
 * the edition of an org that is not a scratch org, which `sf org list` read
 * from the CLI's own files.
 */
const cliDisplayResultSchema = z
  .object({
    id: z.string().min(1),
    username: z.string().min(1),
    instanceUrl: z.string().min(1),
    accessToken: z.string().nullish(),
    alias: z.string().nullish(),
    connectedStatus: z.string().nullish(),
    apiVersion: z.string().nullish(),
    devHubId: z.string().nullish(),
    status: z.string().nullish(),
    expirationDate: z.string().nullish(),
    edition: z.string().nullish(),
  })
  .loose();

/** The fields of a login result SandForge reads; the (redacted) token is not one of them. */
const cliLoginResultSchema = z
  .object({
    username: z.string().min(1),
    orgId: z.string().min(1),
    instanceUrl: z.string().min(1),
  })
  .loose();

/**
 * The org a `sf org login … --json` run authorized, or its failure as the CLI
 * worded it.
 *
 * stdout is read for three fields and never logged or quoted: with
 * `SF_TEMP_SHOW_SECRETS` set, the CLI prints the org's live access token in it.
 *
 * @param command - The command, for messages (`sf org login jwt`).
 * @param timeoutMs - How long the run was allowed, for the message when it ran out.
 * @param unread - Why the org could not be read back, for a run that printed nothing.
 */
function readLogin(
  run: SfRun,
  command: string,
  timeoutMs = CLI_LOGIN_TIMEOUT_MS,
  unread?: OrgReason,
): CliLogin {
  const document = sfDocumentOf(run.stdout);
  // A sign-in is never run again to be read: it may have gone through.
  if (!run.failure && run.stdout.trim() === '') {
    throw new PanelWordedError(
      `${command} ended without an error and printed nothing, so SandForge cannot tell which org ` +
        'it signed in to. If the sign-in went through, "Import from Salesforce CLI" adds the org.' +
        (unread === undefined ? '' : ` Reading the org back failed: ${unread.text}`),
      { failure: { code: 'signInOrgUnsaid', ...(unread ? { reason: unread } : {}) } },
    );
  }
  if (run.failure || document?.status !== 0) {
    throw cliFailureOf(run, document, command, timeoutMs);
  }

  const login = cliLoginResultSchema.safeParse(document.result);
  if (!login.success) {
    throw new PanelWordedError(`${command} succeeded but did not say which org it signed in to.`, {
      failure: { code: 'signInOrgUnsaid' },
    });
  }
  return {
    username: login.data.username,
    orgId: login.data.orgId,
    instanceUrl: login.data.instanceUrl,
  };
}

/**
 * Reduce a Salesforce instance URL to the origin passed to the CLI.
 *
 * This is the shell-injection defense for the login URL on Windows, where the
 * command goes through cmd.exe. Checking the hostname alone was not enough:
 * the path went into loginWeb's command string verbatim, so
 * `https://login.salesforce.com/"&calc&"` reached cmd.exe.
 * Only the origin of an https Salesforce login host — letters, digits, dots
 * and dashes — is ever returned.
 */
function toLoginOrigin(instanceUrl: string): string {
  const parsed = parseSalesforceLoginUrl(instanceUrl);
  if (!parsed.ok) {
    throw new Error(
      `Invalid instanceUrl: "${instanceUrl}" — expected an https:// Salesforce login host with no path (${parsed.reason})`,
    );
  }
  return parsed.origin;
}

/**
 * Extract the first valid JSON object or array from a raw string.
 * SF CLI may emit warnings, ANSI escape codes, or other text before JSON.
 */
function extractJson(raw: string): string {
  // Strip ANSI escape codes first (ESC[ ... m sequences)
  // eslint-disable-next-line no-control-regex -- Intentional ANSI escape code stripping
  const stripped = raw.replace(/\u001b\[[0-9;]*m/g, '');
  const start = stripped.search(/[{[]/);
  if (start === -1) {
    // What `sf` printed reaches the panel and the Output channel: without
    // the access tokens a CLI before 2.150 printed for each org.
    throw new Error(
      `No JSON found in output (${raw.length} chars): ${withoutSecrets(raw).slice(0, 200)}`,
    );
  }
  return stripped.slice(start);
}

/** An `sf` run that ended without an error and printed nothing on stdout. */
interface BlankRun {
  /** How long it ran, in ms. */
  ms: number;
  /** Its stdout as read, blank. */
  stdout: string;
  stderr: string;
}

/**
 * Whether a blank run lasted as long as it was allowed. Node then ends it
 * without an error when its shell had already exited 0 and another process
 * still held the pipe: `exec`'s timer destroys the pipes, finds the shell
 * gone, and calls back with what had come through (child_process
 * `exithandler` checks the exit code and signal, not the timer).
 */
function reachedLimit(run: BlankRun, timeoutMs: number): boolean {
  return run.ms >= timeoutMs - 500;
}

/**
 * Everything the Output channel says of a blank `sf org list`: each run's
 * duration, exit and sizes, which `sf` and `node` this window's shell finds,
 * what its `sf --version` printed, the folder sf runs from and the variables
 * that matter, by name. What tells the causes apart:
 *
 * - another `sf` or `node` than a terminal of the window finds;
 * - a CLI that wrote to the file but not to the pipe: its output is lost on
 *   the pipe only;
 * - a run that reached its limit: Node ends a run without an error when its
 *   shell had already exited 0 and another process still held the pipe
 *   (child_process `exithandler`), so nothing had come through yet;
 * - a file as empty as the pipe, and an `sf --version` that printed nothing
 *   either: no output reaches the extension from this CLI at all.
 */
function blankOrgListReport(
  first: BlankRun,
  second: FileRun,
  location: SfLocation,
  version: string | undefined,
  timeoutMs: number,
): string {
  const firstSaid = quoted(first.stderr);
  const list = (paths: string[]): string => (paths.length > 0 ? paths.join(' | ') : 'none');
  return [
    `first run: ${seconds(first.ms)} s of the ${timeoutMs / 1000} s allowed` +
      (reachedLimit(first, timeoutMs) ? ' (it reached the limit)' : '') +
      `, exit code 0, stdout ${first.stdout.length} chars, stderr ${first.stderr.length} chars` +
      (firstSaid ? ` ("${firstSaid}")` : ''),
    `run with its output sent to files: ${fileRunSaid(second)}`,
    location.failure
      ? `the search for sf could not run: ${location.failure}`
      : `sf found: ${list(location.sf)}; node found: ${list(location.node)}`,
    `sf --version: ${version === undefined ? 'not run' : version === '' ? 'printed nothing' : `"${version}"`}`,
    `sf runs from: ${withoutPersonalDetails(process.cwd())}`,
    `variables ${describeSfVariables()}`,
  ].join('; ');
}

/**
 * What to say of an `sf org list --json` that ended without an error and
 * printed nothing, which a CLI never does, even once its output was sent to a
 * file: the `sf` this window runs and what it printed, in the words of the
 * terminal the user can compare it from. Seen on two Windows laptops, where
 * "No JSON found in output (0 chars)" said neither.
 *
 * `where` alone is PowerShell's `Where-Object`, which prints nothing: a
 * Windows terminal is asked for `where.exe`.
 */
function emptyOrgListMessage(
  first: BlankRun,
  second: FileRun,
  location: SfLocation,
  version: string | undefined,
  timeoutMs: number,
): string {
  const said = quoted(first.stderr);
  const which = process.platform === 'win32' ? 'where.exe sf' : 'which -a sf';
  const folders = sfInstallsIn(location);
  const runs = location.runs
    ? `This window runs ${location.runs}${
        folders > 1 ? ` (sf is found in ${folders} folders of its PATH)` : ''
      }`
    : location.failure
      ? `${which} could not run in this window (${location.failure.slice(0, 200)})`
      : `${which} finds no sf this window can run`;
  const versionSaid =
    version === undefined
      ? ''
      : version === ''
        ? ', and its sf --version printed nothing either'
        : `, and its sf --version says ${version}`;
  return (
    `sf org list --json ended without an error and printed nothing${
      said ? ` (it said: ${said})` : ''
    }, so there are no orgs to read. It ran ${seconds(first.ms)} s${
      reachedLimit(first, timeoutMs) ? `, its ${timeoutMs / 1000} s limit,` : ''
    } and exited with code 0. Run again with its output sent to a file, it ` +
    `${fileRunSaid(second)}. ${runs}${versionSaid}. ` +
    `In a terminal of this window, run sf org list --json and ${which}: another first line ` +
    'there means VS Code runs another sf than the terminal. Details in View > Output > SandForge.'
  );
}

/**
 * One org entry of `sf org list --json`, as the CLI writes it, or what
 * `sf org display --json` says of one org ({@link SfdxBridge.findOrg}).
 *
 * The flag is `isScratch`: an `isScratchOrg` key was read here that no entry
 * carries, so a scratch org was typed from `isSandbox` alone and came in as
 * Production. `orgEdition` is the edition ("Developer Edition"); `name`, read
 * as the edition before, is the org's own name.
 */
export interface SfdxOrgEntry {
  orgId: string;
  username: string;
  alias?: string;
  instanceUrl: string;
  /**
   * The org's token, or the placeholder CLI 2.150 prints in its place: see
   * {@link isUsableAccessToken}.
   */
  accessToken?: string;
  /**
   * The CLI's reachability verdict. Written on the orgs it pings, not on the
   * entries of the `scratchOrgs` bucket, which carry `status` instead.
   */
  connectedStatus?: string;
  isSandbox?: boolean;
  isScratch?: boolean;
  /** Scratch entries: the Dev Hub's word on the org ("Active", "Expired"…). */
  status?: string;
  /** Scratch entries: whether the org is past its expiration date. */
  isExpired?: boolean;
  /** Scratch entries: the day the org expires, `YYYY-MM-DD`. */
  expirationDate?: string;
  instanceApiVersion?: string;
  orgEdition?: string;
  /** The org's own name (`Organization.Name`), as the CLI lists it. */
  name?: string;
  /** A display alone: the CLI could not renew the session, whose stored token it shows. */
  notRenewed?: true;
}

/**
 * Whether an entry is an org the CLI can still reach.
 *
 * A pinged org says so in `connectedStatus`. The `scratchOrgs` bucket carries
 * no such key: its entries hold the Dev Hub's `status` and an `isExpired`
 * flag, and requiring "Connected" of them dropped every scratch org from an
 * import, active ones included.
 */
function isUsable(entry: SfdxOrgEntry): boolean {
  if (entry.connectedStatus !== undefined) return entry.connectedStatus === 'Connected';
  return entry.isScratch === true && entry.status === 'Active' && entry.isExpired !== true;
}

/**
 * Why the CLI's entry is not an org it can reach: what its ping answered, or
 * what its Dev Hub says of a scratch org.
 */
function notUsableReason(entry: SfdxOrgEntry): OrgReason {
  const { connectedStatus, isScratch, isExpired, status, expirationDate } = entry;
  if (connectedStatus !== undefined) {
    return (
      notOpenedReason(connectedStatus) ?? {
        text: `the CLI reports ${connectedStatus}`,
        code: 'cliStatus',
        params: { status: connectedStatus },
      }
    );
  }
  if (isScratch !== true) {
    return { text: 'the CLI did not say it is connected', code: 'notSaidConnected' };
  }
  if (isExpired === true || status === 'Expired') {
    return expirationDate
      ? {
          text: `a scratch org that expired on ${expirationDate}`,
          code: 'scratchExpired',
          params: { date: expirationDate },
        }
      : { text: 'a scratch org that expired', code: 'scratchExpiredUndated' };
  }
  return status
    ? {
        text: `a scratch org its Dev Hub reports ${status}`,
        code: 'scratchStatus',
        params: { status },
      }
    : { text: 'a scratch org its Dev Hub reports without a status', code: 'scratchNoStatus' };
}

/** Result of importing orgs from SF CLI */
export interface SfdxImportResult {
  org: SalesforceOrg;
  credentials: ConnectionConfig;
}

/** Reads, through the CLI, a live access token for one of the users it holds. */
export type CliTokenReader = (
  username: string,
  /** What `sf org display` has just shown of that user, not to be asked again. */
  shown?: { instanceUrl: string },
) => Promise<CliCredentials>;

/** A session of one org, as the org is asked what it is with. */
export interface OrgSession {
  instanceUrl: string;
  accessToken: string;
  apiVersion?: string;
}

/** Asks one org whether it is a sandbox, and its edition when it is not. */
export type OrgKindReader = (
  session: OrgSession,
) => Promise<Pick<TypedTarget, 'sandbox' | 'edition'>>;

/**
 * The org's own answer (`typeTarget`): `IsSandbox`, then the edition of an org
 * that is not a sandbox. Two queries of the org signed in to, and of no other.
 */
async function readKindFromTheOrg(session: OrgSession): Promise<TypedTarget> {
  // Lazy boundary — see jsforceEntry.ts, which proxiedConnection imports.
  const conn = await proxiedConnection({
    instanceUrl: session.instanceUrl,
    accessToken: session.accessToken,
    ...(session.apiVersion ? { version: session.apiVersion } : {}),
  });
  return typeTarget(conn);
}

/**
 * An org the CLI lists that an import leaves out: one it lists as connected
 * but gave no access token for (`noToken`), or one it cannot reach — a ping
 * that failed, a login that ended, a scratch org past its date
 * (`notConnected`).
 */
export interface SfdxUnreadableOrg {
  username: string;
  alias?: string;
  orgId: string;
  /** Why, as the failed read, or the CLI's listing, worded it. */
  reason: string;
  /** The same as the panel says it, in the interface language when it has a code. */
  said?: OrgReason;
  /** Which of the two; `noToken` when absent. */
  why?: 'noToken' | 'notConnected';
}

/** What looking one user up found: its org, or why it is left out. */
type OrgLookUp = { found: SfdxImportResult } | { unreadable: SfdxUnreadableOrg };

/** Run `tasks` with at most `limit` in flight; the results come back in the tasks' order. */
async function inPool<T>(tasks: ReadonlyArray<() => Promise<T>>, limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

/** The org a CLI login authorized, as its `--json` result names it. */
export interface CliLogin {
  username: string;
  orgId: string;
  instanceUrl: string;
}

/** What `sf org login jwt` needs. */
export interface JwtLoginRequest {
  username: string;
  /** Consumer key of the app holding the certificate. */
  clientId: string;
  /**
   * Absolute path of the private key. It goes to the CLI as one argument and
   * the CLI reads the key; SandForge never opens the file.
   */
  keyFile: string;
  /** Login host the token is asked from (production, sandbox or My Domain). */
  loginUrl: string;
  alias?: string;
}

/** A session obtained outside the CLI, to be kept by it from now on. */
export interface RefreshTokenLoginRequest {
  /** Consumer key the refresh token was issued to. */
  clientId: string;
  refreshToken: string;
  /** The org's https origin. */
  instanceUrl: string;
  alias?: string;
}

/**
 * Bridge to Salesforce CLI (sf).
 * Executes sf commands, parses output, and maps to SandForge types.
 */
export class SfdxBridge {
  /**
   * @param readToken - Reads a live token for an org whose listed one is
   *   hidden; by default the CLI refresh the connection helper recovers an
   *   expired session with.
   * @param readKind - Asks the org {@link findOrg} found what it is; by
   *   default, its Organization record.
   * @param homeDir - The home directory whose `.sfdx` folder the CLI keeps
   *   its orgs in; the user's own by default.
   * @param askOrg - Asks an org whether it takes a session the CLI said it
   *   could not renew; by default, with one call to it.
   */
  constructor(
    private readonly readToken: CliTokenReader = refreshTokenViaCli,
    private readonly readKind: OrgKindReader = readKindFromTheOrg,
    private readonly homeDir: () => string = homedir,
    private readonly askOrg: HeldSessionAsk = askTheOrg,
  ) {}

  /**
   * The orgs the CLI holds, read from its own files (`listCliOrgs`): no
   * process is started and no org is called. What an import lists to choose
   * from. Never throws.
   */
  async listOrgsOnFile(): Promise<CliOrgOnFile[]> {
    return listCliOrgs(this.homeDir());
  }

  /**
   * The first line `sf --version` last printed here, '' when it printed
   * nothing; undefined before it ran. Kept for what a blank `sf org list`
   * says: on a laptop where the import read nothing, this check passed on an
   * exit code alone, and which CLI and which Node answered went unsaid.
   */
  private versionAnswer: string | undefined;

  /** The `sf --version` in flight, or the one that found the CLI; none after one that did not. */
  private cliCheck: Promise<boolean> | undefined;

  /**
   * Whether the CLI is there to run. Asked by every screen, import and
   * sign-in, each with a start of `sf` of its own: those that ask at once
   * share one, and a yes is kept until a run of `sf` gives no answer. A no is
   * not kept: the next one to ask may have installed it.
   */
  async isCliAvailable(): Promise<boolean> {
    this.cliCheck ??= this.cliStarts().then((starts) => {
      if (!starts) this.cliCheck = undefined;
      return starts;
    });
    return this.cliCheck;
  }

  /** Whether the last `sf --version` ran out of its time, where a missing `sf` fails at once. */
  private versionTimedOut = false;

  /**
   * Verify that sf CLI is available on PATH. Given 30 s: on a managed laptop,
   * `sf --version` took 13 s started by the editor, and a CLI that answered
   * past 10 s was said to be missing.
   */
  private async cliStarts(): Promise<boolean> {
    this.versionTimedOut = false;
    try {
      const { stdout } = await execAsync('sf --version', { timeout: CLI_VERSION_TIMEOUT_MS });
      this.versionAnswer = quoted(stdout) ?? '';
      return true;
    } catch (err: unknown) {
      this.versionTimedOut = (err as SfFailure | undefined)?.killed === true;
      return false;
    }
  }

  /**
   * Whether the CLI the last {@link isCliAvailable} did not reach is there but
   * slow: its run reached its limit. Told apart from a CLI that is not found,
   * which the person has to install.
   */
  cliTimedOut(): boolean {
    return this.versionTimedOut;
  }

  /**
   * The first line `sf --version` printed at the last {@link isCliAvailable},
   * without personal details: '' when it printed nothing, undefined before
   * it ran. Read by "Report this run", which then starts no CLI of its own.
   */
  cliVersionLine(): string | undefined {
    return this.versionAnswer;
  }

  /**
   * The orgs `sf org list --json` lists as connected, deduped by org id, each
   * with an access token that can be used.
   *
   * The CLI now prints a placeholder where each token was. Stored as the
   * token, it failed the first call made with it, and the org worked only once
   * the connection helper had refreshed it through the CLI. Such an org has
   * its token read from the CLI here, a few orgs at a time, before anything is
   * stored; an org the CLI gives no token for is left out and reported.
   *
   * An org the CLI cannot reach — what its ping answered, a scratch org past
   * its date — is left out and reported too, with the CLI's words: it was
   * dropped without one, and an import that found nothing else said the CLI
   * "holds no connected org yet". Kept apart before the orgs are deduped, so
   * a user of an org the CLI cannot reach no longer hides another user of
   * the same org that it can.
   *
   * @param onUnreadable - Told of each org left out, and why.
   */
  async listOrgs(onUnreadable?: (org: SfdxUnreadableOrg) => void): Promise<SfdxImportResult[]> {
    const entries = await this.readOrgEntries();
    const connected = this.dedupeByOrgId(entries.filter((entry) => isUsable(entry)));
    const reachable = new Set(connected.map((entry) => entry.orgId));
    for (const entry of this.dedupeByOrgId(entries.filter((e) => !isUsable(e)))) {
      if (reachable.has(entry.orgId)) continue;
      const said = notUsableReason(entry);
      onUnreadable?.({
        username: entry.username,
        ...(entry.alias ? { alias: entry.alias } : {}),
        orgId: entry.orgId,
        reason: said.text,
        said,
        why: 'notConnected',
      });
    }
    const outcomes = await inPool(
      connected.map((entry) => async (): Promise<{ entry: SfdxOrgEntry; failed?: unknown }> => {
        try {
          return { entry: await this.withUsableToken(entry) };
        } catch (err: unknown) {
          return { entry, failed: err };
        }
      }),
      TOKEN_READS_AT_ONCE,
    );

    const imported: SfdxImportResult[] = [];
    for (const { entry, failed } of outcomes) {
      if (failed === undefined) {
        imported.push(this.mapToSalesforceOrg(entry));
      } else {
        onUnreadable?.({
          username: entry.username,
          alias: entry.alias,
          orgId: entry.orgId,
          reason: extractErrorMessage(failed),
          said: orgReasonOf(failed),
          ...(failed instanceof HeldSessionError ? { why: 'notConnected' } : {}),
        });
      }
    }
    return imported;
  }

  /**
   * The org the CLI holds for `username`, mapped as {@link listOrgs} maps it,
   * or undefined when the CLI does not hold that user or cannot reach its org.
   *
   * Read with `sf org display --target-org <username> --json`, which calls
   * that org alone. A sign-in read the user back from `sf org list`, which
   * calls every org the CLI holds — production and client orgs included — to
   * keep one. The display names the user asked for, so no other user of the
   * same org can be taken for it either.
   *
   * The display does not say whether the org is a sandbox, nor the edition of
   * one that is not a scratch org: the org itself is asked
   * ({@link OrgKindReader}). One that will not say is typed as the guard
   * reads such an org, production.
   *
   * @throws When the CLI holds the user but gives no access token for it, or
   *   fails for another reason than not holding it; the message says why.
   */
  async findOrg(username: string): Promise<SfdxImportResult | undefined> {
    const shown = await this.displayOrg(username);
    if (!shown || !isUsable(shown)) return undefined;
    let entry: SfdxOrgEntry;
    try {
      entry = await this.withUsableToken(shown, { instanceUrl: shown.instanceUrl });
    } catch (err: unknown) {
      const gave =
        err instanceof HeldSessionError
          ? `has no session for ${shown.username} that its org takes`
          : `gave no access token for ${shown.username}`;
      throw new PanelWordedError(`The Salesforce CLI ${gave}: ${extractErrorMessage(err)}`, {
        reason: orgReasonOf(err),
      });
    }
    return this.mapToSalesforceOrg(await this.typedByTheOrg(entry));
  }

  /**
   * The orgs of `usernames`, each found as {@link findOrg} finds one — its own
   * `sf org display`, which calls that org and no other — in the order asked,
   * one per org. An import of the orgs a user ticked runs on it: `sf org
   * list`, which {@link listOrgs} reads, calls every org the CLI holds, those
   * left unticked included.
   *
   * A few orgs at a time, as {@link listOrgs} reads tokens: each org costs a
   * display and a token read, each a Node process of the CLI's, and the list
   * starts with every scratch org, sandbox and Developer Edition ticked. One
   * after the other, some twenty orgs outran the page's wait, which then said
   * the import had failed while it went on saving.
   *
   * A user the CLI does not hold, cannot reach — a scratch org past its date
   * among them — or gives no token for is left out and reported, as
   * {@link listOrgs} reports one, with the CLI's words.
   *
   * @param onUnreadable - Told of each user left out, and why.
   */
  async findOrgs(
    usernames: readonly string[],
    onUnreadable?: (org: SfdxUnreadableOrg) => void,
  ): Promise<SfdxImportResult[]> {
    const outcomes = await inPool(
      usernames.map((username) => () => this.lookUpOrg(username)),
      TOKEN_READS_AT_ONCE,
    );
    const found: SfdxImportResult[] = [];
    const orgIds = new Set<string>();
    for (const outcome of outcomes) {
      if ('unreadable' in outcome) {
        onUnreadable?.(outcome.unreadable);
      } else if (!orgIds.has(outcome.found.org.orgId)) {
        orgIds.add(outcome.found.org.orgId);
        found.push(outcome.found);
      }
    }
    return found;
  }

  /** {@link findOrg} of one user, or why it found nothing, said as an import reports it. */
  private async lookUpOrg(username: string): Promise<OrgLookUp> {
    const leftOut = (
      reason: string,
      said: OrgReason,
      why: SfdxUnreadableOrg['why'],
      entry?: SfdxOrgEntry,
    ): { unreadable: SfdxUnreadableOrg } => ({
      unreadable: {
        username: entry?.username ?? username,
        ...(entry?.alias ? { alias: entry.alias } : {}),
        orgId: entry?.orgId ?? '',
        reason,
        said,
        why,
      },
    });
    let shown: SfdxOrgEntry | undefined;
    try {
      shown = await this.displayOrg(username);
    } catch (err: unknown) {
      // No sf, or one that prints nothing, is so for every org: said once.
      if (err instanceof SfNoAnswerError && err.why !== 'timeout') throw err;
      // An sf out of its time said nothing of the org, whose login may stand.
      const why = err instanceof SfNoAnswerError ? 'noToken' : 'notConnected';
      return leftOut(extractErrorMessage(err), orgReasonOf(err), why);
    }
    if (!shown) {
      const text = 'the Salesforce CLI no longer holds this user';
      return leftOut(text, { text, code: 'userGone' }, 'notConnected');
    }
    if (!isUsable(shown)) {
      const said = notUsableReason(shown);
      return leftOut(said.text, said, 'notConnected', shown);
    }
    let entry: SfdxOrgEntry;
    try {
      entry = await this.withUsableToken(shown, { instanceUrl: shown.instanceUrl });
    } catch (err: unknown) {
      const why = err instanceof HeldSessionError ? 'notConnected' : 'noToken';
      return leftOut(extractErrorMessage(err), orgReasonOf(err), why, shown);
    }
    return { found: this.mapToSalesforceOrg(await this.typedByTheOrg(entry)) };
  }

  /**
   * `sf org display --target-org <username> --json`, as an org entry; undefined
   * when the CLI holds no such user.
   */
  private async displayOrg(username: string): Promise<SfdxOrgEntry | undefined> {
    // The same characters ConnectionHelper accepts of a username it hands the
    // CLI, and no leading dash, which the CLI would read as a flag.
    if (!/^[\w.@+-]+$/.test(username) || username.startsWith('-')) {
      throw new Error(`Invalid username format: "${username}"`);
    }
    const run = await askSf(['org', 'display', '--target-org', username, '--json']).catch(
      (err: unknown) => {
        this.cliCheck = undefined;
        throw err;
      },
    );
    const document = sfDocumentOf(run.stdout);
    if (document?.name === 'NamedOrgNotFoundError') return undefined;
    if (run.failure || document?.status !== 0) {
      throw cliFailureOf(run, document, 'sf org display', SF_READ_TIMEOUT_MS);
    }
    const shown = cliDisplayResultSchema.safeParse(document.result);
    if (!shown.success) {
      throw new PanelWordedError('sf org display succeeded but did not say which org it shows.', {
        reason: { code: 'cliUnreadable' },
      });
    }
    const org = shown.data;
    const scratch = typeof org.devHubId === 'string' && org.devHubId !== '';
    return {
      orgId: org.id,
      username: org.username,
      instanceUrl: org.instanceUrl,
      ...(org.alias ? { alias: org.alias } : {}),
      ...(org.accessToken ? { accessToken: org.accessToken } : {}),
      ...(org.connectedStatus ? { connectedStatus: org.connectedStatus } : {}),
      ...(org.apiVersion ? { instanceApiVersion: org.apiVersion } : {}),
      ...(scratch ? { isScratch: true } : {}),
      ...(scratch && org.status ? { status: org.status } : {}),
      ...(scratch && org.expirationDate ? { expirationDate: org.expirationDate } : {}),
      ...(scratch && org.edition ? { orgEdition: org.edition } : {}),
      ...(sessionNotRenewed(document) ? { notRenewed: true as const } : {}),
    };
  }

  /**
   * `entry` with what the org says it is: a sandbox or not, and the edition
   * of one that is not. A scratch org is one by its Dev Hub's word already.
   * An org that cannot be asked keeps what the display said, which types it
   * a production org — as the guard reads one it cannot tell. One that does
   * not answer within {@link KIND_READ_TIMEOUT_MS} is one that cannot be
   * asked: the read had no deadline, and an org that held the connection
   * open held its import, and the launcher's line, with it.
   */
  private async typedByTheOrg(entry: SfdxOrgEntry): Promise<SfdxOrgEntry> {
    if (entry.isScratch === true || entry.accessToken === undefined) return entry;
    try {
      const kind = await withDeadline(
        this.readKind({
          instanceUrl: entry.instanceUrl,
          accessToken: entry.accessToken,
          ...(entry.instanceApiVersion ? { apiVersion: entry.instanceApiVersion } : {}),
        }),
        KIND_READ_TIMEOUT_MS,
        `the org did not say what it is within ${KIND_READ_TIMEOUT_MS / 1000} s`,
      );
      return {
        ...entry,
        isSandbox: kind.sandbox,
        ...(kind.edition ? { orgEdition: kind.edition } : {}),
      };
    } catch {
      return entry;
    }
  }

  /**
   * The org a sign-in's `run` authorized ({@link readLogin}). One that ended
   * without an error and whose answer came through no pipe did sign in: its
   * org is read back by the name the sign-in gave it.
   *
   * @param name - The alias given to the org, or the user signed in as, when known.
   */
  private async signedIn(
    run: SfRun,
    command: string,
    name: string | undefined,
    timeoutMs?: number,
  ): Promise<CliLogin> {
    let unread: OrgReason | undefined;
    if (run.stdout.trim() === '') {
      // Or there may be no CLI any more: the next check asks for it again.
      this.cliCheck = undefined;
      const shown =
        run.failure || !name
          ? undefined
          : await this.displayOrg(name).catch((err: unknown) => {
              // Said after what to do: alone, it hid that the sign-in may have gone through.
              unread = orgReasonOf(err);
              return undefined;
            });
      if (shown) {
        return { username: shown.username, orgId: shown.orgId, instanceUrl: shown.instanceUrl };
      }
    }
    return readLogin(run, command, timeoutMs, unread);
  }

  /**
   * Sign in with the JWT bearer flow: `sf org login jwt --json`.
   *
   * The key file's path is one argv entry and nothing else: SandForge does
   * not open, read, copy or log the file. The CLI reads the key, signs the
   * token and keeps the org, signing a new token whenever the session runs out.
   *
   * @returns The org the CLI signed in to.
   * @throws With the CLI's own message when it refuses.
   */
  async loginJwt(request: JwtLoginRequest): Promise<CliLogin> {
    const args = [
      { value: 'org', role: 'command' },
      { value: 'login', role: 'command' },
      { value: 'jwt', role: 'command' },
      { value: '--username', role: 'flag' },
      { value: request.username, role: 'username' },
      { value: '--jwt-key-file', role: 'flag' },
      { value: request.keyFile, role: 'private key file path' },
      { value: '--client-id', role: 'flag' },
      { value: request.clientId, role: 'consumer key' },
      { value: '--instance-url', role: 'flag' },
      { value: toLoginOrigin(request.loginUrl), role: 'login URL' },
    ];
    if (request.alias) {
      args.push({ value: '--alias', role: 'flag' }, { value: request.alias, role: 'alias' });
    }
    args.push({ value: '--json', role: 'flag' });
    return this.signedIn(
      await runSf(args, { timeoutMs: CLI_LOGIN_TIMEOUT_MS }),
      'sf org login jwt',
      request.username,
    );
  }

  /**
   * Hand a session SandForge obtained itself to the CLI:
   * `sf org login sfdx-url --sfdx-url-stdin --json`, with the authorization
   * URL written to its stdin.
   *
   * The refresh token travels through the pipe only — never a command line, a
   * file or a log. From then on the CLI refreshes the session like any other
   * it holds, which is what SandForge's own token refresh relies on.
   *
   * @returns The org the CLI signed in to.
   * @throws With the CLI's own message when it refuses the session.
   */
  async loginWithRefreshToken(request: RefreshTokenLoginRequest): Promise<CliLogin> {
    // Checked here rather than left to the CLI: a character outside its
    // pattern would shift the URL's fields, and its error would not say which.
    if (!SFDX_AUTH_URL_PART.test(request.clientId)) {
      throw new Error('The consumer key holds characters the Salesforce CLI does not accept.');
    }
    if (!SFDX_AUTH_URL_PART.test(request.refreshToken)) {
      throw new Error(
        'Salesforce issued a refresh token the Salesforce CLI cannot store (unexpected characters).',
      );
    }
    const host = new URL(toLoginOrigin(request.instanceUrl)).host;
    const args = [
      { value: 'org', role: 'command' },
      { value: 'login', role: 'command' },
      { value: 'sfdx-url', role: 'command' },
    ];
    if (request.alias) {
      args.push({ value: '--alias', role: 'flag' }, { value: request.alias, role: 'alias' });
    }
    // Last, and with no value: the documented way to have the CLI read stdin.
    args.push({ value: '--json', role: 'flag' }, { value: '--sfdx-url-stdin', role: 'flag' });
    const input = `force://${request.clientId}::${request.refreshToken}@${host}\n`;
    return this.signedIn(
      await runSf(args, { timeoutMs: CLI_LOGIN_TIMEOUT_MS, input }),
      'sf org login sfdx-url',
      request.alias,
    );
  }

  /** Every org entry of `sf org list --json`, from every bucket, before any dedupe. */
  private async readOrgEntries(): Promise<SfdxOrgEntry[]> {
    const command = 'sf org list --json';
    const started = Date.now();
    let stdout: string;
    let stderr = '';
    try {
      const result = await execAsync(command, { timeout: ORG_LIST_TIMEOUT_MS });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (err: unknown) {
      // SF CLI returns non-zero exit code on some errors but still outputs JSON
      const execErr = err as ExecError;
      stdout = String(execErr.stdout ?? '');
      if (!stdout) {
        this.cliCheck = undefined;
        throw new Error(`SF CLI failed with no output: ${withoutSecrets(execErr.message)}`);
      }
    }
    if (stdout.trim() === '') {
      stdout = await this.rereadBlankOrgList(command, { ms: Date.now() - started, stdout, stderr });
    }

    const jsonStr = extractJson(stdout);
    let parsed: {
      result: {
        nonScratchOrgs?: SfdxOrgEntry[];
        scratchOrgs?: SfdxOrgEntry[];
        sandboxes?: SfdxOrgEntry[];
        other?: SfdxOrgEntry[];
        devHubs?: SfdxOrgEntry[];
      };
    };
    try {
      parsed = JSON.parse(jsonStr) as typeof parsed;
    } catch (parseErr: unknown) {
      throw new Error(
        `Failed to parse SF CLI JSON: ${parseErr instanceof Error ? parseErr.message : parseErr}. ` +
          `Output starts with: ${withoutSecrets(stdout).slice(0, 300)}`,
      );
    }

    // SF CLI v2 returns orgs in multiple buckets: nonScratchOrgs, scratchOrgs, sandboxes, other, devHubs
    return [
      ...(parsed.result?.nonScratchOrgs ?? []),
      ...(parsed.result?.scratchOrgs ?? []),
      ...(parsed.result?.sandboxes ?? []),
      ...(parsed.result?.other ?? []),
      ...(parsed.result?.devHubs ?? []),
    ];
  }

  /**
   * The output of an `sf org list --json` that ended without an error and
   * printed nothing, read a second time from a file it was sent to; or, when
   * that file is blank too, an error that says which `sf` this window runs
   * and what it printed.
   *
   * On a Windows laptop the same command printed 40 KB in a terminal of the
   * window and nothing here. Either way the Output channel gets every fact
   * that tells the causes apart ({@link blankOrgListReport}).
   */
  private async rereadBlankOrgList(command: string, first: BlankRun): Promise<string> {
    const second = await readThroughFiles(command, ORG_LIST_TIMEOUT_MS);
    const location = await locateSf();
    const report = blankOrgListReport(
      first,
      second,
      location,
      this.versionAnswer,
      ORG_LIST_TIMEOUT_MS,
    );
    if (second.stdout.trim() !== '') {
      logger.warn(
        `${command} printed nothing on its pipe; what it wrote to a file was read instead. ${report}`,
      );
      return second.stdout;
    }
    logger.warn(`${command} printed nothing, on its pipe or to a file. ${report}`);
    throw new Error(
      emptyOrgListMessage(first, second, location, this.versionAnswer, ORG_LIST_TIMEOUT_MS),
    );
  }

  /**
   * Sign in through the browser: `sf org login web --json`.
   *
   * @param signal - Aborted when the person cancels: `sf` is ended, whole.
   * @returns The org the CLI signed in to. `sf org list` sorts every org the
   *   CLI holds by alias, so only this answer names the one just authorized.
   * @throws With the CLI's own message when the sign-in fails or runs out of time.
   */
  async loginWeb(alias: string, instanceUrl: string, signal?: AbortSignal): Promise<CliLogin> {
    // The same characters the payload schema allows, checked again where the
    // alias reaches a command line.
    if (alias && !/^[\w.-]+$/.test(alias)) {
      throw new PanelWordedError(`Invalid alias format: "${alias}"`, {
        failure: { code: 'aliasRefused', params: { alias } },
      });
    }
    const args = [
      { value: 'org', role: 'command' },
      { value: 'login', role: 'command' },
      { value: 'web', role: 'command' },
      { value: '--instance-url', role: 'flag' },
      { value: toLoginOrigin(instanceUrl), role: 'login URL' },
    ];
    if (alias) {
      args.push({ value: '--alias', role: 'flag' }, { value: alias, role: 'alias' });
    }
    args.push({ value: '--json', role: 'flag' });
    const words = args.map((arg) =>
      process.platform === 'win32' ? quoteForCmd(arg.value, arg.role) : arg.value,
    );
    return this.signedIn(
      await runBrowserLogin(words, { timeoutMs: CLI_WEB_LOGIN_TIMEOUT_MS, signal }),
      'sf org login web',
      alias,
      CLI_WEB_LOGIN_TIMEOUT_MS,
    );
  }

  private dedupeByOrgId(entries: SfdxOrgEntry[]): SfdxOrgEntry[] {
    const map = new Map<string, SfdxOrgEntry>();
    for (const entry of entries) {
      if (entry.orgId && !map.has(entry.orgId)) {
        map.set(entry.orgId, entry);
      }
    }
    return Array.from(map.values());
  }

  /**
   * `entry` holding a token that can be used: its own, or one read from the
   * CLI when the listing hides it. One the CLI could not renew is taken only
   * where the org takes it ({@link sessionTheOrgTakes}).
   *
   * @throws When the CLI gives none, or one the org does not take; the message says why.
   */
  private async withUsableToken(
    entry: SfdxOrgEntry,
    shown?: { instanceUrl: string },
  ): Promise<SfdxOrgEntry> {
    const readAgain = (): Promise<CliCredentials> =>
      shown ? this.readToken(entry.username, shown) : this.readToken(entry.username);
    const { accessToken } = entry;
    if (isUsableAccessToken(accessToken) && entry.notRenewed !== true) return entry;
    let live: CliCredentials = isUsableAccessToken(accessToken)
      ? { accessToken, notRenewed: true }
      : await readAgain();
    if (live.notRenewed === true && isUsableAccessToken(live.accessToken)) {
      const held = {
        instanceUrl: live.instanceUrl ?? entry.instanceUrl,
        accessToken: live.accessToken,
        ...(entry.instanceApiVersion ? { apiVersion: entry.instanceApiVersion } : {}),
        ...(entry.isScratch === true ? { scratch: true as const } : {}),
      };
      live = await sessionTheOrgTakes(held, readAgain, this.askOrg);
    }
    if (!isUsableAccessToken(live.accessToken)) {
      throw new PanelWordedError('the Salesforce CLI showed no usable access token', {
        reason: { code: 'noToken' },
      });
    }
    // The token goes with the instance it was read for, which the CLI reports
    // afresh; the listed URL is the one its auth file held.
    return {
      ...entry,
      accessToken: live.accessToken,
      instanceUrl: live.instanceUrl ?? entry.instanceUrl,
    };
  }

  private mapToSalesforceOrg(entry: SfdxOrgEntry): SfdxImportResult {
    // Typed by the one rule every guard reads (`orgTypeOf`): a Developer
    // Edition org says `isSandbox` false and was imported as a production org,
    // red, asked about before every write and refused every cleanup.
    const orgType = orgTypeOf({
      isScratch: entry.isScratch,
      isSandbox: entry.isSandbox,
      edition: entry.orgEdition,
    });
    const { safetyTier, color } = orgRegistrationOf(orgType);

    const org: SalesforceOrg = {
      id: entry.orgId,
      alias: entry.alias || entry.username,
      username: entry.username,
      // What names the org when the CLI holds no alias for it, in place of
      // the username the alias then holds.
      ...(typeof entry.name === 'string' && entry.name.trim() !== ''
        ? { organizationName: entry.name.trim() }
        : {}),
      instanceUrl: entry.instanceUrl,
      orgId: entry.orgId,
      orgType,
      authMethod: 'sfdx_import',
      safetyTier,
      appearance: {
        color,
        icon: 'cloud',
        position: 0,
      },
      metadata: {
        apiVersion: entry.instanceApiVersion ?? SF_LIMITS.DEFAULT_API_VERSION,
        edition: entry.orgEdition ?? '',
        // Kept so a check made after that day can tell a deleted scratch org
        // without asking the CLI for a token it no longer has.
        ...(orgType === 'Scratch' && entry.expirationDate
          ? { expirationDate: entry.expirationDate }
          : {}),
      },
      status: 'connected',
      lastConnected: new Date().toISOString(),
      tags: [],
    };

    const credentials: ConnectionConfig = {
      loginUrl: entry.instanceUrl,
      accessToken: entry.accessToken,
      instanceUrl: entry.instanceUrl,
      username: entry.username,
    };

    return { org, credentials };
  }
}
