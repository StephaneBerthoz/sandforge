import { execFile, spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import { win32 } from 'path';
import { sfChildEnv } from './sfEnvironment.js';

/** What the run printed, and why it failed when it did. */
export interface BrowserLoginRun {
  stdout: string;
  stderr: string;
  failure?: { message: string; code?: unknown; killed?: boolean };
}

/** How long the run may take, and what stops it before. */
export interface BrowserLoginOptions {
  timeoutMs: number;
  /** Aborted when the person cancels: `sf` is ended, and the run with it. */
  signal?: AbortSignal;
}

/** How long a process asked to end is given before it is made to. */
const KILL_AFTER_MS = 2_000;

/**
 * End `sf` and what it started. Salesforce's installer puts a shell script
 * that runs the CLI's Node process, and on Windows `sf` is a `.cmd`: ending
 * the first one alone left Node behind it, holding the port the sign-in
 * waits on (1717), and the next sign-in could not start.
 */
function endTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    // Windows' own, by its full path: by its name alone, the folder this runs
    // in is searched for one first. A tree that ended meanwhile has nothing
    // left to end: its error is no news.
    const taskkill = win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'taskkill.exe',
    );
    execFile(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    return;
  }
  const signalGroup = (name: NodeJS.Signals): void => {
    try {
      process.kill(-pid, name);
    } catch {
      // The group is gone already.
    }
  };
  signalGroup('SIGTERM');
  setTimeout(() => signalGroup('SIGKILL'), KILL_AFTER_MS).unref();
}

/**
 * Run `sf org login web`, which waits for someone in a browser: the one run
 * that has to be ended on demand, whole. On POSIX it starts at the head of
 * a process group of its own, which is what lets {@link endTree} reach every
 * process of it; `execFile` has no such option.
 *
 * @param words - The words after `sf`; on Windows each already quoted for
 *   `cmd.exe`, which runs the line.
 */
export function runBrowserLogin(
  words: readonly string[],
  options: BrowserLoginOptions,
): Promise<BrowserLoginRun> {
  if (options.signal?.aborted) return Promise.resolve(stopped('The sign-in was cancelled.'));
  return new Promise((resolve) => {
    const start = {
      env: sfChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    };
    const child =
      process.platform === 'win32'
        ? spawn(['sf', ...words].join(' '), { ...start, shell: true })
        : spawn('sf', [...words], { ...start, detached: true });
    let stdout = '';
    let stderr = '';
    const readOut = (text: string): void => void (stdout += text);
    const readErr = (text: string): void => void (stderr += text);
    child.stdout.setEncoding('utf8').on('data', readOut);
    child.stderr.setEncoding('utf8').on('data', readErr);

    const settle = (run: BrowserLoginRun): void => {
      clearTimeout(limit);
      child.stdout.off('data', readOut);
      child.stderr.off('data', readErr);
      options.signal?.removeEventListener('abort', cancel);
      resolve(run);
    };
    const cancel = (): void => {
      settle(stopped('The sign-in was cancelled.'));
      endTree(child);
    };
    const limit = setTimeout(() => {
      // Ended well, with a pipe still held by a process it started: what it
      // printed has come through.
      settle(
        child.exitCode === 0
          ? { stdout, stderr }
          : stopped(`sf did not finish within ${Math.round(options.timeoutMs / 1000)} s`),
      );
      endTree(child);
    }, options.timeoutMs);
    options.signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', (err: NodeJS.ErrnoException) =>
      settle({ stdout, stderr, failure: { message: err.message, code: err.code } }),
    );
    child.once('close', (code) =>
      settle(
        code === 0
          ? { stdout, stderr }
          : {
              stdout,
              stderr,
              failure: {
                message:
                  `sf org login web ended with exit code ${code ?? 'none'}` +
                  (stdout.trim() === '' ? ' and printed nothing.' : '.'),
                code,
              },
            },
      ),
    );
  });
}

/** A run that was ended: nothing it printed is read. */
function stopped(message: string): BrowserLoginRun {
  return { stdout: '', stderr: '', failure: { message, killed: true } };
}
