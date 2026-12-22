/**
 * The folders a selection, an extraction or a load of Frozen writes into, as
 * its handler takes them (`newSasPlace.ts` says where they may be).
 */

import { join } from 'node:path';

import { SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';
import {
  newDatasetRefusal,
  newSasRefusal,
  sasCommittedWithHome,
} from '../../modules/frozendataset/newSasPlace.js';
import { sendNotification, type HandlerDeps } from './HandlerTypes.js';

/** The windows told already that git may commit their sas with the home folder. */
const told = new WeakSet<HandlerDeps['broker']>();

/**
 * The sas a step adds to.
 *
 * @throws {InsideRepoPathError} When a repository holds it: the one SandForge
 *   was started from, or any other.
 */
export function newSasDir(sasDir: string, deps: HandlerDeps): string {
  const dir = new SasPathGuard().assertOutsideRepo(sasDir);
  const refused = newSasRefusal(dir);
  if (refused) throw refused;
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
