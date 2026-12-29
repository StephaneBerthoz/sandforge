import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SeedLimitCost } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { limitCostWords } from '../shared/limitCostWords';

/** Props of {@link SeedLimitNote}. */
export interface SeedLimitNoteProps {
  /** What the limit cost, in figures. */
  cost: SeedLimitCost;
  /** The object the records are of, named where the note stands apart from it. */
  objectApiName?: string;
  /** Whether the calls refused were updates, told apart from those that create the records. */
  ofUpdates?: boolean;
  testId?: string;
}

/**
 * What a Salesforce limit an automation of the org hit cost the records of an
 * object — a CSV import's, a copy's from another org or a seed's: which one,
 * the smaller calls the run sent, the records still refused and how to have
 * them written. The words of the run's log stood here, in English and with no
 * way out once the day's API requests allowed no smaller call.
 */
export const SeedLimitNote: React.FC<SeedLimitNoteProps> = ({
  cost,
  objectApiName,
  ofUpdates = false,
  testId = 'seed-limit-note',
}) => {
  const { t } = useTranslation();
  const { cause, refused } = limitCostWords(cost, t);
  const noRequests = cost.notTried > 0 && cost.allowed === 0;
  const jobSaid = (
    [
      ['jobWritten', cost.jobRowsAgain?.written],
      ['jobMayHaveWritten', cost.jobRowsAgain?.mayHaveWritten],
      ['jobLeft', cost.jobRowsAgain?.left],
    ] as const
  ).flatMap(([key, count = 0]) =>
    count > 0 ? [t(`seed.limits.${key}`, { count, formatted: formatNumber(count) })] : [],
  );
  return (
    <div
      className="flex flex-col gap-1 text-xs text-(--sf-text-secondary)"
      role="note"
      data-testid={testId}
    >
      <span className="font-medium text-(--sf-text-primary)">
        {objectApiName !== undefined && <span className="font-mono">{objectApiName} — </span>}
        {t(ofUpdates ? 'seed.limits.updatesTitle' : 'runResults.smallerCalls.title')}
      </span>
      <p>{cause}</p>
      {/* What became of the records a Bulk API job, and no call, was refused. */}
      {jobSaid.length > 0 && <p>{jobSaid.join(' ')}</p>}
      {refused.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
      {refused.length > 0 && (
        <p>{t(noRequests ? 'seed.limits.wayOutLater' : 'seed.limits.wayOut')}</p>
      )}
    </div>
  );
};
