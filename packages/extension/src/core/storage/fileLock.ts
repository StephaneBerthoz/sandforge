/**
 * A hold on a file that two processes read, change and write whole.
 *
 * Read by one command as another put its own change in place, the file was
 * written back without that change: two commands that each kept a snapshot
 * every 20 ms in one store listed 260 of 300, and the files of the 40 others
 * had no list left to restore them from. The read and the write now go under
 * one hold, which one process has at a time.
 *
 * The hold is a file beside it, `<file>.lock`, made only when it is not there
 * — which one process alone can do, on every file system — and removed once
 * the write is made. It names the process that made it. One left by a process
 * killed in between is taken over at once when that process is known to be
 * gone, and otherwise once the same hold stood for longer than any write
 * takes: a computer that shares the folder, or a process id used again.
 *
 * What a hold covers is short, and nobody waits for it forever: past
 * {@link FILE_HOLD_WAIT_MS} the change is refused, naming the file that holds.
 */

import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { processRunning } from '../../modules/sync/runWriter.js';
import { OWNER_ONLY_FILE_MODE } from './ownerOnlyFiles.js';

/** How long the same hold stands before it is taken for one its process left. */
export const FILE_HOLD_STALE_MS = 10_000;

/** How long a change waits for its turn, whoever holds. */
export const FILE_HOLD_WAIT_MS = 60_000;

/**
 * How long, on Windows, a folder refuses every new name before it is taken
 * for one that takes no file: a program that looks at each file as it is made
 * refuses one for less.
 */
const FOLDER_REFUSES_MS = 250;

/** The longest pause between two tries, in milliseconds. */
const LONGEST_PAUSE_MS = 25;

/** The code of a change refused for a file other processes hold. */
export const FILE_HELD = 'FILE_HELD';

/** Times and checks a test sets. */
export interface FileHoldOptions {
  staleMs?: number;
  waitMs?: number;
  /** Whether a process of this machine runs. */
  isRunning?: (pid: number) => boolean;
}

/** A hold on a file, from its first read to its last write. */
export interface FileHold {
  /**
   * That it is still this process's, said just before the write: a process
   * put to sleep for longer than a hold stands wakes up after another took
   * it over, and would write over what that one kept. The change is then made
   * again, from its read.
   */
  stillHeld(): void;
}

/** Thrown by {@link FileHold.stillHeld}, and caught here: the change starts again. */
class HoldTakenOver extends Error {}

/** The holds of this process, by the file each is on: a change made within another shares its hold. */
const holdsHere = new Map<string, FileHold>();

/** Changes of this process under way on a file each, that wait for one another. */
const turns = new Map<string, Promise<unknown>>();

/** Holds this process let go of and whose file could not be removed: they hold nothing. */
const letGo = new Set<string>();

/**
 * Read, change and write `file` with no other process doing so in between:
 * `work` is run once this process holds it. A change made within `work` to
 * the same file goes under the same hold.
 *
 * Where no file can be made beside it — a folder that is not there, or that
 * is read only — `work` is run all the same: what it writes is refused by the
 * file system for the same reason, in its own words.
 *
 * @throws With the code {@link FILE_HELD} when its turn did not come.
 */
export function withFileHeld<T>(
  file: string,
  work: (hold: FileHold) => T,
  options: FileHoldOptions = {},
): T {
  const key = resolve(file);
  const within = holdsHere.get(key);
  if (within) return work(within);
  for (;;) {
    const turn = new Turn(key, options);
    while (!turn.taken()) sleep(turn.pause());
    holdsHere.set(key, turn);
    try {
      return work(turn);
    } catch (err: unknown) {
      if (!(err instanceof HoldTakenOver)) throw err;
    } finally {
      holdsHere.delete(key);
      turn.end();
    }
  }
}

/**
 * {@link withFileHeld} for a change that reads and writes without blocking.
 * Two of this process on one file go one after the other: none may be made
 * within another.
 */
