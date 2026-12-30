/**
 * The objects a masking of recognized personal fields writes without the org
 * saying how it classifies their fields: what an admin alone classified as
 * personal keeps its value there, which the run is stopped for before its
 * first write (`CLASSIFICATION_UNREAD`).
 */

import type { AutomaticMaskingPlan } from '@sandforge/shared';

import type { UnreadClassification } from '../../core/precheck/unreadClassification.js';

/**
 * The objects of an automatic plan whose classification the org refused, but
 * for those the masking reaches no record of. One no rule masks a field of is
 * counted nowhere, and stays: what its admin classified is all it may hold.
 *
 * @param plan - The automatic template's plan; none for a template of written
 *   rules, which reads no classification.
 * @param objects - The records the masking reaches of each object, null when
 *   they could not be counted.
 */
export function unreadOfMasking(
  plan: Pick<AutomaticMaskingPlan, 'classificationRefused'> | undefined,
  objects: ReadonlyArray<{ objectApiName: string; count: number | null }>,
): UnreadClassification[] {
  const empty = new Set(
    objects.filter((o) => o.count === 0).map((o) => o.objectApiName.toLowerCase()),
  );
  return (plan?.classificationRefused ?? []).filter(
    ({ objectApiName }) => !empty.has(objectApiName.toLowerCase()),
  );
}
