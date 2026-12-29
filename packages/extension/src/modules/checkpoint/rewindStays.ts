/**
 * What was to go to the recycle bin with a record the rewind's removal left:
 * the contacts of an account it kept for a record of another object that had
 * come to hang from it, or that the org refused to delete. Such an account
 * takes nothing along, and what was counted going with it stayed, though the
 * rewind had set out to delete it and nothing held it: a rewind left 2,971
 * contacts that way, and could only say that they still differed.
 *
 * The rewind plans once more with those records told apart
 * (`RewindPlanInput.stays`): they are not deleted again, and what was to go
 * with them is deleted on its own, or goes with what does go.
 */

import { spooledRows } from './orgStreams.js';
import type { RecordKeySet } from './spooledRunRecords.js';

/** What a removal of the rewind was handed, and what it left of it. */
export interface RemovalLeft {
  /** What goes with a record handed to it, per object: see `RewindPlan.along`. */
  along: ReadonlyArray<{ file: string }>;
  /** Per object, the records it was handed that are still in the org. */
  left: ReadonlyMap<string, Pick<RecordKeySet, 'has'>>;
}

/**
 * Add to `stays` the records a removal left that others were to go with;
 * whether one was not among them yet.
 */
export async function addStays(
  stays: RecordKeySet,
  { along, left }: RemovalLeft,
): Promise<boolean> {
  const before = stays.size;
  const leftSets = [...left.values()];
  if (leftSets.length === 0) return false;
  for (const { file } of along) {
    for await (const { parent } of spooledRows(file)) {
      if (typeof parent !== 'string' || stays.has(parent)) continue;
      if (leftSets.some((held) => held.has(parent))) stays.add(parent);
    }
  }
  return stays.size > before;
}
