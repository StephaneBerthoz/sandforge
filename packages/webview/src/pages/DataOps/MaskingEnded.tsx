import React from 'react';
import { useTranslation } from 'react-i18next';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber } from '../../utils/formatters';
import { maskedInPartWords } from '../../utils/maskedInPartWords';
import { MASKING_ENDED_KEYS } from '../../utils/maskingStopped';
import type { MaskingEndedSaid } from './readMaskingEnded';
import { RefusedReasons } from './RefusedReasons';

/** Props for {@link MaskingEnded}. */
export interface MaskingEndedProps {
  said: MaskingEndedSaid;
  /** The org masked, as the user knows it. */
  org: string;
}

/**
 * How a masking run ended, or that it was stopped before its end: the records
 * it went through, those it masked in part, with the fields they keep, and
 * those that keep their values, the org's refusals grouped by reason under
 * them. A run that masked everything left the tab as it was before it: only
 * one short of a record was said, in a notification. One the org refused
 * whole read "0 records processed", its reason nowhere on the tab.
 */
export const MaskingEnded: React.FC<MaskingEndedProps> = ({ said, org }) => {
  const { t } = useTranslation();
  const line = useOutcomeFocus<HTMLParagraphElement>(said);
  const { why, processed, nothingToMask, notMasked, inPart, refused, refusals } = said;
  const counted = (count: number) => ({ count, formatted: formatNumber(count) });
  const allRefused = why === 'ended' && said.wroteNothing && processed === 0 && refused > 0;
  const inPartSaid = maskedInPartWords(inPart, t);
  const changed = said.changedMeanwhile ?? 0;
  const others =
    notMasked - refused - changed - inPart.reduce((sum, { records }) => sum + records, 0);
  const sentences = [
    ...(allRefused
      ? [t('dataops.maskingEnded.nothingWritten', { ...counted(refused), org })]
      : [
          t(MASKING_ENDED_KEYS[why], { org }),
          // None gone through whole, those masked in part say what it did.
          ...(processed > 0 || inPartSaid === ''
            ? [t('dataops.maskingEnded.processed', counted(processed))]
            : []),
        ]),
    ...(nothingToMask > 0 ? [t('dataops.maskingEnded.nothingToMask', counted(nothingToMask))] : []),
    ...(inPartSaid === '' ? [] : [inPartSaid]),
    ...(refused > 0 && !allRefused ? [t('dataops.maskingEnded.refused', counted(refused))] : []),
    ...(changed > 0 ? [t('dataops.maskingEnded.changedMeanwhile', counted(changed))] : []),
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
