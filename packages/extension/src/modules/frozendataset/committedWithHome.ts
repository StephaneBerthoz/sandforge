/**
 * Whether git would commit a folder SandForge keeps its files in, and what
 * says so: `~/.sandforge`, the runs, the checkpoints and the backups of this
 * machine, and `~/.sandforge-sas`, a Frozen Dataset's working folder.
 *
 * A home folder kept in git, as one whose dotfiles are, holds both. Each is
 * used all the same, as SandForge would have nowhere to go otherwise: what a
 * person needs to know is that a commit of the whole home takes the Ids, and
 * of a checkpoint or a backup the values, of an org's records with it.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { leftOutByGit } from './gitIgnored.js';
import { followed } from './SasPathGuard.js';
import { isIn } from './sasFolder.js';

/** The nearest folder above `dir`, itself included, that git keeps; undefined when none does. */
function gitAbove(dir: string): string | undefined {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return undefined;
  }
}

/**
 * The repository that would commit `folder`, a folder of the home folder that
 * may not be there yet, or undefined when none would: none holds it, or one
 * does and leaves it out (`leftOutByGit`). A link is followed first: a folder
 * linked into a repository of dotfiles is committed with them. Undefined for
 * a folder outside the home, which a person named, and for one made a
 * repository itself, on purpose.
 */
export function committedWithHome(folder: string): string | undefined {
  const target = followed(folder);
  if (!isIn(folder, homedir()) && !isIn(target, followed(homedir()))) return undefined;
  const root = gitAbove(target);
  if (root === undefined || root === target) return undefined;
  return leftOutByGit(root, target) ? undefined : root;
}

/**
 * The line of the `.gitignore` at `root` that leaves `folder` out, and no
 * other folder of its name: from the repository's root, each character a
 * pattern reads as more than itself kept as it is.
 */
export function ignoreLineOf(root: string, folder: string): string {
  const path = relative(root, followed(folder)).split(sep).join('/');
  return `/${path.replace(/[\\*?[\]]/g, '\\$&')}/`;
}

/** What a person is told of a folder git may commit. */
export interface CommittedWithHome {
  /** The folder SandForge keeps its files in. */
  folder: string;
  /** The repository that would commit it. */
  root: string;
  message: string;
}

/**
 * What to say of `kept`, a folder a run keeps its files in, when git may
 * commit it: said of the whole of `journalDir` when it lies there, so that one
 * line of one `.gitignore` covers the runs, the replays, the checkpoints, the
 * backups and the journals. Undefined when there is nothing to say.
 */
export function committedWithHomeNote(
  kept: string,
  journalDir: string,
): CommittedWithHome | undefined {
  const folder = isIn(kept, journalDir) ? resolve(journalDir) : resolve(kept);
  const root = committedWithHome(folder);
  if (root === undefined) return undefined;
  return {
    folder,
    root,
    message:
      `git may commit what SandForge keeps in ${folder} (its runs, checkpoints and backups, with ` +
      `the Ids and values of your orgs' records): the repository ${root} holds that folder. Add ` +
      `${ignoreLineOf(root, folder)} to ${join(root, '.gitignore')}, so that it never does.`,
  };
}
