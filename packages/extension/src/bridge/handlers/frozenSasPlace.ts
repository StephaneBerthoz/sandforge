/**
 * The folders a selection, an extraction or a load of Frozen writes into, as
 * its handler takes them (`newSasPlace.ts` says where they may be).
 */

import { join } from 'node:path';

import { loadRecordsLeft } from '../../modules/frozendataset/loadRecords.js';
import { InsideRepoPathError, SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';
import {
  mappedOrgIds,
  SasReferenceIdMappingStore,
} from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  newDatasetRefusal,
  newSasRefusal,
  sasCommittedWithHome,
} from '../../modules/frozendataset/newSasPlace.js';
import { sendNotification, type HandlerDeps } from './HandlerTypes.js';
import { tellCommittedWithHome } from './homeInGit.js';

/** The windows told already that git may commit their sas with the home folder. */
const told = new WeakSet<HandlerDeps['broker']>();

/**
 * A sas a step will not add to, which an earlier version may have loaded
 * from: the loads it keeps whose records are still in an org, undefined when
 * that could not be read. A load from another folder replaces none of them,
 * and the panel's removal reads the configured sas alone: told only to name
 * another folder, a person loaded the dataset a second time beside them.
 */
class RefusedSasError extends InsideRepoPathError {
  constructor(
    refused: InsideRepoPathError,
    readonly loadsLeft: number | undefined,
  ) {
    super(refused.resolvedPath, refused.repoRoot);
  }
}

/** The loads `sasDir` keeps, into any org, whose records a removal still takes. */
async function loadsLeftIn(sasDir: string, guard: SasPathGuard): Promise<number> {
  let left = 0;
  for (const orgId of await mappedOrgIds(sasDir, guard)) {
    const loads = await new SasReferenceIdMappingStore(sasDir, { guard, orgId }).recordedLoads();
    left += loads.filter((load) => loadRecordsLeft(load).length > 0).length;
  }
  return left;
}

/**
 * What the panel is told of a folder a repository holds: the folder, the
 * repository, and of a sas a step will not add to, the loads it keeps
 * (`loadsLeft`), or that they could not be read (`loadsUnread`).
 */
export function sasRefusalDetail(err: InsideRepoPathError): Record<string, unknown> {
  const kept = err instanceof RefusedSasError ? err.loadsLeft : 0;
  return {
    path: err.resolvedPath,
    repo: err.repoRoot,
    ...(kept === undefined ? { loadsUnread: true } : kept > 0 ? { loadsLeft: kept } : {}),
  };
}

/**
 * The sas a step adds to.
 *
 * @param replay - Set for a checkpoint replayed: its sas is the folder of its
 *   replays, which their store answers for, and is taken as it is, the person
 *   told when git may commit it.
 * @throws {InsideRepoPathError} When a repository holds it: the one SandForge
 *   was started from, or any other, then with the loads it keeps.
 */
export async function newSasDir(
  sasDir: string,
  deps: HandlerDeps,
  { replay }: { replay?: unknown } = {},
): Promise<string> {
  if (replay !== undefined) {
    tellCommittedWithHome(deps, sasDir);
    return sasDir;
  }
  const guard = new SasPathGuard();
  const dir = guard.assertOutsideRepo(sasDir);
  const refused = newSasRefusal(dir);
  if (refused) {
    throw new RefusedSasError(refused, await loadsLeftIn(dir, guard).catch(() => undefined));
  }
  const root = sasCommittedWithHome(dir);
  if (root !== undefined && !told.has(deps.broker)) {
    told.add(deps.broker);
    sendNotification(
      deps,
      'warning',
      'Frozen Dataset folder',
      `Your home folder is kept in git (${root}), and Frozen Dataset keeps the Ids of the ` +
        `source's records in it, in ${dir}. Add .sandforge-sas/ to ${join(root, '.gitignore')}, ` +
        'so that they are never committed, or name a folder outside any repository as sasDir in ' +
        'the configuration.',
      { autoDismissMs: null, code: 'FROZEN_SAS_IN_HOME_REPOSITORY' },
    );
  }
  return dir;
}

/**
 * The folder an extraction writes its dataset to.
 *
 * @throws {InsideRepoPathError} When the repository SandForge was started
 *   from, or the one of a folder open in the window, holds it.
 */
export function newDatasetDir(datasetDir: string, deps: HandlerDeps): string {
  const dir = new SasPathGuard().assertOutsideRepo(datasetDir);
  const refused = newDatasetRefusal(dir, deps.services?.getWorkspaceFolders?.() ?? []);
  if (refused) throw refused;
  return dir;
}
