import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CsvLimitCost } from '@sandforge/shared';
import { formatNumber } from '../../../utils/formatters';

/**
 * What a Salesforce limit an automation of the org hit cost the import: which
 * one, the smaller calls it sent, the records still refused and how to import
 * them. The words of the run's log stood here, in English and with no way out
 * once the day's API requests allowed no smaller call.
 */
export const CsvLimitNote: React.FC<{ cost: CsvLimitCost }> = ({ cost }) => {
  const { t } = useTranslation();
  const { automation, limit, from, size, extraCalls, refusedAlone, notTried, allowed } = cost;
  const noRequests = notTried > 0 && allowed === 0;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-(--sf-text-secondary)"
      role="note"
      data-testid="csv-notes"
    >
      <span className="font-medium text-(--sf-text-primary)">
        {t('runResults.smallerCalls.title')}
      </span>
      <p>
        {t('seed.csv.limits.cause', {
          count: from,
          who: automation ?? t('seed.csv.limits.someAutomation'),
          limit,
        })}{' '}
        {size !== undefined && t('seed.csv.limits.smaller', { count: extraCalls, size })}
      </p>
      {refusedAlone > 0 && <p>{t('seed.csv.limits.refusedAlone', { count: refusedAlone })}</p>}
      {notTried > 0 && (
        <p>
          {t(noRequests ? 'seed.csv.limits.noRequests' : 'seed.csv.limits.notTried', {
            count: notTried,
            allowed: formatNumber(allowed),
          })}
        </p>
      )}
      {refusedAlone + notTried > 0 && (
        <p>{t(noRequests ? 'seed.csv.limits.wayOutLater' : 'seed.csv.limits.wayOut')}</p>
      )}
    </div>
  );
};
