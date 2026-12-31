import React from 'react';
import { useTranslation } from 'react-i18next';
import { idsNamed, type ForgeExecutionError } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link ForgeGoneFromSource}. */
export interface ForgeGoneFromSourceProps {
  /** The run's reports; nothing is said when none is of records gone. */
  reports: readonly ForgeExecutionError[];
  /** What the button that reads them again is called; absent when none is offered. */
  action?: string;
}

/**
 * The records a run that goes on from another found gone from its source, per
 * object: those the clone starts from, and those it was still to write. None
 * was tried, and none of its totals counts them: it read as a run that copied
 * everything.
 */
export const ForgeGoneFromSource: React.FC<ForgeGoneFromSourceProps> = ({ reports, action }) => {
  const { t } = useTranslation();
  const gone = reports.flatMap(({ objectApiName, goneFromSource }) =>
    goneFromSource ? [{ objectApiName, ...goneFromSource }] : [],
  );
  if (gone.length === 0) return null;
  return (
    <div
      className="rounded-md border border-status-warning/40 bg-status-warning/10 px-4 py-2 text-xs text-text-primary"
      role="status"
      data-testid="forge-results-gone-from-source"
    >
      <p className="font-medium">{t('forgeRun.goneFromSource.title')}</p>
      <p className="mt-1">{t('forgeRun.goneFromSource.hint')}</p>
      <ul className="mt-1 space-y-0.5">
        {gone.map(({ objectApiName, rows, ids, startedFrom = [] }) => (
          <li
            key={objectApiName}
            className="wrap-break-word"
            data-testid={`forge-results-gone-from-source-${objectApiName}`}
          >
            <span className="font-mono">{objectApiName}</span>
            {startedFrom.length > 0 && (
              <span>
                {' '}
                {t('forgeRun.goneFromSource.startsFrom', { ids: idsNamed(startedFrom) })}
              </span>
            )}
            {rows > 0 && (
              <span className={startedFrom.length > 0 ? 'block' : undefined}>
                {' '}
                {t('forgeRun.goneFromSource.records', {
                  count: rows,
                  formatted: formatNumber(rows),
                  ids: idsNamed(ids, rows),
                })}
              </span>
            )}
          </li>
        ))}
      </ul>
      {action !== undefined && (
        <p className="mt-1" data-testid="forge-results-gone-from-source-way-out">
          {t('forgeRun.goneFromSource.wayOut', { action })}
        </p>
      )}
    </div>
  );
};
