/**
 * What the org did not say to a masking of recognized personal fields: how it
 * classifies the fields of the objects written, or which others hold a field
 * it classifies, when the masking names none. What an admin alone classified
 * as personal keeps its value there, which the run is stopped for before its
 * first write (`CLASSIFICATION_UNREAD`).
 */

import type { AutomaticMaskingPlan } from '@sandforge/shared';

import type { UnreadClassificationQuestion } from '../../core/precheck/unreadClassification.js';

/** What a plan says of the reads the org refused. */
export type MaskingNotSaid = Pick<
  AutomaticMaskingPlan,
  'classificationRefused' | 'classifiedObjectsUnread'
>;

/**
 * The objects of an automatic plan whose classification the org refused, but
 * for those the masking reaches no record of. One no rule masks a field of is
 * counted nowhere, and stays: what its admin classified is all it may hold.
 * The search for the others stays with them, whatever the records of those
 * the templates mask: an object the org was not heard on may hold all of its
 * personal data.
 *
 * @param plan - The automatic template's plan; none for a template of written
 *   rules, which reads no classification.
 * @param objects - The records the masking reaches of each object, null when
 *   they could not be counted.
 */
export function notSaidToMasking(
  plan: MaskingNotSaid | undefined,
  objects: ReadonlyArray<{ objectApiName: string; count: number | null }>,
): Pick<UnreadClassificationQuestion, 'unread' | 'search'> {
  const empty = new Set(
    objects.filter((o) => o.count === 0).map((o) => o.objectApiName.toLowerCase()),
  );
  const search = plan?.classifiedObjectsUnread;
  return {
    unread: (plan?.classificationRefused ?? []).filter(
      ({ objectApiName }) => !empty.has(objectApiName.toLowerCase()),
    ),
    ...(search !== undefined ? { search } : {}),
  };
}
