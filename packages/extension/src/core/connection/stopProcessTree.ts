import { execFileSync, type execFile } from 'node:child_process';
import { win32 } from 'node:path';

/**
 * Windows' own `taskkill`, by its full path: by its name alone, the folder a
 * command runs in is searched for one before the system's.
 */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
}

/** The words `taskkill` stops a process and every process under it with. */
function treeOf(pid: number): string[] {
  return ['/pid', String(pid), '/T', '/F'];
}

/**
 * Stop a Windows process and every process it started: the shell `sf.cmd`
 * runs in, and the CLI's own Node process under it, which outlives it.
 *
 * @param pid - The process at the top, still running: `taskkill` finds the
 *   others by it.
 * @param run - Node's `execFile`, as the caller's module holds it.
 * @param stopped - Called once they are stopped, or were already.
 */
export function stopProcessTree(
  pid: number,
  run: typeof execFile,
  stopped: () => void = () => undefined,
): void {
  // A run that ended meanwhile has nothing left to stop: its error is no news.
  run(taskkillPath(), treeOf(pid), { windowsHide: true }, () => stopped());
}

/** How long a caller waits for a `taskkill` that may hang too. */
const STOPPED_WITHIN_MS = 2_000;

/** {@link stopProcessTree}, waited for: until they are stopped, or two seconds at most. */
export async function processTreeStopped(pid: number, run: typeof execFile): Promise<void> {
  await new Promise<void>((resolve) => {
    const waiting = setTimeout(resolve, STOPPED_WITHIN_MS);
    stopProcessTree(pid, run, () => {
      clearTimeout(waiting);
      resolve();
    });
  });
}

/** How long a process that is ending waits for `taskkill`. */
const TASKKILL_TIMEOUT_MS = 5_000;

/** {@link stopProcessTree}, done as it returns: for a process that is ending itself. */
export function stopProcessTreeNow(pid: number, run: typeof execFileSync = execFileSync): void {
  try {
    run(taskkillPath(), treeOf(pid), {
      windowsHide: true,
      stdio: 'ignore',
      timeout: TASKKILL_TIMEOUT_MS,
    });
  } catch {
    // It ended meanwhile, or cannot be stopped: this process ends either way.
  }
}
