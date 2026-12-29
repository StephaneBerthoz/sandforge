import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeExecutionError } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** What an org answers a record whose unique value it holds already: it may hold the record itself. */
const HELD_ALREADY = 'DUPLICATE_VALUE';

/** Props for {@link ForgeRefusedEarlier}. */
export interface ForgeRefusedEarlierProps {
  /** The run's reports; nothing is said when none is of an earlier part. */
  reports: readonly ForgeExecutionError[];
}

/**
 * The records the earlier parts of a run taken up lost, per object: refused or
 * held back then, not sent again, and counted in none of this part's totals,
 * which read as a run that wrote everything.
 */
export const ForgeRefusedEarlier: React.FC<ForgeRefusedEarlierProps> = ({ reports }) => {
  const { t } = useTranslation();
  const earlier = reports.flatMap(({ objectApiName, refusedEarlier }) =>
    refusedEarlier ? [{ objectApiName, ...refusedEarlier }] : [],
  );
  if (earlier.length === 0) return null;
  return (
    <div
      className="rounded-md border border-status-warning/40 bg-status-warning/10 px-4 py-2 text-xs text-text-primary"
      role="status"
      data-testid="forge-results-refused-earlier"
    >
      <p className="font-medium">{t('forgeRun.refusedEarlier.title')}</p>
      <p className="mt-1">{t('forgeRun.refusedEarlier.hint')}</p>
      <ul className="mt-1 space-y-0.5">
        {earlier.map(({ objectApiName, rows, codes }) => (
          <li key={objectApiName} data-testid={`forge-results-refused-earlier-${objectApiName}`}>
            <span className="font-mono">{objectApiName}</span>{' '}
            {t('forgeRun.refusedEarlier.records', { count: rows, formatted: formatNumber(rows) })}
            {codes.length > 0 && <span className="font-mono"> ({codes.join(', ')})</span>}
          </li>
        ))}
      </ul>
      {earlier.some(({ codes }) => codes.includes(HELD_ALREADY)) && (
        <p className="mt-1" data-testid="forge-results-refused-earlier-held">
          {t('forgeRun.refusedEarlier.mayBeHeld', { code: HELD_ALREADY })}
        </p>
      )}
    </div>
  );
};
