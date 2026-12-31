/**
 * The key a journal's calls are printed under, in a file of its own beside
 * the journal (`printKeyFile.ts`).
 *
 * Before a call goes, the journal keeps what tells each of its rows from
 * another: a print of what the row writes, for a run stopped during the call
 * to be taken up. A print anyone can compute gave back what a row of one field
 * holds to whoever was handed the journal alone, with a question on a run or
 * out of a backup.
 *
 * The file is made before the first call that needs it, and gone once every
 * call is answered: past there nothing is looked for by these prints any more,
 * and nothing tells what they are of. A run stopped during a call leaves it,
 * for its resume and its removal to read, and it goes with the journal.
 */

import { printKeyFile, type PrintKeyFile } from '../../core/common/printKeyFile.js';
import { newPrintKey } from '../../core/common/rowPrints.js';

/** Where the key of a journal's prints is read, made and taken away. */
export type JournalKey = PrintKeyFile;

/** The file the key of the journal at `journalPath` is kept in, beside it. */
export function keyPathOf(journalPath: string): string {
  return `${journalPath.replace(/\.ndjson$/, '')}.key.json`;
}

/** The key of the journal on disk at `journalPath`; `readOnly` makes none and takes none away. */
export function nodeJournalKey(journalPath: string, options: { readOnly?: true } = {}): JournalKey {
  return printKeyFile(keyPathOf(journalPath), options);
}

/** The key of every journal this process holds in memory, which no disk sees. */
const IN_MEMORY = newPrintKey();

/** The key of a journal held in memory: one for all of them, so that the text of one opens another. */
export function memoryJournalKey(): JournalKey {
  return { read: () => IN_MEMORY, make: () => IN_MEMORY, forget: () => {} };
}