export function withFileHeldAsync<T>(
  file: string,
  work: (hold: FileHold) => Promise<T>,
  options: FileHoldOptions = {},
): Promise<T> {
  const key = resolve(file);
  const change = async (): Promise<T> => {
    for (;;) {
      const turn = new Turn(key, options);
      while (!turn.taken()) await new Promise((done) => setTimeout(done, turn.pause()));
      try {
        return await work(turn);
      } catch (err: unknown) {
        if (!(err instanceof HoldTakenOver)) throw err;
      } finally {
        turn.end();
      }
    }
  };
  const next = (turns.get(key) ?? Promise.resolve()).then(change, change);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  turns.set(key, settled);
  void settled.then(() => {
    if (turns.get(key) === settled) turns.delete(key);
  });
  return next;
}

/** One change's wait for its turn, and the hold once it came. */
class Turn implements FileHold {
  private readonly lock: string;
  private readonly token = randomUUID();
  private readonly asked = Date.now();
  /** The hold in the way as it was first read, and when: the same one past a time holds nothing. */
  private inTheWay: { raw: string; since: number } | undefined;
  private tries = 0;
  /** Since when the folder refuses every name asked of it; undefined once it took one. */
  private folderRefusesSince: number | undefined;
  /** False when no file could be made beside: the change goes without a hold. */
  private held = false;

  constructor(
    private readonly file: string,
    private readonly options: FileHoldOptions,
  ) {
    this.lock = `${file}.lock`;
  }

  /** Whether the change may begin; false to try again after a pause. */
  taken(): boolean {
    try {
      writeFileSync(this.lock, JSON.stringify(this.said()), {
        encoding: 'utf8',
        mode: OWNER_ONLY_FILE_MODE,
        flag: 'wx',
      });
      this.held = true;
      return true;
    } catch (err: unknown) {
      const code = codeOf(err);
      // Windows refuses a name whose file is being removed in the words it
      // refuses any name of a folder that takes none: waited for as a hold,
      // the second blamed another command, a minute later.
      const removing = process.platform === 'win32' && refusedOnWindows(code) && !this.noFileHere();
      if (code !== 'EEXIST' && !removing) return true;
    }
    this.takeOver();
    if (Date.now() - this.asked > (this.options.waitMs ?? FILE_HOLD_WAIT_MS)) this.refuse();
    return false;
  }

  /** Whether the folder takes no file at all, with no hold in it: another name, asked now and again, is refused too. */
  private noFileHere(): boolean {
    if (read(this.lock) !== undefined || this.takesAnother()) {
      this.folderRefusesSince = undefined;
      return false;
    }
    this.folderRefusesSince ??= Date.now();
    return Date.now() - this.folderRefusesSince >= FOLDER_REFUSES_MS;
  }

  /** Whether a file under a name nobody else asks for can be made beside; it is removed at once. */
  private takesAnother(): boolean {
    const other = `${this.lock}.${this.token}`;
    try {
      writeFileSync(other, '', { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE, flag: 'wx' });
    } catch (err: unknown) {
      if (codeOf(err) !== 'EEXIST') return false;
    }
    removed(other);
    return true;
  }

  /** Milliseconds before the next try: longer as they go, and never the same for two processes. */
  pause(): number {
    this.tries += 1;
    return 1 + Math.random() * Math.min(LONGEST_PAUSE_MS, 2 * this.tries);
  }

  stillHeld(): void {
    if (this.held && tokenOf(read(this.lock)) !== this.token) throw new HoldTakenOver();
  }

  /** Let the file go: only a hold that is still this one's is removed. */
  end(): void {
    if (!this.held || tokenOf(read(this.lock)) !== this.token) return;
    if (!removed(this.lock)) letGo.add(this.token);
  }

  private said(): { pid: number; host: string; token: string } {
    return { pid: process.pid, host: hostname(), token: this.token };
  }

