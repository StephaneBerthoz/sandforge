import React from 'react';
import { useTranslation } from 'react-i18next';
import type { RefusedRows } from '@sandforge/shared';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber } from '../../utils/formatters';
import { RefusedReasons } from './RefusedReasons';

/** What {@link MaskingEnded} says of a masking run. */
export interface MaskingEndedSaid {
  /** The records it went through: masked, or holding nothing to mask. */
  processed: number;
  /** The records that keep their values: refused, not reached, or left for want of a copy. */
  notMasked: number;
  /** Of those gone through, the records that held nothing to mask. */
  nothingToMask: number;
  /** Of those that keep their values, the ones the org refused; 0 of a run in slices, whose own result counts them. */
  refused: number;
  /** Nothing is masked, by this run or by the one it resumes. */
  wroteNothing: boolean;
  /** Why it refused them, by object. */
  refusals: readonly RefusedRows[];
  /**
   * The objects of the maskings that had stopped and whose records it masked
   * too, one list a masking: those are given up. Absent when there are none.
   */
  covered?: string[];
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
  return {
    processed,
    notMasked: count(answer?.recordsNotMasked),
    nothingToMask: count(answer?.recordsNothingToMask),
    refused: answer?.slices === undefined ? count(answer?.recordsFailed) : 0,
    wroteNothing: answer?.wroteNothing === true,
    refusals: Array.isArray(answer?.refusals) ? (answer.refusals as RefusedRows[]) : [],
    ...(covered.length > 0 ? { covered } : {}),
  };
}

/**
 * Whether a masking left the org as it was with records still to mask: it has
 * no value to put back, and a verification would find each one it left.
 */
export function leftTheOrgAsItWas(said: MaskingEndedSaid | null): boolean {
  return said !== null && said.wroteNothing && said.notMasked > 0;
}

/** Props for {@link MaskingEnded}. */
export interface MaskingEndedProps {
  said: MaskingEndedSaid;
  /** The org masked, as the user knows it. */
  org: string;
}

/**
 * How a masking run ended: the records it went through, and those that keep
 * their values, the org's refusals grouped by reason under them. A run that
 * masked everything left the tab as it was before it: only one short of a
 * record was said, in a notification. One the org refused whole read
 * "0 records processed", its reason nowhere on the tab.
 */
export const MaskingEnded: React.FC<MaskingEndedProps> = ({ said, org }) => {
  const { t } = useTranslation();
  const line = useOutcomeFocus<HTMLParagraphElement>(said);
  const { processed, nothingToMask, notMasked, refused, refusals } = said;
  const counted = (count: number) => ({ count, formatted: formatNumber(count) });
  const allRefused = said.wroteNothing && processed === 0 && refused > 0;
  const others = notMasked - refused;
  const sentences = [
    allRefused
      ? t('dataops.maskingEnded.nothingWritten', { ...counted(refused), org })
      : t('dataops.maskingEnded.processed', { ...counted(processed), org }),
    ...(nothingToMask > 0 ? [t('dataops.maskingEnded.nothingToMask', counted(nothingToMask))] : []),
    ...(refused > 0 && !allRefused ? [t('dataops.maskingEnded.refused', counted(refused))] : []),
    ...(others > 0
      ? [
          refused > 0
            ? t('dataops.maskingEnded.othersKept', counted(others))
            : t('dataops.maskingEnded.notMasked', counted(others)),
        ]
      : []),
    ...(said.covered
      ? [
          t('dataops.waiting.covered', {
            count: said.covered.length,
            objects: [...new Set(said.covered)].join(', '),
          }),
        ]
      : []),
  ];
  return (
    <>
      <p
        ref={line}
        tabIndex={-1}
        role="status"
        className={`text-xs font-medium focus:outline-hidden ${
          allRefused ? 'text-status-error' : 'text-text-primary'
        }`}
        data-testid="anonymize-ended"
      >
        {sentences.join(' ')}
      </p>
      <RefusedReasons refusals={refusals} testIdPrefix="anonymize" />
    </>
  );
};
