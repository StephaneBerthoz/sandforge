/**
 * The folders a selection, an extraction or a load of Frozen writes into, as
 * its handler takes them (`newSasPlace.ts` says where they may be).
 */

import { join } from 'node:path';

import { SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';
import { sasCommittedWithHome } from '../../modules/frozendataset/newSasPlace.js';
import { sendNotification, type HandlerDeps } from './HandlerTypes.js';

/** The windows told already that git may commit their sas with the home folder. */
const told = new WeakSet<HandlerDeps['broker']>();

/**
 * The sas a step adds to.
 *
 * @throws {InsideRepoPathError} When a repository would commit it.
 */
export function newSasDir(sasDir: string, deps: HandlerDeps): string {
  const dir = new SasPathGuard().assertOutsideRepo(sasDir);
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
