/**
 * What `sandforge-frozen` refuses itself, before the panel's handler is asked
 * anything: a load into a production org, and a sas or a dataset inside the
 * repository.
 *
 * Both were the handler's to refuse. A production target went as the panel's
 * error, `GUARD_REFUSED` under `posted`, with no `refused` a pipeline reads
 * and no line naming its code, and its dry run named nothing a real load
 * would be refused for — where Seed and Sync type the target first and say
 * `PRODUCTION_TARGET`. A sas inside the repository was made, its store
 * written in it, before the handler's guard refused it.
 */

import { resolve } from 'node:path';
import {
  InsideRepoPathError,
  SasPathGuard,
  findRepoRoot,
} from '../src/modules/frozendataset/SasPathGuard.js';
import type { RunRefusal } from './runRefused.js';
import { productionTargetRefusal } from './targetKind.js';

/** The code a sas inside the repository is refused with, as the panel's handler codes it. */
export const SAS_PATH_REFUSED = 'SAS_PATH_REFUSED';

/** The target as the command typed it registering it (`typeOrg`). */
export interface TypedTargetOrg {
  id: string;
  orgType: string;
  edition?: string;
}

/**
 * Why a load will not write to `alias`: a production org, in the words Seed
 * and Sync refuse one with (`productionTargetRefusal`). Undefined for a
 * sandbox, a scratch org or a Developer Edition org.
 */
export function loadProductionRefusal(alias: string, org: TypedTargetOrg): RunRefusal | undefined {
  const message = productionTargetRefusal(
    alias,
    {
      id: org.id,
      sandbox: org.orgType === 'Sandbox',
      ...(org.edition !== undefined ? { edition: org.edition } : {}),
    },
    { tool: 'sandforge frozen', action: 'write', readOnly: '--dry-run' },
  );
  return message === undefined ? undefined : { code: 'PRODUCTION_TARGET', message };
}

/**
 * Why the command will not use `sasDir`: it is inside the repository the
 * command runs from, where the pairs of the source's records with the
 * target's it keeps would be versioned. Undefined outside it — and when no
 * repository holds the folder the command runs from: there is none for the
 * sas to be in. Asked so, the guard threw, and every step of a command run
 * outside a checkout ended on that error, exit 1, where it had run.
 *
 * @param guard - The repository's guard; found above the folder the command
 *   runs from unless given.
 */
export function sasInRepositoryRefusal(
  sasDir: string,
  guard?: SasPathGuard,
): RunRefusal | undefined {
  const repository = guard ?? repositoryGuard();
  if (repository === undefined || !repository.isInsideRepo(sasDir)) return undefined;
  return {
    code: SAS_PATH_REFUSED,
    message:
      `${new InsideRepoPathError(resolve(sasDir), repository.repoRoot).message} Nothing was created ` +
      'there: give --sas-dir, or the configuration’s sasDir, a folder outside it.',
  };
}

/**
 * Why the command will not read or write the dataset at `datasetDir`: it is
 * inside the repository the command runs from, as {@link sasInRepositoryRefusal}
 * refuses a sas there, under the same code. Refused by the panel's handler
 * alone, it ended as its error, `! frozen:load:error … [SAS_PATH_REFUSED]`,
 * with no `refused` a pipeline reads and no line naming the code. Undefined
 * outside it, and when no repository holds the folder the command runs from.
 *
 * @param guard - The repository's guard; found above the folder the command
 *   runs from unless given.
 */
export function datasetInRepositoryRefusal(
  datasetDir: string,
  guard?: SasPathGuard,
): RunRefusal | undefined {
  const repository = guard ?? repositoryGuard();
  if (repository === undefined || !repository.isInsideRepo(datasetDir)) return undefined;
  return {
    code: SAS_PATH_REFUSED,
    message:
      `${new InsideRepoPathError(resolve(datasetDir), repository.repoRoot).message} Nothing was ` +
      'read or written there: give --dataset, or the configuration’s datasetDir, a folder ' +
      'outside it.',
  };
}

/** The guard of the repository above the folder the command runs from; undefined when there is none. */
function repositoryGuard(): SasPathGuard | undefined {
  try {
    findRepoRoot(process.cwd());
  } catch {
    return undefined;
  }
  return new SasPathGuard();
}
