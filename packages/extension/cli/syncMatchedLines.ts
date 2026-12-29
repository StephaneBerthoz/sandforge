/**
 * What `sandforge sync` says of the objects a run matches in the target and
 * never writes (`SyncConfig.matched`), SFDMU's `Readonly`: which records the
 * lookups of the others name, and what they name in the target. A record not
 * found leaves its lookups with the source's ids, which the target may refuse.
 */

import type { SyncMatchedOutcome } from '@sandforge/shared';

/** One line an object matched and never written, and one for the lookups left as read. */
export function matchedLines(matched: readonly SyncMatchedOutcome[] | undefined): string[] {
  return (matched ?? []).flatMap((object) => {
    const { objectApiName, matchKey, named, found, notFound, ambiguous, empty } = object;
    const left = [
      ...(notFound > 0 ? [`${notFound} the target holds none of`] : []),
      ...(ambiguous > 0 ? [`${ambiguous} it holds several of`] : []),
      ...(empty > 0 ? [`${empty} with an empty field there`] : []),
    ];
    return [
      `matched on ${matchKey.join(', ')}, never written: ${objectApiName}, ${found} found in ` +
        `the target of ${named} the lookups name`,
      ...(left.length > 0 ? [`  lookups left with the source's ids: ${left.join(', ')}`] : []),
    ];
  });
}
