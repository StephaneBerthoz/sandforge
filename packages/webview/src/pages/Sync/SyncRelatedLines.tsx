import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncRelatedOutcome } from '@sandforge/shared';

/** Props for {@link SyncRelatedLines}. */
export interface SyncRelatedLinesProps {
  /** What the run, or a simulation, read of each object it reads for its related records alone. */
  related: readonly SyncRelatedOutcome[] | undefined;
  /** Test id of the list; each object's line adds its name. */
  testId: string;
}

/**
 * What a Sync run read of the objects it reads for the records related to
 * the others' alone, as the results step, the history detail and a
 * simulation say it: how many it found, that a bound left some out, and an
 * object no lookup ties to another, read whole.
 */
export const SyncRelatedLines: React.FC<SyncRelatedLinesProps> = ({ related, testId }) => {
  const { t } = useTranslation();
  if (!related || related.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-text-primary" data-testid={testId}>
      {related.map(({ objectApiName, records, cut, unrelated }) => (
        <li key={objectApiName} data-testid={`${testId}-${objectApiName}`}>
          {unrelated
            ? t('sync.related.unrelated', { object: objectApiName })
            : t('sync.related.line', { object: objectApiName, count: records })}
          {cut && <span className="text-status-warning"> {t('sync.related.cut')}</span>}
        </li>
      ))}
    </ul>
  );
};
