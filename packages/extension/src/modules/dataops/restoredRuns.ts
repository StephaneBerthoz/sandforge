/**
 * What a restore does to the masking runs that stopped part way.
 *
 * A run that stopped keeps where it got, and a resume reads on from there: it
 * takes every record behind it for masked. A restore puts the values of those
 * records back, so a resume would leave them in clear and say it completed.
 * The place is forgotten before the restore writes, and the next run of the
 * template masks every record.
 */

import type { MaskingCheckpointStore } from './MaskingCheckpointStore.js';
import type { MaskingJournals } from './maskingWriteAhead.js';

/** What the result of a restore says once it made a masking run start over. */
export const RUN_FORGOTTEN =
  '; where a masking of these records had stopped is forgotten: run it again, and it masks ' +
  'every record';

/**
 * Forget where the masking runs of an org stopped that went through an object
 * a restore is about to write.
 *
 * @param checkpoints - The handler's checkpoints, which name the templates.
 * @param journals - Its journals: that of a run killed outright is adopted
 *   first, or the next reading would bring its place back.
 * @returns Whether a run was there to forget.
 */
export function forgetRunsPutBack(
  checkpoints: MaskingCheckpointStore,
  journals: Pick<MaskingJournals, 'adopted'>,
  orgId: string,
  objectApiName: string,
): boolean {
  let forgotten = false;
  for (const templateId of checkpoints.templatesOf(orgId)) {
    const kept = journals.adopted(orgId, templateId);
    if (kept.forgetPutBack(orgId, templateId, objectApiName)) forgotten = true;
  }
  return forgotten;
}
