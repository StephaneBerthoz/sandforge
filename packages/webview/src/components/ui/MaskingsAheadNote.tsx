import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingsAhead } from '@sandforge/shared';
import type { BridgeQueryState } from '../../hooks/useBridgeQuery';
import { formatNumber } from '../../utils/formatters';

/** How long what is put back is read against the maskings left stopped: every record of a run. */
export const MASKINGS_AHEAD_TIMEOUT_MS = 10 * 60_000;

/** Props for {@link MaskingsAheadNote}. */
export interface MaskingsAheadNoteProps {
  /** What the host answers of the maskings, read as the confirmation opens. */
  read: Pick<BridgeQueryState<{ maskings?: MaskingsAhead }>, 'data' | 'loading' | 'error'>;
  /** The org the records come back to, as the user knows it. */
  org: string;
  /** Test id of the note. */
  testId: string;
}

/**
 * What an act that puts records back would do to the maskings left stopped on
 * the org, in the confirmation of that act: how many records come back in
 * clear per object, those that come back with the record they hang from
 * apart, and what becomes of each masking. Nothing where none had gone past a
 * record that comes back; a read that failed says so, and holds nothing back.
 */
export const MaskingsAheadNote: React.FC<MaskingsAheadNoteProps> = ({ read, org, testId }) => {
  const { t } = useTranslation();
  if (read.loading) {
    return (
      <p className="text-text-secondary" role="status" data-testid={`${testId}-reading`}>
        {t('maskingsAhead.reading', { org })}
      </p>
    );
  }
  if (read.error !== null) {
    return (
      <p className="text-status-warning wrap-break-word" data-testid={`${testId}-unanswered`}>
        {t('maskingsAhead.unanswered', { org, reason: read.error })}
      </p>
    );
  }
  const maskings = read.data?.maskings;
  if (!maskings) return null;
  const { inClear, forgotten, slices = [], neverRead = [], unread = [], stops, failed } = maskings;
  const counted = (count: number): { count: number; formatted: string } => ({
    count,
    formatted: formatNumber(count),
  });
  return (
    <ul className="flex flex-col gap-0.5 text-status-warning" data-testid={testId}>
      {inClear.map(({ objectApiName: object, records, along }) => (
        <li key={`clear-${object}`}>
          {t('maskingsAhead.inClear', { ...counted(records), object, org })}
          {along !== undefined && ` ${t('maskingsAhead.along', counted(along))}`}
        </li>
      ))}
      {forgotten && <li>{t('maskingsAhead.forgotten')}</li>}
      {slices.flatMap(({ setId, maskAgain, readAgain }) => [
        maskAgain !== undefined && (
          <li key={`mask-${setId}`}>
            {t('maskingsAhead.maskAgain', { ...counted(maskAgain), setId })}
          </li>
        ),
        readAgain !== undefined && (
          <li key={`read-${setId}`}>
            {t('maskingsAhead.readAgain', { ...counted(readAgain), setId })}
          </li>
        ),
      ])}
      {neverRead.map(({ setId, objectApiName: object, records }) => (
        <li key={`never-${setId}-${object}`}>
          {t('maskingsAhead.neverRead', { ...counted(records), setId, object })}
        </li>
      ))}
      {unread.map(({ objectApiName: object, reason }) => (
        <li key={`unread-${object}`}>{t('maskingsAhead.unread', { object, reason })}</li>
      ))}
      {stops !== undefined && <li>{t('maskingsAhead.stops', { org, reason: stops })}</li>}
      {failed !== undefined && <li>{t('maskingsAhead.failed', { org, reason: failed })}</li>}
    </ul>
  );
};
