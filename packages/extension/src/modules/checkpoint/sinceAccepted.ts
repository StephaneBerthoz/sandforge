/**
 * What a person accepted of the maskings and erasures DataOps made since a
 * checkpoint or a rewind, and up to when.
 *
 * In the panel the list is read first, and the run asked for later: a masking
 * that ended in between was given back too, on a yes said to another list. The
 * page sends the date its list gave, and what ended later refuses the run, for
 * the new list to be read. A command line says its flag in the command that
 * writes, for whatever ended by then, and sends no date.
 */

import type {
  CheckpointRefusal,
  OrgCheckpoint,
  RewindErasedSince,
  RewindMaskedSince,
} from '@sandforge/shared';
import { changedSince, minuteOf, type DataChangeMark } from './dataChangeMarks.js';

/** The two acceptances, neither of which stands for the other. */
export interface SinceAccepted {
  /**
   * Give back, bring back or replay the fields a masking of DataOps wrote over
   * since. Not given, a rewind sets them aside, neither compared nor written
   * back, as its owner's `ignoredFields` are; an undo and a replay are refused
   * (`REWIND_PREDATES_ERASURE`).
   */
  acceptUnmask?: boolean;
  /** When the last masking of the list accepted ended (`RewindMaskedSince.at`); absent, any is. */
  maskedShownAt?: string;
  /**
   * Go on even though DataOps erased a person's records since: not given,
   * refused (`REWIND_PREDATES_ERASURE`) before anything is written.
   */
  acceptErased?: boolean;
  /** As {@link maskedShownAt}, of the erasures (`RewindErasedSince.at`). */
  erasedShownAt?: string;
}

/** Whether a run that ended `at` was on the list whose last one ended at `shownAt`. */
function listed(at: string, shownAt: string | undefined): boolean {
  return shownAt === undefined || Date.parse(at) <= Date.parse(shownAt);
}

/** Whether giving back the values `masked` names, if any, was accepted, the last masking included. */
export function unmaskAccepted(
  { acceptUnmask, maskedShownAt }: SinceAccepted,
  masked: Pick<RewindMaskedSince, 'at'> | undefined,
): boolean {
  return acceptUnmask === true && (masked === undefined || listed(masked.at, maskedShownAt));
}

/** As {@link unmaskAccepted}, of the people `erased` names. */
export function erasedAccepted(
  { acceptErased, erasedShownAt }: SinceAccepted,
  erased: Pick<RewindErasedSince, 'at'> | undefined,
): boolean {
  return acceptErased === true && (erased === undefined || listed(erased.at, erasedShownAt));
}

/**
 * The refusal of a rewind asked to give back what was masked, for the maskings
 * of `marks` that ended after the list accepted; nothing when none did. Told by
 * the date each mark keeps: a list dates a masking killed on its way from the
 * moment it is read, later each time.
 */
export function maskedAfterListRefusal(
  orgName: string,
  marks: readonly DataChangeMark[],
  checkpoint: Pick<OrgCheckpoint, 'readFrom' | 'takenAt' | 'objects' | 'ignoredFields'>,
  { acceptUnmask, maskedShownAt }: SinceAccepted,
  nothingDone: string,
): CheckpointRefusal | undefined {
  if (acceptUnmask !== true || maskedShownAt === undefined) return undefined;
  const later = marks.filter((mark) => !listed(mark.at, maskedShownAt));
  const { maskedSince } = changedSince(later, checkpoint);
  if (maskedSince === undefined) return undefined;
  const { fields, madeAgain = [], notCompared = [], at } = maskedSince;
  const named = [...new Set([...fields, ...madeAgain, ...notCompared])];
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      `DataOps masked ${named.join(', ')} in ${orgName} on ${minuteOf(at)}, after the list you ` +
      'accepted was read: this rewind would give back the values from before that masking too. ' +
      `Rewind refused; preview it again, then accept what the new list says. ${nothingDone}`,
  };
}
