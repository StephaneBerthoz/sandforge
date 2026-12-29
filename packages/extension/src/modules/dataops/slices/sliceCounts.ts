/**
 * What a write of a masking in slices did, added to the slice its rows are of.
 *
 * A slice counted among its rows masked those the org had taken but for a
 * field: a set finished by a resume was done, each of its records said masked,
 * over a passport one of them still held.
 */

import type { MaskedWork } from '../heldBySnapshot.js';
import type { MaskingTally } from '../maskingTally.js';
import type { BackupSlice } from './backupSet.js';

/** What a tally holds of what a slice counts. */
export interface SliceCounts {
  masked: number;
  nothing: number;
  gone: number;
  keeps: number;
}

/** What the tally holds now, to add to a slice what a write did. */
export function countsNow(tally: MaskingTally): SliceCounts {
  return {
    masked: tally.masked,
    nothing: tally.nothingToMask,
    gone: tally.deletedSince ?? 0,
    keeps: tally.values?.keep ?? 0,
  };
}

/** What it held as the run began: nothing but the rows the runs before it left with a value. */
export function countsAtFirst(tally: MaskingTally): SliceCounts {
  return { masked: 0, nothing: 0, gone: 0, keeps: tally.values?.keepBefore ?? 0 };
}

/** Add to a slice what its tally counted since `before`, and the rows still with no answer. */
export function addToSlice(
  slice: BackupSlice,
  { tally, progress }: MaskedWork,
  before: SliceCounts,
): void {
  const now = countsNow(tally);
  slice.masked += now.masked - before.masked;
  slice.nothingToMask += now.nothing - before.nothing;
  slice.deletedSince += now.gone - before.gone;
  const keeps = Math.max(0, (slice.keepAValue ?? 0) + now.keeps - before.keeps);
  if (keeps > 0) slice.keepAValue = keeps;
  else delete slice.keepAValue;
  const unanswered = progress.unconfirmed?.length ?? 0;
  if (unanswered > 0) slice.unanswered = unanswered;
  else delete slice.unanswered;
}
