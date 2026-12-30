/**
 * What a masking says as it ends. Of one an error stopped part way, for the
 * page to say in its own language: why it stopped, what it wrote, what is
 * left, and what carries it on. The page showed the English sentence written
 * for the command line, and nothing of the run once it was opened again. Of
 * one that ended by itself: its counts, and why it left records.
 */

import type {
  DataOpsAnonymizeResponse,
  MaskedInPart,
  MaskingCounts,
  MaskingEndedShort,
  MaskingStopped,
} from '@sandforge/shared';
import { whyCallFailed } from '../../core/common/whyCallFailed.js';
import { inPartWords, maskedInPartOf } from './maskedInPart.js';
import { changedMeanwhile, firstRefusal, whyNoneWent } from './changedMeanwhile.js';
import { historyToDeleteOf, type MaskingCheckpoint } from './MaskingCheckpointStore.js';
import { alreadyMaskedOf } from './maskingResume.js';
import {
  answerLost,
  butForTheirTexts,
  holdingTextsAlone,
  keptAValue,
  leftByObject,
  maskedNow,
  maskedWords,
  maskingResultObjects,
  maskingTotals,
  notMasked,
  rowsToResume,
  type MaskingTally,
} from './maskingTally.js';

/** What {@link maskingStoppedOf} is told beside the error and the counts. */
export interface StoppedRun {
  /** The org, as the user calls it. */
  org: string;
  /** Whether the org would not say what its duplicate rules wrote for the run. */
  duplicatesUnread?: boolean;
  /** Where the run stopped, once kept for a resume. */
  stoppedAt?: MaskingCheckpoint;
}

/** The run a resume carries on, as the page asks for it. */
function resumeOf(stoppedAt: MaskingCheckpoint): MaskingStopped['resume'] {
  const { id, savedAt, setId, rebuilt } = stoppedAt;
  const objects = stoppedAt.objects.flatMap(
    ({ objectApiName, refusedToStay, keepsAValue, copies }) => {
      const historyOf = historyToDeleteOf(stoppedAt, objectApiName);
      if (!refusedToStay && !keepsAValue && !copies && historyOf === 0) return [];
      return [
        {
          objectApiName,
          ...(refusedToStay ? { refusedToStay } : {}),
          ...(keepsAValue ? { keepAValue: keepsAValue.records } : {}),
          ...(copies ? { copiesLeft: copies.records } : {}),
          ...(historyOf > 0 ? { historyOf } : {}),
        },
      ];
    },
  );
  return {
    id,
    savedAt,
    ...(setId !== undefined ? { slices: true as const } : {}),
    ...(rebuilt ? { rebuilt } : {}),
    ...(objects.length > 0 ? { objects } : {}),
  };
}

/** What a masking of `org` did, however it ended: the records it masked whole apart from the others. */
function countsOf(tallies: readonly MaskingTally[], org: string): MaskingCounts {
  const butForAField = keptAValue(tallies);
  const inPart = maskedInPartOf(tallies);
  const textsAlone = holdingTextsAlone(tallies);
  const mayBeMasked = answerLost(tallies);
  const leftAsChanged = changedMeanwhile(tallies);
  return {
    org,
    masked: maskedNow(tallies),
    nothingToMask: maskingTotals(tallies).recordsNothingToMask ?? 0,
    left: tallies
      .filter((t) => notMasked(t) > 0)
      .map((t) => ({ objectApiName: t.objectApiName, records: notMasked(t) })),
    ...(butForAField > 0 ? { butForAField, inPart } : {}),
    ...(textsAlone > 0 ? { textsAlone } : {}),
    ...(mayBeMasked > 0 ? { mayBeMasked } : {}),
    ...(leftAsChanged > 0 ? { changedMeanwhile: leftAsChanged } : {}),
  };
}

/** What a masking `err` stopped did, and what carries it on. */
export function maskingStoppedOf(
  err: unknown,
  tallies: readonly MaskingTally[],
  { org, duplicatesUnread = false, stoppedAt }: StoppedRun,
): MaskingStopped {
  return {
    ...whyCallFailed(err),
    ...countsOf(tallies, org),
    ...(duplicatesUnread ? { duplicatesUnread: true as const } : {}),
    ...(stoppedAt ? { resume: resumeOf(stoppedAt) } : {}),
  };
}

