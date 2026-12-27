/**
 * The journal of this machine that the one a removal was given is a copy of.
 *
 * A run is taken back from its journal wherever the file stands: copied
 * beside a ticket, or moved out of `~/.sandforge` to be kept. What the removal
 * did was kept beside the copy alone, and the journals folder, which
 * `sandforge audit --left` and Reports read what is left from, went on naming
 * records no org held any more; a removal of the journal there found them
 * nowhere, and ended partial each time.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';

/**
 * The journal of the folder `journals` reads that names the same run as the
 * one at `filePath`, the same org under the same id: undefined when that one
 * is the folder's own, when it does not read, or when the folder holds none.
 */
export async function journalCopiedFrom(
  filePath: string,
  journals: Pick<ForgeRunJournal, 'headAt' | 'pathOf'>,
): Promise<string | undefined> {
  const run = await journals.headAt(filePath);
  if (!run) return undefined;
  const own = journals.pathOf(run.journalId);
  if (resolve(own) === resolve(filePath) || !existsSync(own)) return undefined;
  const there = await journals.headAt(own);
  return there?.journalId === run.journalId &&
    there.targetOrgId.slice(0, 15) === run.targetOrgId.slice(0, 15)
    ? own
    : undefined;
}
