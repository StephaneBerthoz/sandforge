/**
 * The folders and files of the sas, and of a dataset, made their owner's
 * alone (`ownerOnlyFiles`): the sas holds the source org's record Ids beside
 * what each became, the table its guard keeps out of every repository
 * (`SasPathGuard`). Made as the umask left them, they were every local
 * user's to read — 755 and 644 —, on a shared CI runner as on a laptop.
 *
 * A folder SandForge makes is its owner's alone. One that is there keeps its
 * mode, as a sas a run is given (`--sas-dir`, `sasDir`) may be shared on
 * purpose — except the default sas, `~/.sandforge-sas`, SandForge's own: it is
 * shut each time it is opened, which keeps the files an earlier version left
 * in it from every other user too. A file is its owner's alone as it is made.
 */

import { mkdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import {
  OWNER_ONLY_DIR_MODE,
  OWNER_ONLY_FILE_MODE,
  shutOwnerOnly,
  shutOwnerOnlySync,
} from '../../core/storage/ownerOnlyFiles.js';

/** The folder of the home folder a run keeps its sas in when it is given none. */
export const DEFAULT_SAS_FOLDER_NAME = '.sandforge-sas';

/** How a file of the sas is written: its owner's alone when it is made. */
export const SAS_FILE_WRITE = { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE } as const;

/** Whether `dir` is `folder` or lies in it. */
export function isIn(dir: string, folder: string): boolean {
  const rel = path.relative(path.resolve(folder), path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The default sas of `home` when `dir` is it or lies in it. */
function defaultSasHolding(dir: string, home: string): string | undefined {
  const sas = path.resolve(home, DEFAULT_SAS_FOLDER_NAME);
  return isIn(dir, sas) ? sas : undefined;
}

/**
 * Make `dir`, a folder of the sas or of a dataset, and those above it that
 * are not there, their owner's alone; a folder that was there keeps its mode,
 * and the default sas holding it is shut.
 *
 * @param home - The home folder whose default sas is shut.
 */
export async function makeSasFolder(dir: string, home: string = homedir()): Promise<void> {
  const made = await mkdir(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  if (made !== undefined) await shutOwnerOnly(dir, OWNER_ONLY_DIR_MODE);
  const sas = defaultSasHolding(dir, home);
  if (sas !== undefined) await shutOwnerOnly(sas, OWNER_ONLY_DIR_MODE);
}

/** {@link makeSasFolder}, for the stores that write as they return. */
export function makeSasFolderSync(dir: string, home: string = homedir()): void {
  const made = mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  if (made !== undefined) shutOwnerOnlySync(dir, OWNER_ONLY_DIR_MODE);
  const sas = defaultSasHolding(dir, home);
  if (sas !== undefined) shutOwnerOnlySync(sas, OWNER_ONLY_DIR_MODE);
}

/**
 * Make the folder of `file`, a file the sas may hold or not: the rules file,
 * which the configuration may keep in the workspace, beside the project it
 * rules. In the sas `sasDir` or under it, as {@link makeSasFolder} makes one;
 * elsewhere the folder is the project's, made as the umask makes one.
 *
 * @param home - The home folder whose default sas is shut.
 */
export async function makeFolderOf(
  file: string,
  sasDir: string,
  home: string = homedir(),
): Promise<void> {
  const dir = path.dirname(file);
  if (isIn(dir, sasDir)) await makeSasFolder(dir, home);
  else await mkdir(dir, { recursive: true });
}
