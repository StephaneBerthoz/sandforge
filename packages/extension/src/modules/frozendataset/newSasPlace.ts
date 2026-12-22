/**
 * Where a step that adds to the sas — a selection, an extraction, a load —
 * may keep it. `SasPathGuard` knows the repository SandForge was started
 * from, which of an editor is seldom the user's project: these steps ask of
 * the folder itself which repository would commit it.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { followed, ownInVersionedHome, repositoryAbove } from './SasPathGuard.js';
import { DEFAULT_SAS_FOLDER_NAME, isIn } from './sasFolder.js';

/** A line of a `.gitignore` that keeps the default sas out of the repository. */
const IGNORES_THE_SAS = /^\/?(?:\*|\.\*|\.sandforge-sas)\/?$/;

/**
 * The repository that would commit `sasDir` with the rest of the home folder:
 * the default sas, in a home folder kept in git whose `.gitignore` does not
 * leave it out. It is used all the same, and said.
 */
export function sasCommittedWithHome(sasDir: string): string | undefined {
  if (!isIn(sasDir, join(homedir(), DEFAULT_SAS_FOLDER_NAME))) return undefined;
  const root = repositoryAbove(followed(sasDir));
  if (root === undefined || !ownInVersionedHome(sasDir, root)) return undefined;
  let ignored = '';
  try {
    ignored = readFileSync(join(root, '.gitignore'), 'utf8');
  } catch {
    // No .gitignore: nothing leaves the sas out.
  }
  return ignored.split(/\r?\n/).some((line) => IGNORES_THE_SAS.test(line.trim()))
    ? undefined
    : root;
}
