/**
 * What the passes of a rewind stopped part way made again as drafts, and left
 * before the status the checkpoint holds went back: `RewindResult.draftsLeft`.
 */

import type { RewindResult } from '@sandforge/shared';

/**
 * The drafts of every pass, object by object, by their new Ids.
 *
 * @param named - How many Ids of an object are named: its count is of all.
 */
export function draftsLeftOf(
  passes: Iterable<{ readonly draftsLeft: ReadonlyMap<string, readonly string[]> }>,
  named: number,
): NonNullable<RewindResult['draftsLeft']> {
  const drafts = new Map<string, string[]>();
  for (const { draftsLeft } of passes) {
    for (const [objectApiName, ids] of draftsLeft) {
      drafts.set(objectApiName, [...(drafts.get(objectApiName) ?? []), ...ids]);
    }
  }
  return [...drafts].map(([objectApiName, ids]) => ({
    objectApiName,
    count: ids.length,
    ids: ids.slice(0, named),
  }));
}
