/**
 * How the extension and the command lines ask `sf` something: one bounded run,
 * and a second one, its output sent to a file, when the first ended without a
 * word.
 *
 * On a managed Windows laptop every `sf` the editor started ended without an
 * error and printed nothing, where the same command answered in a terminal.
 * `sf org list` learnt to read its answer from a file; the commands an import
 * and a session's renewal run after it, and those of the command lines, did
 * not, and failed there on "no JSON" or "Unexpected end of JSON input".
 */

import type { ChildProcess, execFile } from 'child_process';
import { SF_CLI_MISSING_MESSAGE } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { cutAtWord } from '../common/cutAtWord.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { withoutWebPage } from '../common/webPage.js';
import {
  firstLineOf,
  locateSf,
  sfChildEnv,
  sfInstallsIn,
  withoutPersonalDetails,
} from './sfEnvironment.js';
import { SfNoAnswerError, sfIsMissing } from './SfNoAnswerError.js';
import { readOutputFiles } from './sfOutputFiles.js';
import { processTreeStopped } from './stopProcessTree.js';

/** The most one `sf` run may print. */
export const MAX_BUFFER = 10 * 1024 * 1024; // 10 MB

/** Longest an `sf` that reaches no org may run, as `sf --version`: a CLI start with its plugins. */
export const SF_START_TIMEOUT_MS = 30_000;

/**
 * Longest a read of one org through `sf` may run: a CLI start with its
 * plugins, a session refreshed over the network and one call to the org. Past
 * it the process is hung, and without a bound one stuck org held its caller,
 * and the startup sweep behind it, forever.
 *
 * Where the network is down `sf` tries again for 32 s before it says so: at 30
 * it was stopped two seconds short of naming what failed.
 */
export const SF_READ_TIMEOUT_MS = 45_000;

/**
 * How long past its limit a run started without a shell may keep its caller
 * waiting: Node stops that process alone, and one it started may hold the
 * output pipe open, which keeps Node from calling back.
 */
const DEADLINE_GRACE_MS = 2_000;

/**
 * Characters `cmd.exe` still acts on inside double quotes: the quote ends the
 * argument, `%` and `!` expand variables, and control characters end the line.
 * None but `%` and `!` can appear in a Windows file name, and those two rarely do.
 */
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const CMD_UNSAFE = /["%!\u0000-\u001f\u007f]/;

/** `child_process`, imported once for the module: see {@link childProcessModule}. */
let childProcessImport: Promise<typeof import('child_process')> | undefined;

/**
 * `child_process`, imported once and shared by every `sf` run of the
 * extension. Imported by each run, two runs started together each resolved
 * it on their own; under the test runner the second resolution escaped the
 * module's stand-in, and a test started the real `sf`.
 */
export function childProcessModule(): Promise<typeof import('child_process')> {
  childProcessImport ??= import('child_process');
  return childProcessImport;
}

/**
 * Execute a shell command asynchronously.
 * Uses exec (with shell) so that .cmd/.ps1 shims resolve correctly on Windows.
 * windowsHide prevents cmd.exe flash on Windows. Past `timeout` it rejects,
 * `killed` on its error; on Windows all it started is stopped with it
 * ({@link withinLimit}).
 */
export async function execAsync(
  command: string,
  options: { timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { exec, execFile } = await childProcessModule();
  const { promisify } = await import('util');
  const { timeout, ...bounds } = options;
  const onWindows = process.platform === 'win32';
  const running = promisify(exec)(command, {
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    env: sfChildEnv(),
    ...bounds,
    ...(timeout === undefined || onWindows ? {} : { timeout }),
  });
  const result = await (timeout !== undefined && onWindows
    ? withinLimit(running, timeout, execFile)
    : running);
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}

/**
 * What `running` gives, or a refusal said `killed` once its limit is passed
 * and what it started is stopped.
 *
 * On Windows the limit of `exec` stops the shell alone: sf's own Node process
 * went on under it, held its files or its pipes open, and nothing found it
 * any more by a shell that had gone. The whole tree is stopped there, and
 * waited for, while its shell still runs to find it by.
 */
async function withinLimit<T>(
  running: Promise<T> & { child?: ChildProcess },
  timeoutMs: number,
  run: typeof execFile,
): Promise<T> {
  const { child } = running;
  return new Promise<T>((resolve, reject) => {
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      const stopped = (): void =>
        reject(Object.assign(new Error('sf ran past its limit'), { killed: true }));
      if (process.platform === 'win32' && child?.pid !== undefined) {
        void processTreeStopped(child.pid, run).then(stopped);
      } else {
        child?.kill();
        stopped();
      }
    }, timeoutMs);
    running.then(
      (answer) => {
        clearTimeout(limit);
        resolve(answer);
      },
      (err: unknown) => {
        clearTimeout(limit);
        // Stopped at its limit, it ends on an exit code of its own.
        if (!late) reject(err as Error);
      },
    );
  });
}

