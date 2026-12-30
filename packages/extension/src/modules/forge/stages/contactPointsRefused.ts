/**
 * What a refused row goes again without, in a write that sends again only the
 * rows refused for a value the target does not take, or on their contact
 * points: Autopilot's, a CSV import's, a copy of records between orgs. Apart
 * from the other forms of a contact point (`contactPointForms.ts`), which
 * `refusedFields.ts` comes to need as it loads: it says a value that reaches
 * someone by what those forms are.
 */

import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import {
  INVALID_EMAIL_REFUSAL,
  RESTRICTED_PICKLIST_REFUSAL,
  refusedFields,
  type FieldToLeaveOut,
} from '../../../core/common/refusedFields.js';
import type { UnreachableField } from './contactPointForms.js';

/** What such a write knows of the fields of its rows. */
export interface ContactPointsOfAWrite {
  /** The contact point the write made unreachable by the payload's name for its field; none for a write that keeps them. */
  readonly fieldOf: (field: string) => UnreachableField | undefined;
  /** The field an upsert matches a row by, which it never goes without. */
  readonly keep?: string;
  /** The fields the target requires of a new row, in lower case; absent, nothing said which. */
  readonly required?: ReadonlySet<string>;
  /**
   * Whether the write gives a list the target requires a value of its own in
   * place of the one refused (`requiredLists.ts`): such a field is among those
   * named, for the write to give it one.
   */
  readonly givesRequiredLists?: boolean;
}

/**
 * Whether the target refused a row for a value it does not take: an address it
 * takes for none, or one a restricted picklist does not hold for it.
 */
export function refusedForAValue(details: readonly SaveErrorDetail[] | undefined): boolean {
  return (details ?? []).some(
    ({ statusCode }) =>
      statusCode === INVALID_EMAIL_REFUSAL || statusCode === RESTRICTED_PICKLIST_REFUSAL,
  );
}

/**
 * The fields a row goes again without, in a write that sends again nothing
 * else — Autopilot's, a CSV import's, a copy of records between orgs: those it
 * made unreachable that a validation rule refused, once their other forms are
 * tried; any address the target takes for none (`refusedFields`), written
 * unreachable or as read; and the value of a restricted picklist that does not
 * take it. Kept, such a value had its whole record left out, and what hangs
 * from it.
 *
 * Nothing when the refusal is of anything else — a rule's on a field the write
 * sent as read says how the record must be written, not that a value is none —
 * or of a value the target requires, but for a list the write gives another
 * value of: the row stays refused in the target's words, which name the field.
 */
export function valuesRefused(
  details: readonly SaveErrorDetail[] | undefined,
  payload: Record<string, unknown>,
  { fieldOf, keep, required, givesRequiredLists = false }: ContactPointsOfAWrite,
): FieldToLeaveOut[] | undefined {
  const fields = refusedFields(details, payload, keep);
  const ours = fields?.every(({ field, refusedBy }) =>
    refusedBy === 'invalid-email' || refusedBy === 'restricted-picklist'
      ? required?.has(field.toLowerCase()) !== true ||
        (givesRequiredLists && refusedBy === 'restricted-picklist')
      : refusedBy === 'validation-rule' && fieldOf(field) !== undefined,
  );
  return ours ? fields : undefined;
}
