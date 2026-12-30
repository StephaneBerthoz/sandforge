/**
 * What a run that writes made-up values over the records of an org says, at
 * its end, of the real ones their field history and their feed may still
 * hold: a sync that anonymizes, a clone that updates what it finds there.
 */

import type { WrittenOverHistoryLeft } from '@sandforge/shared';

import { commandOf, typedWord } from './invocation.js';
import { PURGE_COMMENTED_POSTS } from './maskingHistoryWords.js';

/**
 * A line per object whose history or feed holds a value of a field the run
 * replaced, or was not read, then the masking that deletes them; none for
 * none. Counts and names alone.
 *
 * @param target - The org the run wrote in, as its line names it.
 */
export function historyLeftLines(
  left: readonly WrittenOverHistoryLeft[] | undefined,
  target: string,
): string[] {
  if (left === undefined || left.length === 0) return [];
  const lines = left.map((each) => {
    const what = `${each.feed ? 'the feed' : 'the field history'} of the records written over`;
    if (each.unread !== undefined) {
      return `  ${each.objectApiName}: whether ${what} says the value from before was not read (${each.unread})`;
    }
    const commented = each.commented ?? 0;
    return (
      `  ${each.objectApiName}: ${each.atLeast ? 'at least ' : ''}${each.left ?? 0} ` +
      `${each.feed ? 'post(s)' : 'line(s)'} of ${each.historyObject ?? what} hold a value of a ` +
      'field this run replaced, the one from before when it changed it' +
      (commented > 0 ? `; people commented on ${commented} of them` : '')
    );
  });
  const head = 'kept beside what the run wrote:';
  const objects = [...new Set(left.filter((e) => (e.left ?? 0) > 0).map((e) => e.objectApiName))];
  if (objects.length === 0) return [head, ...lines];
  return [
    head,
    ...lines,
    '  another masking there deletes them for good, with those of before, one object a run:',
    ...objects.map((name) => {
      const commented = left.some((e) => e.objectApiName === name && (e.commented ?? 0) > 0);
      return (
        `    ${commandOf('dataops')} anonymize --org ${typedWord(target)} --object ${name} ` +
        `--anonymize-everything --purge-history${commented ? ` ${PURGE_COMMENTED_POSTS}` : ''}`
      );
    }),
  ];
}
