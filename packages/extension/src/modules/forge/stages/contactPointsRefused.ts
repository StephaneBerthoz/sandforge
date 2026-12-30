/**
 * What a row refused on its contact points goes again without, in a write
 * that sends again nothing else: Autopilot's, a CSV import's, a copy of
 * records between orgs. Apart from their other forms (`contactPointForms.ts`),
 * which `refusedFields.ts` comes to need as it loads: it says a value that
 * reaches someone by what those forms are.
 */

import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import {
  INVALID_EMAIL_REFUSAL,
  refusedFields,
  type FieldToLeaveOut,
} from '../../../core/common/refusedFields.js';
import type { UnreachableField } from './contactPointForms.js';

/** What a write that leaves nothing but contact points out of a row knows of its fields. */
export interface ContactPointsOfAWrite {
  /** The contact point the write made unreachable by the payload's name for its field; none for a write that keeps them. */
  readonly fieldOf: (field: string) => UnreachableField | undefined;
  /** The field an upsert matches a row by, which it never goes without. */
  readonly keep?: string;
  /** The fields the target requires of a new row, in lower case; absent, nothing said which. */
  readonly required?: ReadonlySet<string>;
}

/** Whether the target refused a row for an address it does not take for one. */
export function refusedForAnAddress(details: readonly SaveErrorDetail[] | undefined): boolean {
  return (details ?? []).some(({ statusCode }) => statusCode === INVALID_EMAIL_REFUSAL);
}

/**
 * The fields a row goes again without, in a write that sends again nothing but
 * its contact points — Autopilot's, a CSV import's, a copy of records between
 * orgs: those it made unreachable that a validation rule refused, once their
 * other forms are tried, and any address the target takes for none
 * (`refusedFields`), written unreachable or as read. Kept as read, such an
 * address had its whole record left out, and what hangs from it.
 *
 * Nothing when the refusal is of anything else, or of an address the target
 * requires: the row stays refused in the target's words, which name the field.
 */
export function contactPointsRefused(
  details: readonly SaveErrorDetail[] | undefined,
  payload: Record<string, unknown>,
  { fieldOf, keep, required }: ContactPointsOfAWrite,
): FieldToLeaveOut[] | undefined {
  const fields = refusedFields(details, payload, keep);
  const ours = fields?.every(({ field, refusedBy }) =>
    refusedBy === 'invalid-email'
      ? required?.has(field.toLowerCase()) !== true
      : refusedBy === 'validation-rule' && fieldOf(field) !== undefined,
  );
  return ours ? fields : undefined;
}