/** The same in English, after the reason: what the command line prints. */
export function maskingStoppedSentence(reason: string, tallies: readonly MaskingTally[]): string {
  const unsure = answerLost(tallies);
  const left = maskingTotals(tallies).recordsNotMasked - keptAValue(tallies);
  return (
    `${reason} — ${maskedWords(tallies)} before it stopped` +
    (left > 0
      ? `; ${left} still hold their original values (${leftByObject(tallies)})` +
        `${butForTheirTexts(tallies)}.`
      : '.') +
    (unsure > 0
      ? ` ${unsure} of them may be masked all the same: the answer to their update was lost.`
      : '')
  );
}

/** What a masking that ended by itself left, for its notification: see {@link MaskingEndedShort}. */
export function maskingEndedShortOf(
  result: DataOpsAnonymizeResponse['payload'],
  tallies: readonly MaskingTally[],
  org: string,
): MaskingEndedShort {
  const { duplicates } = result;
  const refusal = firstRefusal(result.errors);
  return {
    why: result.cancelled ? 'cancelled' : result.stoppedAtApiLimit ? 'apiLimit' : 'ended',
    ...countsOf(tallies, org),
    ...(refusal
      ? { refusal: { objectApiName: refusal.objectApiName, said: refusal.message } }
      : {}),
    ...(duplicates?.unread !== undefined ? { duplicatesUnread: true as const } : {}),
    ...(duplicates && duplicates.sets > 0
      ? { duplicateSets: duplicates.sets }
      : duplicates && duplicates.items > 0
        ? { duplicateItems: duplicates.items }
        : {}),
  };
}

/** How a masking that ended by itself came to its end. */
export interface MaskingRanTo {
  status: 'success' | 'partial' | 'failure';
  /** Whether its user stopped it. */
  cancelled: boolean;
  /** The org's daily API requests, when it stopped short of them. */
  limit?: { apiUsage: number; apiLimit: number; usagePercent: number };
}

/** The counts of a masking, as its result carries them, over the run and object by object. */
export function maskingResultCounts(tallies: readonly MaskingTally[]): ReturnType<
  typeof maskingTotals
> & {
  alreadyMasked?: number;
  maskedInPart?: MaskedInPart[];
  objects: ReturnType<typeof maskingResultObjects>;
} {
  const inPart = maskedInPartOf(tallies);
  return {
    ...maskingTotals(tallies),
    ...(inPart.length > 0 ? { maskedInPart: inPart } : {}),
    ...alreadyMaskedOf(tallies),
    objects: maskingResultObjects(tallies),
  };
}

/** The records a masking left, for its line in the log: those masked in part apart. */
export function recordsLeftWords(tallies: readonly MaskingTally[]): string {
  const left = maskingTotals(tallies).recordsNotMasked - keptAValue(tallies);
  return [
    ...(left > 0 ? [`${left} record(s) not masked — ${leftByObject(tallies)}`] : []),
    ...[inPartWords(maskedInPartOf(tallies))].filter((said) => said !== ''),
  ].join('; ');
}

/** Of the records counted as failed, those the org refused, and those left as someone changed them. */
function failedOf(tallies: readonly MaskingTally[]): { refused: number; changed: number } {
  const changed = changedMeanwhile(tallies);
  return { refused: maskingTotals(tallies).recordsFailed - changed, changed };
}

/** Why a masking wrote none of its records, for the list of what is running. */
export function whyNoneWritten(tallies: readonly MaskingTally[]): string {
  return whyNoneWent(maskingTotals(tallies).recordsFailed, changedMeanwhile(tallies));
}

/** Why a masking that ended by itself left records, for its line in the log. */
export function whyRecordsLeft(
  tallies: readonly MaskingTally[],
  { cancelled, limit }: MaskingRanTo,
): string {
  if (cancelled) return 'cancelled';
  if (limit) return `stopped at ${limit.usagePercent}% of the org's API requests`;
  const { refused, changed } = failedOf(tallies);
  if (refused > 0) return 'refused by the org';
  if (changed > 0) return 'changed as their update waited to go again';
  if (rowsToResume(tallies) > 0) return 'not reached';
  if (keptAValue(tallies) > 0) return 'masked in part';
  if (tallies.some((t) => (t.neverChanged ?? 0) > 0)) {
    return 'left as Salesforce lets no one change them';
  }
  return tallies.some((t) => t.copiesLeft)
    ? 'copies of events Salesforce did not write'
    : 'left without a copy';
}
