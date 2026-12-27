/**
 * What the panel is told of the folder a run keeps its files in, when git may
 * commit it with the rest of a home folder (`committedWithHome.ts`): the
 * checkpoints, the replays and the runs of the users, which the command lines
 * keep in the same folder and say the same of.
 */

import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { auditTrailFolderOf } from '../../modules/audit/diskAuditTrail.js';
import { committedWithHomeNote } from '../../modules/frozendataset/committedWithHome.js';
import { followed } from '../../modules/frozendataset/SasPathGuard.js';
import { sendNotification, type HandlerDeps } from './HandlerTypes.js';

/** The code the panel words the warning by, of the folder and the repository most homes have. */
export const HOME_IN_REPOSITORY = 'HOME_IN_REPOSITORY';

/** The windows told already. */
const told = new WeakSet<HandlerDeps['broker']>();

/**
 * Tell the panel, once a window, that git may commit the folder `kept` is in,
 * and the line of the `.gitignore` that ends it. A folder of another name, or
 * a repository above the home folder, is said in the host's own words, which
 * name them: the panel's name `~/.sandforge` and the home folder.
 */
export function tellCommittedWithHome(
  deps: Pick<HandlerDeps, 'broker' | 'nextId' | 'log'>,
  kept: string,
): void {
  if (told.has(deps.broker)) return;
  // The trail's folder is one of the folder's own, and its module loads nothing more.
  const note = committedWithHomeNote(kept, dirname(auditTrailFolderOf()));
  if (note === undefined) return;
  told.add(deps.broker);
  const usual = note.folder === join(homedir(), '.sandforge') && note.root === followed(homedir());
  sendNotification(
    deps,
    'warning',
    'Folder of the runs',
    `${note.message.charAt(0).toUpperCase()}${note.message.slice(1)}`,
    { autoDismissMs: null, ...(usual ? { code: HOME_IN_REPOSITORY } : {}) },
  );
}