  /** Take away the hold in the way when nobody has it any more. */
  private takeOver(): void {
    const raw = read(this.lock);
    if (raw === undefined) return;
    if (this.inTheWay?.raw !== raw) this.inTheWay = { raw, since: Date.now() };
    const stood = Date.now() - this.inTheWay.since;
    if (!this.left(raw) && stood <= (this.options.staleMs ?? FILE_HOLD_STALE_MS)) return;
    // Moved aside first, which one process alone can do. When what was moved
    // is not what was judged, another took it over meanwhile: it is put back.
    const aside = `${this.lock}.${this.token}`;
    try {
      renameSync(this.lock, aside);
    } catch {
      return;
    }
    if (read(aside) !== raw) {
      try {
        copyFileSync(aside, this.lock, constants.COPYFILE_EXCL);
      } catch {
        // A third process holds the file by now: its hold stands.
      }
    }
    removed(aside);
    this.inTheWay = undefined;
  }

  /** Whether the process a hold names is known to have it no more. */
  private left(raw: string): boolean {
    const holder = holderIn(raw);
    if (!holder) return false;
    if (letGo.has(holder.token)) return true;
    // One under this process's own number is another thread's of it, or was a
    // process's whose number was used again: which, only time tells.
    if (holder.host !== hostname() || holder.pid === process.pid) return false;
    return !(this.options.isRunning ?? processRunning)(holder.pid);
  }

  private refuse(): never {
    const holder = holderIn(read(this.lock) ?? '');
    throw Object.assign(
      new Error(
        `${this.file} was not changed: other commands kept writing it for ` +
          `${Math.round((Date.now() - this.asked) / 1000)} s` +
          (holder ? `, process ${holder.pid} of ${holder.host} the last` : '') +
          `. Run the command again once they end; if none runs, delete ${this.lock} first.`,
      ),
      { code: FILE_HELD },
    );
  }
}

/** The process a hold names; undefined for one that does not read, as one being written. */
function holderIn(raw: string): { pid: number; host: string; token: string } | undefined {
  try {
    const { pid, host, token } = JSON.parse(raw) as Record<string, unknown>;
    return typeof pid === 'number' && typeof host === 'string' && typeof token === 'string'
      ? { pid, host, token }
      : undefined;
  } catch {
    return undefined;
  }
}

function tokenOf(raw: string | undefined): string | undefined {
  return raw === undefined ? undefined : holderIn(raw)?.token;
}

/** What a file holds; undefined when it is not there, or cannot be read however often it is tried. */
function read(file: string): string | undefined {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return readFileSync(file, 'utf8');
    } catch (err: unknown) {
      if (codeOf(err) === 'ENOENT') return undefined;
      sleep(5);
    }
  }
  return undefined;
}

/** Remove a file, a few times over where another program has it open; false when it stays. */
function removed(file: string): boolean {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      unlinkSync(file);
      return true;
    } catch (err: unknown) {
      if (codeOf(err) === 'ENOENT') return true;
      sleep(5);
    }
  }
  return false;
}

/**
 * Put `from` in the place of `to`. On Windows, a file another program reads
 * at that moment cannot be replaced: tried again for a second, as the reads
 * of another command last less.
 */
export function putInPlace(from: string, to: string): void {
  whileOpenElsewhere(() => renameSync(from, to));
}

/**
 * The text of a file another command may be putting in its place, which
 * Windows refuses to open at that moment: tried again as {@link putInPlace} is.
 */
export function readInPlace(file: string): string {
  return whileOpenElsewhere(() => readFileSync(file, 'utf8'));
}

/** Do what Windows refuses while another program has the file open, again for a second. */
function whileOpenElsewhere<T>(act: () => T): T {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return act();
    } catch (err: unknown) {
      const open = process.platform === 'win32' && refusedOnWindows(codeOf(err));
      if (!open || attempt >= 50) throw err;
      sleep(20);
    }
  }
}

/** Whether a code is one Windows refuses a file with that another program has open, or that is not the user's to write. */
function refusedOnWindows(code: string | undefined): boolean {
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function codeOf(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}
