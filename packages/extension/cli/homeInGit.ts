/**
 * What a command line says of the folder it keeps its files in when git may
 * commit it with the rest of a home folder: the folder, the repository and
 * the line of its `.gitignore` that ends it (`committedWithHome.ts`).
 *
 * Said once a process, on stderr, by whatever the command keeps first: its
 * store, its entry in the audit trail, a replay, a run of the users. The
 * scripts an environment runs leave it to the environment, which says it once
 * for them all.
 */

import {
  committedWithHomeNote,
  type CommittedWithHome,
} from '../src/modules/frozendataset/committedWithHome.js';
import { isIn } from '../src/modules/frozendataset/sasFolder.js';
import { journalDirOf } from './journalDir.js';
import { relayedByAnEnvironment } from './relayWords.js';
import { saidLine } from './saidLine.js';

/** The folders this process has spoken of. */
const said = new Set<string>();

/**
 * Say on stderr, the first time, that git may commit the folder `kept` is in.
 *
 * @param kept - A folder the command keeps its files in.
 * @returns The same words, said now or before, for the `notes` of an answer;
 *   undefined when git leaves the folder out, or commits none of the home.
 */
export function sayCommittedWithHome(kept: string = journalDirOf()): string | undefined {
  if (relayedByAnEnvironment()) return undefined;
  let note: CommittedWithHome | undefined;
  try {
    note = committedWithHomeNote(kept, journalDirOf());
  } catch {
    // A home folder the system does not name: nothing is known of it, and no run stops for it.
    return undefined;
  }
  if (note === undefined) return undefined;
  if (!said.has(note.folder)) {
    said.add(note.folder);
    process.stderr.write(`warning: ${saidLine(note.message)}\n`);
  }
  return note.message;
}

/** {@link sayCommittedWithHome}, of a file in the shared folder alone: a file kept elsewhere is where a person asked. */
export function sayCommittedFile(file: string): void {
  if (isIn(file, journalDirOf())) sayCommittedWithHome(file);
}
