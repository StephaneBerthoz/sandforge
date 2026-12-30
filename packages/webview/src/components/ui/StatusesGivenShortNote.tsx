import React from 'react';
import { useTranslation } from 'react-i18next';
import type { StatusesGivenShort } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link StatusesGivenShortNote}. */
export interface StatusesGivenShortNoteProps {
  /** Per object, the records given their status back without all of their rows. */
  entries: ReadonlyArray<StatusesGivenShort & { objectApiName: string }>;
  /** Set where what the run created can be removed, and the run played again. */
  removable?: boolean;
  testId: string;
}

/**
 * The orders a run gave their status back without all of their products: the
 * platform asks for one, so the order reads as activated, and the refused
 * product alone was named. Says which, and how to make them whole.
 */
export const StatusesGivenShortNote: React.FC<StatusesGivenShortNoteProps> = ({
  entries,
  removable = false,
  testId,
}) => {
  const { t } = useTranslation();
  if (entries.length === 0) return null;
  const short = entries.filter(({ records }) => records > 0);
  return (
    <div
      className="rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning flex flex-col gap-0.5"
      role="status"
      data-testid={testId}
    >
      <ul className="flex flex-col gap-0.5">
        {short.map(({ objectApiName, lacking, records, named }) => (
          <li key={objectApiName}>
            {t('runResults.givenShort.records', {
              object: objectApiName,
              count: records,
              lacking,
              ids:
                named.map(({ id }) => id).join(', ') +
                (records > named.length ? ` (+${formatNumber(records - named.length)})` : ''),
            })}
          </li>
        ))}
        {entries.map(
          ({ objectApiName, lacking, notCounted = 0 }) =>
            notCounted > 0 && (
              <li key={`${objectApiName}:notCounted`}>
                {t('runResults.givenShort.notCounted', {
                  object: objectApiName,
                  count: notCounted,
                  lacking,
                })}
              </li>
            ),
        )}
      </ul>
      {short.length > 0 && (
        <p>{t(removable ? 'runResults.givenShort.wayOutClone' : 'runResults.givenShort.wayOut')}</p>
      )}
    </div>
  );
};
