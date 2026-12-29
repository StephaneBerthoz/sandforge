/**
 * What `sandforge sync` says of the objects a run reads for the records
 * related to the others' alone (`SyncObjectConfig.relatedOnly`), SFDMU's
 * `master: false`: how many it found, and an object no lookup ties to any
 * other, which it read whole.
 */

import type { SyncRelatedOutcome } from '@sandforge/shared';

/** One line an object read for its related records. */
export function relatedLines(related: readonly SyncRelatedOutcome[] | undefined): string[] {
  return (related ?? []).map(({ objectApiName, records, cut, unrelated }) => {
    if (unrelated) {
      return (
        `${objectApiName}: no lookup of the run ties it to another object, so every record its ` +
        'filter selects is read'
      );
    }
    return (
      `${objectApiName}: only the records related to those of the other objects are read, ` +
      `${records} found` +
      (cut ? ', and the bound of a read left others out' : '')
    );
  });
}
