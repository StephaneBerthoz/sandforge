/**
 * Why `--resume` cannot take up what it is given when that does not read: the
 * file, and what in it does not. Told that there was no journal there, or
 * that the clone was set up otherwise, a user looked for a file that was
 * there, and for a flag that had not changed.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { typedWord } from '../invocation.js';
import { parseRunSummary } from '../removal/sweepCli.js';

/** What to give `--resume` instead. */
const GIVE_A_JOURNAL =
  'Every run that writes says its journal as it starts (journal: …), under ' +
  'SANDFORGE_JOURNAL_DIR when it is set: give that file, or its run id. Nothing was written.';

/**
 * The file `value` names from the folder the command runs in, when one is
 * there: `clone.json` typed alone names it as `./clone.json` does.
 */
export function fileNamed(value: string): string | undefined {
  const file = resolve(value);
  return statSync(file, { throwIfNoEntry: false })?.isFile() === true ? file : undefined;
}

/** Why `--resume` finds no run at `path`: nothing there, or a file it cannot read as one. */
export async function noRunToTakeUpWords(
  journals: Pick<ForgeRunJournal, 'headUnread'>,
  path: string,
): Promise<string> {
  if (!path.endsWith('.ndjson') && existsSync(path)) {
    const read = parseRunSummary(readFileSync(path, 'utf8'));
    const why =
      'refusal' in read
        ? read.refusal.replace(/nothing of it to delete\.$/, 'nothing of it to take up.')
        : 'names no journal to take its run up from.';
    return `--resume ${path} ${why} ${GIVE_A_JOURNAL}`;
  }
  const unread = await journals.headUnread(path);
  return unread === undefined
    ? `--resume ${path}: there is no journal of a run there. ${GIVE_A_JOURNAL}`
    : `--resume ${path} is no journal this version can read: ${unread}. ${GIVE_A_JOURNAL}`;
}

/**
 * Why the run of the journal at `path` cannot be taken up, of one that says
 * nothing readable of how it was set up: begun before its journal kept it, or
 * kept in a way this version does not read. What it wrote can still be taken
 * back, and the clone run again whole.
 */
export function noSetupWords(path: string, unread: string | undefined): string {
  return (
    `--resume ${path}: ` +
    (unread === undefined
      ? 'the journal does not say how its run was set up'
      : `the journal says how its run was set up in a way this version cannot read (${unread})`) +
    `, and the run cannot be taken up: --remove ${typedWord(path)} deletes what it wrote, then ` +
    'run the clone again. Nothing was written.'
  );
}
