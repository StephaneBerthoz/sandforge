import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopProcessTreeNow } from './stopProcessTree.js';

/** The two files a run sends its output to. */
export interface OutputFilePaths {
  stdout: string;
  stderr: string;
}

/** What a run wrote to its two files, and how it failed when it did. */
export interface OutputFiles {
  stdout: string;
  stderr: string;
  /** What the run threw, when it did: a command that exits non-zero still leaves its files. */
  failure?: unknown;
}

/** A folder not removed yet, and the process that writes to its files while it runs. */
interface OpenFolder {
  path: string;
  writer?: number;
}

/** The folders this process has yet to remove. */
const openFolders = new Set<OpenFolder>();

/** The signals that end a process without its `exit` event, unless it listens to them. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Windows says a file is in use for an instant after the process that wrote it is stopped. */
const REMOVAL = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

/**
 * Remove, as the process ends, the folders whose runs it does not wait for:
 * `process.exit` and a stop signal both skip the `finally` that would, and a
 * token would stay on disk.
 *
 * Windows removes no file that is open: the process that writes there is
 * stopped first. Elsewhere it is left to end, a session it renews written
 * whole, and what it still prints goes to a file that has no name any more.
 */
function removeOpenFolders(): void {
  for (const folder of openFolders) {
    if (process.platform === 'win32' && folder.writer !== undefined) {
      stopProcessTreeNow(folder.writer);
    }
    try {
      rmSync(folder.path, REMOVAL);
      openFolders.delete(folder);
    } catch {
      // The process is ending: there is no one left to try again.
    }
  }
}

/**
 * A stop signal ends the process as it would have, the folders removed. With
 * another listener on it, a command that stops cleanly, that one decides: the
 * run it may still read goes on, and the folder goes with it or at the exit.
 */
function onSignal(signal: NodeJS.Signals): void {
  if (process.listenerCount(signal) > 1) return;
  removeOpenFolders();
  letGo();
  try {
    process.kill(process.pid, signal);
  } catch {
    // Windows sends no SIGHUP: it ends the process itself once its console is closed.
  }
}

function watch(): void {
  process.on('exit', removeOpenFolders);
  // Before the others: one heard with `once` is no longer counted after its call.
  for (const signal of STOP_SIGNALS) process.prependListener(signal, onSignal);
}

function letGo(): void {
  process.off('exit', removeOpenFolders);
  for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
}

/**
 * Give `run` two files of a folder of its own in the user's temp folder, read
 * what it wrote to them, and remove the folder, whatever happens, the end of
 * this process included.
 *
 * The paths are made here and nowhere else: this reads no file it was handed,
 * so the modules a sign-in runs through, which open no file, can use it
 * without being able to read the key file a JWT sign-in names. The folder
 * goes even when the run fails: what `sf org auth show-access-token` writes
 * there is a live token.
 *
 * @param run - Told the paths, and what to call with the process that writes
 *   to them once it has started.
 * @throws When the folder cannot be made; a failure of `run` is returned.
 */
export async function readOutputFiles(
  run: (paths: OutputFilePaths, writtenBy: (pid: number | undefined) => void) => Promise<void>,
): Promise<OutputFiles> {
  // Made and noted in one go: nothing can end the process in between.
  const folder: OpenFolder = { path: mkdtempSync(join(tmpdir(), 'sandforge-sf-')) };
  if (openFolders.size === 0) watch();
  openFolders.add(folder);
  try {
    const paths = {
      stdout: join(folder.path, 'stdout.json'),
      stderr: join(folder.path, 'stderr.txt'),
    };
    let failure: unknown;
    try {
      await run(paths, (pid) => {
        folder.writer = pid;
      });
    } catch (err: unknown) {
      failure = err;
    }
    // Ended: its number may name another process from now on.
    folder.writer = undefined;
    // A file the run never wrote, because its shell did not start, reads as nothing.
    const read = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '');
    return {
      stdout: await read(paths.stdout),
      stderr: await read(paths.stderr),
      ...(failure !== undefined ? { failure } : {}),
    };
  } finally {
    // One that could not be removed is tried once more as the process ends.
    await rm(folder.path, REMOVAL).then(
      () => {
        openFolders.delete(folder);
        if (openFolders.size === 0) letGo();
      },
      () => undefined,
    );
  }
}
