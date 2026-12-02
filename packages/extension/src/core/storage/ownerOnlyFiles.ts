/**
 * The folders and files SandForge keeps on this machine that name records
 * and orgs — which records each run created, which org it wrote them to —
 * made their owner's alone where the platform keeps POSIX modes: a folder
 * only its owner opens (`0700`), a file only its owner reads (`0600`), as the
 * journals of Forge, the checkpoints, the locks and the run histories are.
 * Windows keeps no such modes: there a file is as private as its folder.
 *
 * A mode given to `mkdir` or to a write holds only for what it makes: a
 * folder or a file an earlier version made as the umask left them — 755 and
 * 644 — stays every local user's to read. Shut as it is opened, a folder of
 * SandForge's own keeps the files it already holds from them too.
 *
 * Shutting is the most it can do, never what keeps a run from being kept: a
 * folder or a file another user owns, or on a file system that keeps no
 * modes, is written to all the same, and what is made in it is still made
 * its owner's alone.
 */

import { chmodSync, mkdirSync } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';

/** What a folder of SandForge's own is made with, and shut to. */
export const OWNER_ONLY_DIR_MODE = 0o700;

/** What a file of SandForge's own is made with, and shut to. */
export const OWNER_ONLY_FILE_MODE = 0o600;

/**
 * Make `dir`, and the folders above it that are not there, its owner's
 * alone, and shut it when it was there already. The folders above it that
 * were there keep their modes: they may hold more than SandForge's.
 *
 * @throws When the folder cannot be made: what would be kept in it could not be.
 */
export async function makeOwnerOnlyDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  await shutOwnerOnly(dir, OWNER_ONLY_DIR_MODE);
}

/** {@link makeOwnerOnlyDir}, for the stores that write as they return. */
export function makeOwnerOnlyDirSync(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  shutOwnerOnlySync(dir, OWNER_ONLY_DIR_MODE);
}

/**
 * Set a folder or a file of SandForge's own to `mode`
 * ({@link OWNER_ONLY_DIR_MODE}, {@link OWNER_ONLY_FILE_MODE}): nothing on
 * Windows, and nothing for one that is not there, or that it may not change.
 */
export async function shutOwnerOnly(target: string, mode: number): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(target, mode).catch(() => undefined);
}

/** {@link shutOwnerOnly}, for the stores that write as they return. */
export function shutOwnerOnlySync(target: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(target, mode);
  } catch {
    // Not there, or not this user's to change: see the module's comment.
  }
}
