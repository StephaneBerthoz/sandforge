/**
 * What `sandforge-frozen` refuses itself, before the panel's handler is asked
 * anything: a load into a production org or a sandbox marked Staging, and a sas
 * or a dataset inside the repository.
 *
 * Both were the handler's to refuse. A production target went as the panel's
 * error, `GUARD_REFUSED` under `posted`, with no `refused` a pipeline reads
 * and no line naming its code, and its dry run named nothing a real load
 * would be refused for — where Seed and Sync type the target first and say
 * `PRODUCTION_TARGET`. A sas inside the repository was made, its store
 * written in it, before the handler's guard refused it.
 */

import { newSasRefusal } from '../src/modules/frozendataset/newSasPlace.js';
import { SasPathGuard } from '../src/modules/frozendataset/SasPathGuard.js';
import { stagingWords } from '../src/modules/checkpoint/stagingQuestion.js';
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
 * Why a load will not write to `alias`, a sandbox the editor marks Staging:
 * the panel refuses it (`assertLoadTier`), and no flag lifts it, as none lifts
 * the emptying of such a sandbox whole, refused under the same code.
 */
export function loadStagingRefusal(alias: string): RunRefusal {
  return {
    code: 'STAGING_ORG',
    message:
      `${stagingWords(alias)} A frozen dataset is loaded into none: pick another sandbox, or, ` +
      'if this one holds no real data, untick Staging in its Edit dialog on the Organizations ' +
      'page. Nothing was written.',
  };
}

/**
 * Why the command will not use `sasDir`: it is inside the repository the
 * command runs from, where the pairs of the source's records with the
 * target's it keeps would be versioned. Undefined outside it, and when no
 * repository holds the folder the command runs from.
 *
 * @param guard - The repository's guard; found above the folder the command
 *   runs from unless given.
 */
export function sasInRepositoryRefusal(
  sasDir: string,
  guard: SasPathGuard = new SasPathGuard(),
): RunRefusal | undefined {
  const refused = guard.refusalOf(sasDir);
  if (refused === undefined) return undefined;
  return {
    code: SAS_PATH_REFUSED,
    message:
      `${refused.message} Nothing was created ` +
      'there: give --sas-dir, or the configuration’s sasDir, a folder outside it.',
  };
}

/** The steps that add to the sas: a selection, an extraction, a load. */
const ADDS_TO_THE_SAS: ReadonlySet<string> = new Set(['select', 'extract', 'load']);

/**
 * Why `step` will not add to `sasDir`: a repository holds it, another than the
 * command's own, which {@link sasInRepositoryRefusal} refuses to every step.
 * Undefined for a step that reads, verifies or removes: what a sas already
 * keeps there stays in reach.
 */
export function newSasInRepositoryRefusal(sasDir: string, step: string): RunRefusal | undefined {
  const refused = ADDS_TO_THE_SAS.has(step) ? newSasRefusal(sasDir) : undefined;
  if (refused === undefined) return undefined;
  return {
    code: SAS_PATH_REFUSED,
    message:
      `${refused.message} Nothing was created there: give --sas-dir, or the configuration’s ` +
      'sasDir, a folder outside any repository. A load this sas already keeps is still verified, ' +
      'and its records deleted, with this folder named.',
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
  guard: SasPathGuard = new SasPathGuard(),
): RunRefusal | undefined {
  const refused = guard.refusalOf(datasetDir);
  if (refused === undefined) return undefined;
  return {
    code: SAS_PATH_REFUSED,
    message:
      `${refused.message} Nothing was ` +
      'read or written there: give --dataset, or the configuration’s datasetDir, a folder ' +
      'outside it.',
  };
}
