import type { SalesforceOrg, ConnectionConfig } from '@sandforge/shared';
import {
  SF_LIMITS,
  orgRegistrationOf,
  orgTypeOf,
  parseSalesforceLoginUrl,
} from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { withoutSecrets } from '../common/withoutSecrets.js';
import { typeTarget } from '../precheck/orgKindLive.js';
import type { TypedTarget } from '../precheck/orgKindLive.js';
import { isUsableAccessToken, refreshTokenViaCli, withDeadline } from './ConnectionHelper.js';
import type { CliCredentials } from './ConnectionHelper.js';
import {
  describeSfVariables,
  firstLineOf,
  locateSf,
  sfChildEnv,
  withoutPersonalDetails,
} from './sfEnvironment.js';
import type { SfLocation } from './sfEnvironment.js';
import { readOutputFiles } from './sfOutputFiles.js';
import { homedir } from 'node:os';
import { logger } from '../../logger.js';
import { listCliOrgs, type CliOrgOnFile } from './sfCliOrgs.js';
import { proxiedConnection } from './proxiedConnection.js';

const MAX_BUFFER = 10 * 1024 * 1024; // 10 MB

/** How long `sf --version` may take before the CLI is said to be missing. */
const CLI_VERSION_TIMEOUT_MS = 30_000;

/** Longest `sf org list` may run: a CLI start and a call to every org it holds. */
const ORG_LIST_TIMEOUT_MS = 30_000;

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
 * Longest `sf org display` may run: a CLI start, a session refresh and one
 * call to the org it shows, the same bound the token reads have.
 */
const CLI_DISPLAY_TIMEOUT_MS = 30_000;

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
 * How long past its own timeout a login run may keep the caller waiting. On
 * Windows the timeout kills only the shell `exec` starts, and sf's node child
 * can keep the output pipe open after it; past this the run is abandoned and
 * its process tree killed (the same bound ConnectionHelper puts on sf reads).
 */
const CLI_LOGIN_GRACE_MS = 2_000;

