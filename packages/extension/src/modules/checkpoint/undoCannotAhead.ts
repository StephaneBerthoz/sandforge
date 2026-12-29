/**
 * The objects of a checkpoint whose records a rewind to it may delete for
 * good, told as it is taken, before the run it is taken for writes: what the
 * rewind's own plan (`rewindPlan.ts`) finds record by record once the run
 * wrote, and refuses (`NO_UNDO`) until that was accepted.
 *
 * A clone of a case and its contact printed the command that rewinds to the
 * checkpoint it took, and that command was refused as printed: the case goes
 * before the contact it names, and Salesforce then keeps it in the recycle bin
 * for good. Nothing had said so beside the command.
 */

import type { CheckpointObject, RunCheckpointUndoCannot } from '@sandforge/shared';

const ACCOUNT_CONTACT_RELATION = 'AccountContactRelation';

/**
 * What the undo of a rewind to a checkpoint of `objects` could not bring back,
 * in their order. A lookup is named only when the checkpoint holds the object
 * it points at, which `restrictParents` is computed from: the rewind deletes
 * no other.
 */
export function undoCannotAhead(
  objects: ReadonlyArray<
    Pick<CheckpointObject, 'objectApiName' | 'undeletable' | 'restrictParents'>
  >,
): RunCheckpointUndoCannot[] {
  const said: RunCheckpointUndoCannot[] = [];
  for (const { objectApiName, undeletable, restrictParents = [] } of objects) {
    // A contact's relation to its own account goes and comes back with it.
    if (objectApiName === ACCOUNT_CONTACT_RELATION) {
      said.push({ objectApiName, when: 'otherAccount' });
      continue;
    }
    if (restrictParents.length > 0) {
      said.push({ objectApiName, when: 'beforeParent', fields: [...restrictParents] });
    }
    if (!undeletable) said.push({ objectApiName, when: 'parentStays' });
  }
  return said;
}
