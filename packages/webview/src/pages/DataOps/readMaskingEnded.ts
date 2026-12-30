import type {
  MaskedInPart,
  MaskingEndedShort,
  MaskingTiedObject,
  RefusedRows,
} from '@sandforge/shared';

/** What the Masking tab says of a run that ended (`MaskingEnded.tsx`, fetched with the tab). */
export interface MaskingEndedSaid {
  /** Whether its user stopped it, or it stopped itself short of the org's daily requests. */
  why: MaskingEndedShort['why'];
  /** The records it went through: masked, or holding nothing to mask. */
  processed: number;
  /** The records that keep their values, or some: refused, not reached, left for want of a copy, or masked in part. */
  notMasked: number;
  /** Of those, by object, the ones masked in part, with the fields that keep what they held. */
  inPart: readonly MaskedInPart[];
  /** Of those gone through, the records that held nothing to mask. */
  nothingToMask: number;
  /** Of those that keep their values, the ones the org refused; 0 of a run in slices, whose own result counts them. */
  refused: number;
  /** Of those, the ones left as someone changed them while their update waited: the org refused none. */
  changedMeanwhile?: number;
  /** Nothing is masked, by this run or by the one it resumes. */
  wroteNothing: boolean;
  /** Why it refused them, by object. */
  refusals: readonly RefusedRows[];
  /**
   * The objects of the maskings that had stopped and whose records it masked
   * too, one list a masking: those are given up. Absent when there are none.
   */
  covered?: string[];
  /** The records of other objects tied to those it masked, which keep what they hold. */
  tied?: MaskingTiedObject[];
  /** Whether it kept the values it wrote over: said of those records alone, where it wrote. */
  kept?: boolean;
}

/** The objects of each masking an answer says the run gave up, having masked what it left. */
function readCovered(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return (value as Array<{ objects?: unknown } | null>).map((one) =>
    Array.isArray(one?.objects) ? one.objects.join(', ') : '',
  );
}

/** The counts of a masking's answer; null before one, or of an answer that counts nothing. */
export function readMaskingEnded(answer: Record<string, unknown> | null): MaskingEndedSaid | null {
  const processed = answer?.recordsProcessed;
  if (typeof processed !== 'number') return null;
  const count = (value: unknown): number => (typeof value === 'number' ? value : 0);
  const covered = readCovered(answer?.covered);
  const wroteNothing = answer?.wroteNothing === true;
  const changed = answer?.slices === undefined ? count(answer?.recordsChangedMeanwhile) : 0;
  return {
    why:
      answer?.cancelled === true ? 'cancelled' : answer?.stoppedAtApiLimit ? 'apiLimit' : 'ended',
    processed,
    notMasked: count(answer?.recordsNotMasked),
    inPart: Array.isArray(answer?.maskedInPart) ? (answer.maskedInPart as MaskedInPart[]) : [],
    nothingToMask: count(answer?.recordsNothingToMask),
    refused: answer?.slices === undefined ? count(answer?.recordsFailed) - changed : 0,
    ...(changed > 0 ? { changedMeanwhile: changed } : {}),
    wroteNothing,
    refusals: Array.isArray(answer?.refusals) ? (answer.refusals as RefusedRows[]) : [],
    ...(covered.length > 0 ? { covered } : {}),
    ...(Array.isArray(answer?.tied) && answer.tied.length > 0
      ? {
          tied: answer.tied as MaskingTiedObject[],
          ...(wroteNothing ? {} : { kept: typeof answer.valuesKeptIn === 'string' }),
        }
      : {}),
  };
}

/**
 * Whether a masking left the org as it was with records still to mask: it has
 * no value to put back, and a verification would find each one it left.
 */
export function leftTheOrgAsItWas(said: MaskingEndedSaid | null): boolean {
  return said !== null && said.wroteNothing && said.notMasked > 0;
}