/**
 * Characters `cmd.exe` still acts on inside double quotes: the quote ends the
 * argument, `%` and `!` expand variables, and control characters end the line.
 * None but `%` and `!` can appear in a Windows file name, and those two rarely do.
 */
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const CMD_UNSAFE = /["%!\u0000-\u001f\u007f]/;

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

/** `child_process`, imported once for the module: see {@link childProcessModule}. */
let childProcessImport: Promise<typeof import('child_process')> | undefined;

/**
 * `child_process`, imported once and shared by every `sf` run of this
 * module. Imported by each run, two runs started together each resolved it
 * on their own; under the test runner the second resolution escaped the
 * module's stand-in, and a test started the real `sf`.
 */
function childProcessModule(): Promise<typeof import('child_process')> {
  childProcessImport ??= import('child_process');
  return childProcessImport;
}

/**
 * Execute a shell command asynchronously.
 * Uses exec (with shell) so that .cmd/.ps1 shims resolve correctly on Windows.
 * windowsHide prevents cmd.exe flash on Windows.
 */
async function execAsync(
  command: string,
  options?: { timeout?: number; maxBuffer?: number },
): Promise<{ stdout: string; stderr: string }> {
  const { exec } = await childProcessModule();
  const { promisify } = await import('util');
  const result = await promisify(exec)(command, {
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    env: sfChildEnv(),
    ...options,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}

/** Why an `sf` run failed: a non-zero exit, a timeout (`killed`), or a process that never started. */
interface SfFailure {
  message: string;
  killed?: boolean;
}

/** What one `sf` run produced. `failure` is set when it did not succeed. */
interface SfRun {
  stdout: string;
  stderr: string;
  failure?: SfFailure;
}

/**
 * Quote one argument for the `cmd.exe` command line `exec` builds on Windows.
 *
 * @throws When the value holds a character cmd.exe would act on even inside
 *   double quotes; the message names the value's role, never the value.
 */
function quoteForCmd(arg: string, role: string): string {
  if (CMD_UNSAFE.test(arg)) {
    throw new Error(
      `The ${role} cannot contain ", %, ! or control characters on Windows: the command prompt that runs sf would act on them.`,
    );
  }
  return `"${arg}"`;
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
 * would still act on are refused (see {@link CMD_UNSAFE}).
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
  return new Promise<SfRun>((resolve) => {
    const execOptions = {
      encoding: 'utf8' as const,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      timeout: options.timeoutMs,
      env: sfChildEnv(),
    };
    const deadline: { timer?: ReturnType<typeof setTimeout> } = {};
    let settled = false;
    const settle = (run: SfRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline.timer);
      resolve(run);
    };
    const done = (error: SfFailure | null, stdout: string, stderr: string): void => {
      settle({
        stdout: String(stdout),
        stderr: String(stderr),
        ...(error ? { failure: { message: error.message, killed: error.killed } } : {}),
      });
    };

    const child =
      process.platform === 'win32'
        ? exec(
            ['sf', ...args.map((arg) => quoteForCmd(arg.value, arg.role))].join(' '),
            execOptions,
            done,
          )
        : execFile(
            'sf',
            args.map((arg) => arg.value),
            execOptions,
            done,
          );

    deadline.timer = setTimeout(() => {
      settle({
        stdout: '',
        stderr: '',
        failure: {
          message: `sf did not finish within ${Math.round(options.timeoutMs / 1000)} s`,
          killed: true,
        },
      });
      if (process.platform === 'win32' && child.pid !== undefined) {
        execFile(
          'taskkill',
          ['/pid', String(child.pid), '/T', '/F'],
          { windowsHide: true },
          () => undefined,
        );
      }
    }, options.timeoutMs + CLI_LOGIN_GRACE_MS);

    // A CLI that exits before reading its input closes the pipe; the write
    // then fails with EPIPE, which must not surface as an uncaught error. A
    // writable stream emits 'error' at most once, so one listener is enough.
    child.stdin?.once('error', () => undefined);
    child.stdin?.end(options.input ?? '');
  });
}

/** The `--json` document every sf command prints, on success and on failure alike. */
const cliJsonSchema = z
  .object({
    status: z.number().optional(),
    result: z.unknown().optional(),
    message: z.string().optional(),
    /** The error's name on a failure: `NamedOrgNotFoundError` for a user the CLI does not hold. */
    name: z.string().optional(),
  })
  .loose();

/** A `--json` document, or undefined when stdout holds none the CLI could have written. */
function cliDocumentOf(run: SfRun): z.infer<typeof cliJsonSchema> | undefined {
  try {
    const parsed = cliJsonSchema.safeParse(JSON.parse(extractJson(run.stdout)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why a run failed, in the CLI's words when it gave any: its JSON message,
 * else that it ran out of time, else the first line of stderr.
 */
function cliFailureOf(
  run: SfRun,
  document: z.infer<typeof cliJsonSchema> | undefined,
  command: string,
  timeoutMs: number,
): Error {
  const cliMessage = document?.message?.trim();
  if (cliMessage) return new Error(cliMessage);
  if (run.failure?.killed) {
    return new Error(`${command} did not finish within ${timeoutMs / 1000} s.`);
  }
  const firstStderrLine = run.stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return new Error(
    firstStderrLine ?? run.failure?.message ?? `${command} failed without saying why.`,
  );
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
 */
function readLogin(run: SfRun, command: string, timeoutMs = CLI_LOGIN_TIMEOUT_MS): CliLogin {
  const document = cliDocumentOf(run);
  if (run.failure || document?.status !== 0) {
    throw cliFailureOf(run, document, command, timeoutMs);
  }

  const login = cliLoginResultSchema.safeParse(document.result);
  if (!login.success) {
    throw new Error(`${command} succeeded but did not say which org it signed in to.`);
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

/**
 * Quote one path for the `/bin/sh` command line `exec` builds on POSIX.
 *
 * @throws When the path holds a quote or a control character.
 */
function quoteForSh(path: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses
  if (/['\u0000-\u001f\u007f]/.test(path)) {
    throw new Error(
      'The temporary folder path cannot contain a quote or control characters: the shell that runs sf would act on them.',
    );
  }
  return `'${path}'`;
}

/** An `sf` run that ended without an error and printed nothing on stdout. */
interface BlankRun {
  /** How long it ran, in ms. */
  ms: number;
  /** Its stdout as read, blank. */
  stdout: string;
  stderr: string;
}

/** What one `sf` run wrote to files in place of its pipes, as {@link readThroughFiles} read them. */
interface FileRun {
  /** Whether the command was started: false when its files could not be made or named. */
  ran: boolean;
  stdout: string;
  stderr: string;
  ms: number;
  /**
   * Why it could not be started, or how it ended when not with exit code 0:
   * its exit code, its limit, or its error's first line; never a personal path.
   */
  failure?: string;
}

/** How an `exec` run that rejected ended, in a few words. */
function howItEnded(err: unknown, timeoutMs: number): string {
  const execErr = err as ExecError & { killed?: boolean };
  if (execErr.killed === true) return `its ${timeoutMs / 1000} s limit`;
  if (typeof execErr.code === 'number') return `exit code ${execErr.code}`;
  return firstLineOf(extractErrorMessage(err)) ?? 'an error that says nothing';
}

/**
 * Run `command` again with its stdout and stderr sent to two files the shell
 * opens ({@link readOutputFiles}), and read them.
 *
 * The CLI writes into the files, so what it prints no longer depends on the
 * pipes the extension reads, nor on another process keeping them open. Node
 * writes to such a file synchronously (a `SyncWriteStream`), as it does to a
 * Windows pipe.
 *
 * @param command - A constant `sf` command line, without redirection.
 */
async function readThroughFiles(command: string, timeoutMs: number): Promise<FileRun> {
  const started = Date.now();
  const quote = (path: string): string =>
    process.platform === 'win32' ? quoteForCmd(path, 'temporary folder path') : quoteForSh(path);
  let ran = false;
  try {
    const files = await readOutputFiles(async (paths) => {
      const line = `${command} > ${quote(paths.stdout)} 2> ${quote(paths.stderr)}`;
      ran = true;
      await execAsync(line, { timeout: timeoutMs });
    });
    // A non-zero exit still leaves what the CLI wrote in the files.
    const failure =
      files.failure === undefined
        ? undefined
        : ran
          ? howItEnded(files.failure, timeoutMs)
          : extractErrorMessage(files.failure);
    return {
      ran,
      stdout: files.stdout,
      stderr: files.stderr,
      ms: Date.now() - started,
      ...(failure ? { failure: withoutPersonalDetails(failure) } : {}),
    };
  } catch (err: unknown) {
    return {
      ran,
      stdout: '',
      stderr: '',
      ms: Date.now() - started,
      failure: withoutPersonalDetails(extractErrorMessage(err)),
    };
  }
}

/** What became of the run sent to files, for the report and the message. */
function fileRunSaid(second: FileRun): string {
  if (!second.ran) return `could not be made (${(second.failure ?? '').slice(0, 200)})`;
  const said = quoted(second.stderr);
  return (
    `ended with ${second.failure ?? 'exit code 0'} after ${seconds(second.ms)} s, with ` +
    `${second.stdout.length} chars in its stdout file and ${second.stderr.length} in its ` +
    `stderr file${said ? ` ("${said}")` : ''}`
  );
}

/** `text`'s first line, without personal details and at most 200 characters, or undefined. */
function quoted(text: string): string | undefined {
  const line = firstLineOf(text);
  return line === undefined ? undefined : withoutPersonalDetails(line).slice(0, 200);
}

/** A duration in seconds, to the tenth. */
function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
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
  // npm puts sf, sf.cmd and sf.ps1 side by side: one install, counted once.
  const folders = new Set(location.sf.map((path) => path.replace(/[\\/][^\\/]*$/, ''))).size;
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
 * Why the CLI's entry is not an org it can reach, in its own words: what its
 * ping answered, or what its Dev Hub says of a scratch org.
 */
function notUsableReason(entry: SfdxOrgEntry): string {
  if (entry.connectedStatus !== undefined) return `the CLI reports ${entry.connectedStatus}`;
  if (entry.isScratch === true && (entry.isExpired === true || entry.status === 'Expired')) {
    return entry.expirationDate
      ? `a scratch org that expired on ${entry.expirationDate}`
      : 'a scratch org that expired';
  }
  return entry.isScratch === true
    ? `a scratch org its Dev Hub reports ${entry.status ?? 'without a status'}`
    : 'the CLI did not say it is connected';
}

/** Result of importing orgs from SF CLI */
export interface SfdxImportResult {
  org: SalesforceOrg;
  credentials: ConnectionConfig;
}

/** Reads, through the CLI, a live access token for one of the users it holds. */
export type CliTokenReader = (username: string) => Promise<CliCredentials>;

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
 * that failed, a revoked token, a scratch org past its date (`notConnected`).
 */
export interface SfdxUnreadableOrg {
  username: string;
  alias?: string;
  orgId: string;
  /** Why, as the failed read, or the CLI's listing, worded it. */
  reason: string;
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
   */
  constructor(
    private readonly readToken: CliTokenReader = refreshTokenViaCli,
    private readonly readKind: OrgKindReader = readKindFromTheOrg,
    private readonly homeDir: () => string = homedir,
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

  /**
   * Verify that sf CLI is available on PATH. Given 30 s: on a managed laptop,
   * `sf --version` took 13 s started by the editor, and a CLI that answered
   * past 10 s was said to be missing.
   */
  async isCliAvailable(): Promise<boolean> {
    try {
      const { stdout } = await execAsync('sf --version', { timeout: CLI_VERSION_TIMEOUT_MS });
      this.versionAnswer = quoted(stdout) ?? '';
      return true;
    } catch {
      return false;
    }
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
      onUnreadable?.({
        username: entry.username,
        ...(entry.alias ? { alias: entry.alias } : {}),
        orgId: entry.orgId,
        reason: notUsableReason(entry),
        why: 'notConnected',
      });
    }
    const outcomes = await inPool(
      connected.map((entry) => async (): Promise<{ entry: SfdxOrgEntry; reason?: string }> => {
        try {
          return { entry: await this.withUsableToken(entry) };
        } catch (err: unknown) {
          return { entry, reason: extractErrorMessage(err) };
        }
      }),
      TOKEN_READS_AT_ONCE,
    );

    const imported: SfdxImportResult[] = [];
    for (const { entry, reason } of outcomes) {
      if (reason === undefined) {
        imported.push(this.mapToSalesforceOrg(entry));
      } else {
        onUnreadable?.({
          username: entry.username,
          alias: entry.alias,
          orgId: entry.orgId,
          reason,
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
      entry = await this.withUsableToken(shown);
    } catch (err: unknown) {
      throw new Error(
        `The Salesforce CLI gave no access token for ${shown.username}: ${extractErrorMessage(err)}`,
      );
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
      why: SfdxUnreadableOrg['why'],
      entry?: SfdxOrgEntry,
    ): { unreadable: SfdxUnreadableOrg } => ({
      unreadable: {
        username: entry?.username ?? username,
        ...(entry?.alias ? { alias: entry.alias } : {}),
        orgId: entry?.orgId ?? '',
        reason,
        why,
      },
    });
    let shown: SfdxOrgEntry | undefined;
    try {
      shown = await this.displayOrg(username);
    } catch (err: unknown) {
      return leftOut(extractErrorMessage(err), 'notConnected');
    }
    if (!shown) return leftOut('the Salesforce CLI no longer holds this user', 'notConnected');
    if (!isUsable(shown)) return leftOut(notUsableReason(shown), 'notConnected', shown);
    let entry: SfdxOrgEntry;
    try {
      entry = await this.withUsableToken(shown);
    } catch (err: unknown) {
      return leftOut(extractErrorMessage(err), 'noToken', shown);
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
    const run = await runSf(
      [
        { value: 'org', role: 'command' },
        { value: 'display', role: 'command' },
        { value: '--target-org', role: 'flag' },
        { value: username, role: 'username' },
        { value: '--json', role: 'flag' },
      ],
      { timeoutMs: CLI_DISPLAY_TIMEOUT_MS },
    );
    const document = cliDocumentOf(run);
    if (document?.name === 'NamedOrgNotFoundError') return undefined;
    if (run.failure || document?.status !== 0) {
      throw cliFailureOf(run, document, 'sf org display', CLI_DISPLAY_TIMEOUT_MS);
    }
    const shown = cliDisplayResultSchema.safeParse(document.result);
    if (!shown.success) {
      throw new Error('sf org display succeeded but did not say which org it shows.');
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
    return readLogin(await runSf(args, { timeoutMs: CLI_LOGIN_TIMEOUT_MS }), 'sf org login jwt');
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
    return readLogin(
      await runSf(args, { timeoutMs: CLI_LOGIN_TIMEOUT_MS, input }),
      'sf org login sfdx-url',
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
   * @returns The org the CLI signed in to. `sf org list` sorts every org the
   *   CLI holds by alias, so only this answer names the one just authorized.
   * @throws With the CLI's own message when the sign-in fails or runs out of time.
   */
  async loginWeb(alias: string, instanceUrl: string): Promise<CliLogin> {
    // The same characters the payload schema allows, checked again where the
    // alias reaches a command line.
    if (alias && !/^[\w.-]+$/.test(alias)) {
      throw new Error(`Invalid alias format: "${alias}"`);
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
    return readLogin(
      await runSf(args, { timeoutMs: CLI_WEB_LOGIN_TIMEOUT_MS }),
      'sf org login web',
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
   * CLI when the listing hides it.
   *
   * @throws When the CLI gives none; the message says why.
   */
  private async withUsableToken(entry: SfdxOrgEntry): Promise<SfdxOrgEntry> {
    if (isUsableAccessToken(entry.accessToken)) return entry;
    const live = await this.readToken(entry.username);
    if (!isUsableAccessToken(live.accessToken)) {
      throw new Error('the Salesforce CLI showed no usable access token');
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
