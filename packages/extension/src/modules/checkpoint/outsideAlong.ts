/**
 * What goes to the recycle bin with the records a rewind deletes and that its
 * journal cannot name by Id: records outside the checkpoint that hang from
 * them, and those its user does not see. The undo brings them back with those
 * records, as they were, and has only what the journal says of them to tell
 * that DataOps masked them since: their objects, then.
 */

import type { RewindDiff } from '@sandforge/shared';
import type { RewindPlan } from './rewindPlan.js';

/** The objects of what a pass's deletions take along unnamed. */
export interface OutsideAlong {
  /** Outside the checkpoint, holding records that hung from those to delete as the org was read. */
  outside: string[];
  /** Under those to delete, not proven to be seen whole by the user: their records go uncounted. */
  unseen: string[];
}

/**
 * The objects of what the deletions of `plan` take along unnamed, from the
 * read `diff` it was made on. What hangs from them outside the checkpoint
 * stays, and keeps them, unless `outsideGoes`.
 */
export function outsideAlongOf(
  diff: Pick<RewindDiff, 'objects' | 'unseen'>,
  plan: Pick<RewindPlan, 'objects' | 'along'>,
  outsideGoes: boolean,
): OutsideAlong {
  const goes = new Set<string>();
  for (const { objectApiName, deleted, withParentDeleted } of plan.objects) {
    if (deleted + (withParentDeleted ?? 0) > 0) goes.add(objectApiName);
  }
  for (const { objectApiName, count } of plan.along) if (count > 0) goes.add(objectApiName);
  const outside = new Set<string>();
  for (const object of diff.objects) {
    if (!goes.has(object.objectApiName)) continue;
    // What Salesforce wrote about them goes with them, asked for or not.
    const along = [...(outsideGoes ? object.outside : []), ...(object.platformRows ?? [])];
    for (const { objectApiName, count } of along) {
      if (count > 0) outside.add(objectApiName);
    }
  }
  const unseen = new Set<string>();
  for (const { objectApiName, children } of diff.unseen ?? []) {
    if (goes.has(objectApiName)) for (const child of children) unseen.add(child);
  }
  return { outside: [...outside].sort(), unseen: [...unseen].sort() };
}
