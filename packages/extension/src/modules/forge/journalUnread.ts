/**
 * What is said of the journal of a clone that is there and does not read, by
 * whoever goes on without it: the look for an earlier copy, the sweep that
 * leaves the records of other runs alone, a removal that names its run.
 */

import { sayUnread } from '../../core/storage/unreadKept.js';
import type { ForgeRunJournal, ForgeRunJournalHead } from './ForgeRunJournal.js';

/** The head of the journal at `path`; undefined when none reads, which is said of a file that is there. */
export async function headOrSaid(
  journals: Pick<ForgeRunJournal, 'headAt' | 'headUnread'>,
  path: string,
): Promise<ForgeRunJournalHead | undefined> {
  const head = await journals.headAt(path);
  if (head) return head;
  const unread = await journals.headUnread(path);
  if (unread !== undefined) sayUnread(`The journal ${path}`, unread);
  return undefined;
}

/** Say what the journal at `path` holds of how its run was set up and does not read, if anything. */
export function saySetupUnread(
  path: string,
  { setupUnread }: Pick<ForgeRunJournalHead, 'setupUnread'>,
): void {
  if (setupUnread !== undefined) sayUnread(`How the run of ${path} was set up`, setupUnread);
}
