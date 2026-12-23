/**
 * Where a step that adds to the sas — a selection, an extraction, a load —
 * may keep it. `SasPathGuard` knows the repository SandForge was started
 * from, which of an editor is seldom the user's project: these steps ask of
 * the folder itself which repository would commit it. What only reads, lists,
 * verifies or removes does not: a sas kept in a repository before this was
 * asked stays readable, and its loads removable.
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { journalRootOf } from '../dataops/localCopies.js';
import { leftOutByGit } from './gitIgnored.js';
import {
  followed,
  InsideRepoPathError,
  ownInVersionedHome,
  repositoryAbove,
} from './SasPathGuard.js';
import { DEFAULT_SAS_FOLDER_NAME, isIn } from './sasFolder.js';

/**
 * Why a step will not add to the sas `sasDir`: a repository holds it, whichever
 * one SandForge was started from. Undefined where none does, in the default
 * sas of a home folder kept in git ({@link sasCommittedWithHome} says it), and
 * in the folder the command lines keep the environments in, where one sets its
 * sas itself and answers for its place. A sas a person names elsewhere in the
 * command lines' folder is refused as any other: taken, it was committed with
 * nothing said.
 */
export function newSasRefusal(sasDir: string): InsideRepoPathError | undefined {
  const target = followed(sasDir);
  const root = repositoryAbove(target);
  if (root === undefined || isTheDefaultSas(sasDir, root)) return undefined;
  if (isIn(target, followed(join(journalRootOf(), 'env')))) return undefined;
  return new InsideRepoPathError(resolve(sasDir), root);
}

/**
 * Why an extraction will not write its dataset to `datasetDir`: it is inside
 * the repository of one of `workspaceFolders`, the folders open in the window.
 * Undefined in any other: a dataset holds no record Id of the source.
 */
export function newDatasetRefusal(
  datasetDir: string,
  workspaceFolders: readonly string[],
): InsideRepoPathError | undefined {
  const target = followed(datasetDir);
  for (const folder of workspaceFolders) {
    const root = repositoryAbove(followed(folder));
    if (root !== undefined && isIn(target, root) && !ownInVersionedHome(datasetDir, root)) {
      return new InsideRepoPathError(resolve(datasetDir), root);
    }
  }
  return undefined;
}

/** Whether `sasDir` is the default sas, or in it, of a home folder the repository at `root` holds. */
function isTheDefaultSas(sasDir: string, root: string): boolean {
  return (
    ownInVersionedHome(sasDir, root) &&
    (isIn(sasDir, join(homedir(), DEFAULT_SAS_FOLDER_NAME)) ||
      isIn(followed(sasDir), join(followed(homedir()), DEFAULT_SAS_FOLDER_NAME)))
  );
}

/**
 * The repository that would commit `sasDir` with the rest of the home folder:
 * the default sas, in a home folder kept in git that does not leave it out
 * (`leftOutByGit`). It is used all the same, and said.
 */
export function sasCommittedWithHome(sasDir: string): string | undefined {
  if (!isIn(sasDir, join(homedir(), DEFAULT_SAS_FOLDER_NAME))) return undefined;
  const target = followed(sasDir);
  const root = repositoryAbove(target);
  if (root === undefined || !isTheDefaultSas(sasDir, root)) return undefined;
  return leftOutByGit(root, target) ? undefined : root;
}
