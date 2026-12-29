/**
 * What a person accepted of the maskings and erasures DataOps made since a
 * checkpoint or a rewind, and up to when.
 *
 * In the panel the list is read first, and the run asked for later: a masking
 * that ended in between was given back too, on a yes said to another list. The
 * page sends the date its list gave, and what ended later refuses the run, for
 * the new list to be read; the preview the yes asks for, read again, sets
 * every masking aside then, under the new list. A command line says its flag
 * in the command that writes, for whatever ended by then, and sends no date.
 */

import type {
  CheckpointRefusal,
  OrgCheckpoint,
  RewindErasedSince,
  RewindMaskedSince,
} from '@sandforge/shared';
import {
  changedSince,
  erasedSinceRefusal,
  minuteOf,
  REWIND_NEW_LIST,
  type ChangedSince,
  type DataChangeMark,
} from './dataChangeMarks.js';

/** The two acceptances, neither of which stands for the other. */
export interface SinceAccepted {
  /**
   * Give back, bring back or replay the fields a masking of DataOps wrote over
   * since. Not given, a rewind sets them aside, neither compared nor written
   * back, as its owner's `ignoredFields` are; an undo and a replay are refused
   * (`REWIND_PREDATES_ERASURE`). False says no; absent, a rewind that takes up
   * one asked to gives them back as it was asked (`acceptedBefore.ts`).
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
 * Of `marks`, those that ended after the list accepted, each kind by the date
 * of its own list: all of them when none was accepted by its date.
 */
export function marksAfterList(
  marks: readonly DataChangeMark[],
  { maskedShownAt, erasedShownAt }: SinceAccepted,
): DataChangeMark[] {
  return marks.filter((mark) => {
    const shownAt = mark.kind === 'erased' ? erasedShownAt : maskedShownAt;
    return shownAt === undefined || !listed(mark.at, shownAt);
  });
}

/** What of a checkpoint tells the maskings it holds the values from before. */
type HeldBefore = Pick<OrgCheckpoint, 'readFrom' | 'takenAt' | 'objects' | 'ignoredFields'>;

/**
 * What a rewind asked to give back what was masked would unmask of the
 * maskings of `marks` that ended after the list accepted; nothing when none
 * did. Told by the date each mark keeps: a list dates a masking killed on its
 * way from the moment it is read, later each time.
 */
export function maskedAfterList(
  marks: readonly DataChangeMark[],
  checkpoint: HeldBefore,
  accepted: SinceAccepted,
): RewindMaskedSince | undefined {
  if (accepted.acceptUnmask !== true || accepted.maskedShownAt === undefined) return undefined;
  return changedSince(marksAfterList(marks, accepted), checkpoint).maskedSince;
}

/**
 * The refusal of a rewind for what DataOps did since that was not accepted:
 * an erasure in `changed`, then what {@link maskedAfterList} names. What ended
 * after a list accepted is named alone: the rest of it was.
 */
export function rewindPredatesRefusal(
  orgName: string,
  marks: readonly DataChangeMark[],
  checkpoint: HeldBefore,
  accepted: SinceAccepted,
  { erasedSince }: Pick<ChangedSince, 'erasedSince'>,
  nothingDone: string,
): CheckpointRefusal | undefined {
  if (erasedSince !== undefined && !erasedAccepted(accepted, erasedSince)) {
    const later =
      accepted.acceptErased === true
        ? changedSince(marksAfterList(marks, accepted), checkpoint).erasedSince
        : undefined;
    return erasedSinceRefusal(
      orgName,
      later ?? erasedSince,
      nothingDone,
      accepted.acceptErased === true,
    );
  }
  const maskedSince = maskedAfterList(marks, checkpoint, accepted);
  if (maskedSince === undefined) return undefined;
  const { fields, madeAgain = [], notCompared = [], at } = maskedSince;
  const named = [...new Set([...fields, ...madeAgain, ...notCompared])];
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      `DataOps masked ${named.join(', ')} in ${orgName} on ${minuteOf(at)}, after the list you ` +
      'accepted was read: this rewind would give back the values from before that masking too. ' +
      `Rewind refused; ${REWIND_NEW_LIST}. ${nothingDone}`,
    reasons: [{ code: 'maskedSince', names: named, at, afterList: true }],
  };
}