/**
 * Quote one argument for the `cmd.exe` command line `exec` builds on Windows.
 *
 * @throws When the value holds a character cmd.exe would act on even inside
 *   double quotes; the message names the value's role, never the value.
 */
export function quoteForCmd(arg: string, role: string): string {
  if (CMD_UNSAFE.test(arg)) {
    throw new Error(
      `The ${role} cannot contain ", %, ! or control characters on Windows: the command prompt that runs sf would act on them.`,
    );
  }
  return `"${arg}"`;
}

/**
 * Quote one word for the `/bin/sh` command line `exec` builds on POSIX.
 *
 * @throws When the word holds a quote or a control character; the message
 *   names its role, never the word.
 */
function quoteForSh(word: string, role: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses
  if (/['\u0000-\u001f\u007f]/.test(word)) {
    throw new Error(
      `The ${role} cannot contain a quote or control characters: the shell that runs sf would act on them.`,
    );
  }
  return `'${word}'`;
}

/** Quote one word for the shell `exec` starts on this platform. */
function quoteForShell(word: string, role: string): string {
  return process.platform === 'win32' ? quoteForCmd(word, role) : quoteForSh(word, role);
}

/** What one `sf` run wrote to files in place of its pipes, as {@link readThroughFiles} read them. */
export interface FileRun {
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
  /** Its exit code, when it ended with another than 0. */
  code?: number;
  /** Whether it was stopped at its limit. */
  killed?: boolean;
}

/** How an `exec` run that rejected ended: in a few words, its exit code, whether at its limit. */
function howItEnded(
  err: unknown,
  timeoutMs: number,
): { failure: string; code?: number; killed?: boolean } {
  const execErr = err as { killed?: boolean; code?: unknown };
  if (execErr.killed === true) return { failure: `its ${timeoutMs / 1000} s limit`, killed: true };
  if (typeof execErr.code === 'number') {
    return { failure: `exit code ${execErr.code}`, code: execErr.code };
  }
  return { failure: firstLineOf(extractErrorMessage(err)) ?? 'an error that says nothing' };
}

/**
 * Run `line`, whose output goes to files, and stop it at its limit
 * ({@link withinLimit}): Windows removes no file that a process holds open.
 */
async function runIntoFiles(
  line: string,
  timeoutMs: number,
  writtenBy: (pid: number | undefined) => void,
): Promise<void> {
  const { exec, execFile } = await childProcessModule();
  const { promisify } = await import('util');
  const running = promisify(exec)(line, {
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    env: sfChildEnv(),
  });
  writtenBy(running.child?.pid);
  await withinLimit(running, timeoutMs, execFile);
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
 * @param command - An `sf` command line whose words are constant or checked,
 *   without redirection.
 */
export async function readThroughFiles(command: string, timeoutMs: number): Promise<FileRun> {
  const started = Date.now();
  const quote = (path: string): string => quoteForShell(path, 'temporary folder path');
  let ran = false;
  try {
    const files = await readOutputFiles(async (paths, writtenBy) => {
      const line = `${command} > ${quote(paths.stdout)} 2> ${quote(paths.stderr)}`;
      ran = true;
      await runIntoFiles(line, timeoutMs, writtenBy);
    });
    // A non-zero exit still leaves what the CLI wrote in the files.
    const ended =
      files.failure === undefined
        ? undefined
        : ran
          ? howItEnded(files.failure, timeoutMs)
          : { failure: extractErrorMessage(files.failure) };
    return {
      ran,
      stdout: files.stdout,
      stderr: files.stderr,
      ms: Date.now() - started,
      ...(ended ? { ...ended, failure: withoutPersonalDetails(ended.failure) } : {}),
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
export function fileRunSaid(second: FileRun): string {
  if (!second.ran) return `could not be made (${(second.failure ?? '').slice(0, 200)})`;
  const said = quoted(second.stderr);
  return (
    `ended with ${second.failure ?? 'exit code 0'} after ${seconds(second.ms)} s, with ` +
    `${second.stdout.length} chars in its stdout file and ${second.stderr.length} in its ` +
    `stderr file${said ? ` ("${said}")` : ''}`
  );
}

/** `text`'s first line, without personal details nor a web page, 200 characters at most, or undefined. */
export function quoted(text: string): string | undefined {
  const line = firstLineOf(withoutWebPage(text));
  return line === undefined ? undefined : cutAtWord(withoutPersonalDetails(line), 200);
}

/** A duration in seconds, to the tenth. */
export function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

/** What `sf` answered, as {@link askSf} read it. */
export interface SfAnswer {
  stdout: string;
  stderr: string;
  /** How many times the command was run to read it: twice when its pipe brought nothing. */
  runs: number;
  /** How it failed, when it did: `sf` then says why in what it printed. */
  failure?: SfRunFailure;
}

/** How one run failed: Node's words, its exit code, whether it was stopped at its limit. */
interface SfRunFailure {
  message: string;
  /** Its exit code, or Node's code for a process that never started. */
  code?: unknown;
  killed?: boolean;
}

/** One run read through the extension's own pipes. */
interface PipedRun {
  stdout: string;
  stderr: string;
  ms: number;
  failure?: SfRunFailure;
}

/** `sf <args>` as one command line, a word quoted when a shell could act on it. */
function sfLine(args: readonly string[]): string {
  return ['sf', ...args.map((w) => (/^[\w-]+$/.test(w) ? w : quoteForShell(w, 'argument')))].join(
    ' ',
  );
}

/**
 * Run `sf` with `args` and read its pipes, however it ends.
 *
 * POSIX: `execFile` with argv, no shell. Windows: `sf` is `sf.cmd`, which
 * needs a shell to be found and started, so the line goes through `exec`,
 * each word quoted, and a run past its limit is stopped with all it started
 * ({@link processTreeStopped}): `exec` itself would stop the shell alone.
 */
async function runThroughPipes(args: readonly string[], timeoutMs: number): Promise<PipedRun> {
  const { exec, execFile } = await childProcessModule();
  const started = Date.now();
  const onWindows = process.platform === 'win32';
  return new Promise<PipedRun>((resolve) => {
    const options = {
      encoding: 'utf8' as const,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      env: sfChildEnv(),
    };
    let late = false;
    const done = (error: Error | null, stdout: string, stderr: string): void => {
      // Stopped at its limit, the shell ends on an exit code of its own.
      if (late) return;
      clearTimeout(deadline);
      const { code, killed } = (error ?? {}) as { code?: unknown; killed?: boolean };
      resolve({
        stdout: String(stdout),
        stderr: String(stderr),
        ms: Date.now() - started,
        ...(error ? { failure: { message: error.message, code, killed } } : {}),
      });
    };
    const running: { child?: ChildProcess } = {};
    const deadline = setTimeout(
      () => {
        late = true;
        const stopped = (): void =>
          resolve({
            stdout: '',
            stderr: '',
            ms: Date.now() - started,
            failure: { message: 'sf ran past its limit', killed: true },
          });
        const pid = running.child?.pid;
        if (onWindows && pid !== undefined) void processTreeStopped(pid, execFile).then(stopped);
        else stopped();
      },
      onWindows ? timeoutMs : timeoutMs + DEADLINE_GRACE_MS,
    );
    running.child = onWindows
      ? exec(sfLine(args), options, done)
      : execFile('sf', [...args], { ...options, timeout: timeoutMs }, done);
    // Nothing the CLI might ask can hold the run open; one that ends before
    // the pipe is closed breaks it, which is no news.
    running.child?.stdin?.once('error', () => undefined);
    running.child?.stdin?.end();
  });
}

/**
 * Whether a run ended on its own and said nothing at all: with exit code 0,
 * or with another one and no reason on stderr either.
 */
function saidNothing(run: PipedRun): boolean {
  if (run.stdout.trim() !== '') return false;
  if (run.failure === undefined) return true;
  return typeof run.failure.code === 'number' && run.stderr.trim() === '';
}

/**
 * Whether this process reads `sf` through files from the start: set once a
 * file held an answer its pipe did not bring. Each start of `sf` may take
 * ten seconds and more where this happens, and the pipe would cost one more
 * for every question.
 */
let readsFilesFirst = false;

/** Go back to reading `sf` through its pipes first (for testing). */
export function resetSfReading(): void {
  readsFilesFirst = false;
}

/** The command `args` run, without its flags: no org and no user is in it. */
function commandOf(args: readonly string[]): string {
  const flag = args.findIndex((word) => word.startsWith('-'));
  return ['sf', ...args.slice(0, flag === -1 ? undefined : flag)].join(' ');
}

/** Where an `sf` that ended without an error printed nothing, and what it said beside. */
function nothingPrinted(piped: PipedRun | undefined, filed: FileRun): string {
  const toFile = `(${seconds(filed.ms)} s)`;
  const toPipe = piped && `(${seconds(piped.ms)} s)`;
  const where = !filed.ran
    ? ` to a pipe ${toPipe}, and no file could be made for its output ` +
      `(${(filed.failure ?? '').slice(0, 200)})`
    : toPipe === undefined
      ? ` to a file ${toFile}`
      : `, to a pipe ${toPipe} or to a file ${toFile}`;
  const said = quoted(filed.stderr) ?? quoted(piped?.stderr ?? '');
  return `${where}.${said === undefined ? '' : ` It said: "${said}".`}`;
}

/**
 * What to say of an `sf` that ended without an error and printed nothing,
 * even to a file: what to do about it, then which `sf` it is and what it says
 * its version is, for a bug report.
 *
 * What to do comes first, and holds with the path left out: an answer given
 * with `--json` hides every path of this machine, and the reader sent to
 * compare that path with the terminal's had none. How many folders hold an
 * `sf` is counted here instead.
 */
async function silenceSaid(
  args: readonly string[],
  piped: PipedRun | undefined,
  filed: FileRun,
): Promise<string> {
  const [location, version] = await Promise.all([
    locateSf(),
    // Read as the command was: a pipe that brings nothing has no version either.
    piped === undefined
      ? readThroughFiles(sfLine(['--version']), SF_START_TIMEOUT_MS)
      : runThroughPipes(['--version'], SF_START_TIMEOUT_MS),
  ]);
  const said = quoted(version.stdout);
  const folders = sfInstallsIn(location);
  return (
    `"${commandOf(args)}" ended without an error and printed nothing` +
    `${nothingPrinted(piped, filed)} Run "sf org list --json" in a terminal: if it prints ` +
    'nothing there either, install the Salesforce CLI again with "npm install -g ' +
    '@salesforce/cli", then try again; if it answers there, ' +
    (folders > 1
      ? `the terminal may run another sf, as ${folders} folders of this PATH hold one: put the ` +
        'folder of the one that answers first, or remove the others, then try again. '
      : 'report it as a bug, with what follows. ') +
    `${location.runs ? `The sf that ran is ${location.runs} and its` : 'Its'} "sf --version" ` +
    `${said ? `says ${said}` : 'printed nothing either'}.`
  );
}

/**
 * Refuse a run that brought no answer of sf's own: there is no `sf`, or it was
 * stopped at its limit. Said the same whether its pipes were read or its files.
 */
function refuseNoAnswer(
  run: { code?: unknown; killed?: boolean; stderr: string },
  timeoutMs: number,
): void {
  if (sfIsMissing(run)) throw new SfNoAnswerError('missing', SF_CLI_MISSING_MESSAGE);
  if (run.killed === true) {
    throw new SfNoAnswerError(
      'timeout',
      `sf did not answer within ${timeoutMs / 1000} s — check the Salesforce CLI`,
      timeoutMs,
    );
  }
}

/**
 * Ask `sf` something that changes nothing, and read its answer: from its
 * pipes, or, when they brought nothing, from a file a second run writes it
 * to. A command that writes is never asked this way: it would run twice.
 *
 * An answer that failed is returned as it is, its reason in what it printed.
 *
 * @param args - The words after `sf`, its command first, then its flags.
 * @throws {SfNoAnswerError} When there is no `sf`, when it printed nothing
 *   either way, or when it was stopped at `timeoutMs`.
 */
export async function askSf(
  args: readonly string[],
  timeoutMs: number = SF_READ_TIMEOUT_MS,
): Promise<SfAnswer> {
  const piped = readsFilesFirst ? undefined : await runThroughPipes(args, timeoutMs);
  if (piped?.failure) refuseNoAnswer({ ...piped.failure, stderr: piped.stderr }, timeoutMs);
  if (piped !== undefined && !saidNothing(piped)) {
    const { stdout, stderr, failure } = piped;
    return { stdout, stderr, runs: 1, ...(failure ? { failure } : {}) };
  }

  const filed = await readThroughFiles(sfLine(args), timeoutMs);
  if (!filed.ran && piped === undefined) {
    // Its files could not be made, and sf was not started: its pipe is asked.
    readsFilesFirst = false;
    return askSf(args, timeoutMs);
  }
  if (filed.failure !== undefined) refuseNoAnswer(filed, timeoutMs);
  const { stdout, stderr } = filed;
  const runs = piped === undefined ? 1 : 2;
  if (piped !== undefined && stdout.trim() !== '') {
    readsFilesFirst = true;
    logger.warn(
      `${commandOf(args)} printed nothing on its pipe in ${seconds(piped.ms)} s; what it ` +
        'wrote to a file was read instead, and is from now on.',
    );
  }
  if (filed.ran && filed.failure !== undefined) {
    // With its reason, as Node's words for a failed run have it.
    const ended = `${commandOf(args)} ended with ${filed.failure}`;
    const message = [ended, quoted(stderr)].filter(Boolean).join(': ');
    return { stdout, stderr, runs, failure: { message, code: filed.code } };
  }
  if (stdout.trim() !== '') return { stdout, stderr, runs };
  // It failed without a word the first time: its exit code is all it said.
  if (piped?.failure !== undefined) return { stdout, stderr, runs, failure: piped.failure };
  readsFilesFirst = false;
  throw new SfNoAnswerError('silent', await silenceSaid(args, piped, filed));
}
