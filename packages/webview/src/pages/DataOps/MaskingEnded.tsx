import React from 'react';
import { useTranslation } from 'react-i18next';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber } from '../../utils/formatters';

/** What {@link MaskingEnded} says of a masking run. */
export interface MaskingEndedSaid {
  /** The records it went through: masked, or holding nothing to mask. */
  processed: number;
  /** The records that keep their values: refused, not reached, or left for want of a copy. */
  notMasked: number;
}

/** The counts of a masking's answer; null before one, or of an answer that counts nothing. */
export function readMaskingEnded(answer: Record<string, unknown> | null): MaskingEndedSaid | null {
  const processed = answer?.recordsProcessed;
  if (typeof processed !== 'number') return null;
  const notMasked = answer?.recordsNotMasked;
  return { processed, notMasked: typeof notMasked === 'number' ? notMasked : 0 };
}

/** Props for {@link MaskingEnded}. */
export interface MaskingEndedProps {
  said: MaskingEndedSaid;
  /** The org masked, as the user knows it. */
  org: string;
}

/**
 * How a masking run ended: the records it went through, and those that keep
 * their values. A run that masked everything left the tab as it was before
 * it: only one short of a record was said, in a notification.
 */
export const MaskingEnded: React.FC<MaskingEndedProps> = ({ said, org }) => {
  const { t } = useTranslation();
  const line = useOutcomeFocus<HTMLParagraphElement>(said);
  return (
    <p
      ref={line}
      tabIndex={-1}
      role="status"
      className="text-xs font-medium text-text-primary focus:outline-hidden"
      data-testid="anonymize-ended"
    >
      {t('dataops.maskingEnded.processed', {
        count: said.processed,
        formatted: formatNumber(said.processed),
        org,
      })}
      {said.notMasked > 0 &&
        ` ${t('dataops.maskingEnded.notMasked', {
          count: said.notMasked,
          formatted: formatNumber(said.notMasked),
        })}`}
    </p>
  );
};
