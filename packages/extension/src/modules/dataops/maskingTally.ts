/**
 * What a masking run of DataOps did to each object, and what is said of it:
 * its status, its result, its entry in the audit trail.
 */

import type { AuditObjectCounts, AuditOutcome } from '@sandforge/shared';
import { emptyCounts } from '../audit/auditTrail.js';
import { RUN_CANCELLED } from '../forge/forgeAudit.js';
import type { ReadBackCount } from './maskingResume.js';

/** What a masking run did to one object, counted against the rows it held, and read back. */
export interface MaskingTally extends ReadBackCount {
  objectApiName: string;
  /** Rows the object held when the run counted them, before it wrote anything. */
  total: number;
  /** Rows written back masked. */
  masked: number;
  /** Rows read none of whose masked fields held anything: done, with nothing to write. */
  nothingToMask: number;
  /** Rows the org refused to update: they keep their original values. */
  refused: number;
  /**
   * Rows of the update the run ended on, whose answer never came back: the
   * org may hold them masked, or as they were.
   */
  unanswered: number;
  /** Whether the run read the object to its last row. */
  done: boolean;
  /**
   * Of a run in slices, rows of a slice's snapshot the org no longer had when
   * the run wrote them: deleted since, they hold nothing to mask, and are
   * neither refused nor left.
   */
  deletedSince?: number;
  /**
   * Of a run in slices, rows created while it went in a range a slice had
   * already masked, or past its last slice: no snapshot holds them, so they
   * are left, and a resume masks them with a snapshot of their own.
   */
  late?: number;
}

/**
 * Rows of an object the run never reached, counted from the rows it held: none
 * once the run read the object to its end, whatever was deleted meanwhile.
 */
export function notReached(tally: MaskingTally): number {
  if (tally.done) return 0;
  return Math.max(
    0,
    tally.total -
      tally.masked -
      tally.nothingToMask -
      tally.refused -
      tally.unanswered -
      (tally.deletedSince ?? 0),
  );
}

/**
 * Rows of an object that may still hold their original values: refused,
 * never reached, or sent in a call whose answer never came back.
 */
export function notMasked(tally: MaskingTally): number {
  return tally.refused + tally.unanswered + notReached(tally) + (tally.late ?? 0);
}

/** A masking run's counts over every object, as its result carries them. */
export function maskingTotals(tallies: readonly MaskingTally[]): {
  recordsProcessed: number;
  recordsFailed: number;
  recordsNotMasked: number;
} {
  return tallies.reduce(
    (sum, t) => ({
      recordsProcessed: sum.recordsProcessed + t.masked + t.nothingToMask,
      recordsFailed: sum.recordsFailed + t.refused,
      recordsNotMasked: sum.recordsNotMasked + notMasked(t),
    }),
    { recordsProcessed: 0, recordsFailed: 0, recordsNotMasked: 0 },
  );
}

/**
 * What a masking run comes to: success only when every row it counted was
 * masked or held nothing to mask, failure when none was, partial otherwise. A
 * cancel that came before anything was written is still partial, as it always
 * was: the run was stopped, not refused.
 */
export function maskingStatus(
  tallies: readonly MaskingTally[],
  cancelled: boolean,
): 'success' | 'partial' | 'failure' {
  const { recordsProcessed, recordsFailed, recordsNotMasked } = maskingTotals(tallies);
  if (recordsNotMasked === 0) return 'success';
  if (recordsProcessed > 0) return 'partial';
  return cancelled && recordsFailed === 0 ? 'partial' : 'failure';
}

/**
 * How the audit trail records a masking run: as it came to, unless the user
 * stopped it short of a row — cancelled once it masked a row or had one
 * refused, its counts saying which; stopped, under the code of a run
 * cancelled before it wrote, when it had done neither. A run the user stopped
 * was recorded as partial whether or not it had masked anything, as a run the
 * org refused part of is. One that stopped at the org's API limit keeps its
 * status: the limit stopped it, not the user.
 */
export function maskingAuditOutcome(
  tallies: readonly MaskingTally[],
  status: 'success' | 'partial' | 'failure',
  cancelled: boolean,
): { outcome: AuditOutcome; code?: string } {
  if (!cancelled || status === 'success') return { outcome: status };
  const { recordsProcessed, recordsFailed } = maskingTotals(tallies);
  return recordsProcessed + recordsFailed > 0
    ? { outcome: 'cancelled' }
    : { outcome: 'stopped', code: RUN_CANCELLED };
}

/** Per object, the rows a run left holding their original values: `Contact 500, Lead 450`. */
export function leftByObject(tallies: readonly MaskingTally[]): string {
  return tallies
    .filter((t) => notMasked(t) > 0)
    .map((t) => `${t.objectApiName} ${notMasked(t)}`)
    .join(', ');
}

/**
 * Per object, what the result of a masking run says: the rows counted, the
 * rows done with — masked, or holding nothing to mask — the rows the org
 * refused, and the rows still holding their original values.
 */
export function maskingResultObjects(tallies: readonly MaskingTally[]): Array<{
  objectApiName: string;
  total: number;
  processed: number;
  failed: number;
  notMasked: number;
  alreadyMasked?: number;
}> {
  return tallies.map((t) => ({
    objectApiName: t.objectApiName,
    total: t.total,
    processed: t.masked + t.nothingToMask,
    failed: t.refused,
    notMasked: notMasked(t),
    ...(t.readBack ? { alreadyMasked: t.alreadyMasked ?? 0 } : {}),
  }));
}

/**
 * Per object, what the audit trail keeps of a masking run: the rows masked as
 * updated, the rows the org refused as failed, and the rows the run never
 * reached — a cancel, the API limit or the failure it ended on kept them from
 * the org — as not sent. An object with no row to mask is left out.
 */
export function maskingAuditCounts(tallies: readonly MaskingTally[]): AuditObjectCounts[] {
  return tallies
    .filter((t) => t.total > 0 || t.masked + t.refused > 0)
    .map((t) => {
      const left = notReached(t);
      return {
        ...emptyCounts(t.objectApiName),
        updated: t.masked,
        // A call with no answer is counted failed, and apart: it may have
        // masked any of its rows.
        failed: t.refused + t.unanswered,
        ...(t.unanswered > 0 ? { mayHaveBeenWritten: t.unanswered } : {}),
        ...(left > 0 ? { notSent: left } : {}),
      };
    });
}
