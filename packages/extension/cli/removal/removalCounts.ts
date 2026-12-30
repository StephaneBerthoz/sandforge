import type { ForgeRemovalFilesLeft, ForgeUndoObjectResult } from '@sandforge/shared';
import { keptAsChangedWords, keptForThoseThatStay } from './keptWords.js';

/**
 * What became of one object's records in a removal, in the same words whatever
 * wrote them: a clone, a sync, a seed, a frozen dataset's load. Each count that
 * is not zero has its words: a count left out read as a removal that had
 * nothing to say of what it left (`closingCounts.test.ts` walks them).
 */

/** Of a clone's removal: settles as gone the records of the run found nowhere. */
export const ACCEPT_NOT_VISIBLE = '--accept-not-visible';

/**
 * The counts of one object that are not zero, in words, or nothing.
 *
 * @param of - What wrote the records, as its command calls it.
 */
export function removalCounts(object: ForgeUndoObjectResult, of = 'run'): string {
  return [
    object.deleted > 0 ? `${object.deleted} deleted` : '',
    object.alreadyGone > 0 ? `${object.alreadyGone} already gone` : '',
    (object.notVisible ?? 0) > 0
      ? `${object.notVisible} not visible to this user (${notVisibleWhy(object)})`
      : '',
    (object.acceptedGone ?? 0) > 0
      ? `${object.acceptedGone} found nowhere, settled as gone at your word (${ACCEPT_NOT_VISIBLE})`
      : '',
    ...keptAsChangedWords(object, of),
    keptForThoseThatStay(object),
    object.refused > 0 ? `${object.refused} refused` : '',
    (object.notReached ?? 0) > 0 ? `${object.notReached} not reached` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Where records a removal could not see were looked for. */
export const notVisibleWhy = ({ binUnread }: Pick<ForgeUndoObjectResult, 'binUnread'>): string =>
  binUnread
    ? 'not found, and the recycle bin could not be read'
    : 'neither found nor in the recycle bin';

/**
 * The files attached to an object's records the removal deleted, which stay in
 * the org: the run did not create them, and the removal leaves them there.
 */
export function filesLeftLine(files: ForgeRemovalFilesLeft, of = 'run'): string {
  const more = files.count > files.names.length ? ', …' : '';
  return (
    `${files.count} file(s) attached to them stay in the org, as the ${of} did not create them: ` +
    `${files.names.join(', ')}${more}`
  );
}

/** The objects that went with their parent without being looked at, on a line; none when there is none. */
export const uncheckedLines = (unchecked: readonly string[]): string[] =>
  unchecked.length > 0 ? [`not checked, deleted with their parent: ${unchecked.join(', ')}`] : [];
