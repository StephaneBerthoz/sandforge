/** What a refused removal of one part of a clone says of the records its other parts hold. */
import type { ForgeRemovalLeftCount } from '@sandforge/shared';

/**
 * The words added to the refusal of a part with nothing to delete, while the
 * other parts of its run — the one it took up or retried, the one that did it
 * after — hold records: refused alone, the run read as having left nothing in
 * the org. Empty when they hold none.
 *
 * @param counts - What the other parts left, per part and object.
 */
export function otherPartsHoldWords(counts: readonly ForgeRemovalLeftCount[]): string {
  const records = counts.reduce((sum, { count }) => sum + count, 0);
  if (records === 0) return '';
  return (
    ' It went in parts, one taking up or retrying another, and the others still hold ' +
    `${records} record(s) in the org: delete them from the part that wrote them, on its own line in the history.`
  );
}
