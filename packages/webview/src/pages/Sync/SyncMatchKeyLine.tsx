import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncMatchKeyOutcome } from '@sandforge/shared';

/** Props for {@link SyncMatchKeyLine}. */
export interface SyncMatchKeyLineProps {
  /** What the read of an object's key found, or a simulation finds a run would. */
  matchKey: SyncMatchKeyOutcome;
  /** A simulation's line: what a run would find. */
  simulated?: boolean;
  /** Test id of the line. */
  testId: string;
}

/**
 * What a Sync run matched on fields found in the target, of one object, as
 * the results step, the history detail and a simulation say it: the fields,
 * the records found, which it updated, those found by none, the rows refused
 * for their key, by why, and the key's fields written as read. Names and
 * counts alone: no value.
 */
export const SyncMatchKeyLine: React.FC<SyncMatchKeyLineProps> = ({
  matchKey,
  simulated,
  testId,
}) => {
  const { t } = useTranslation();
  const fields = matchKey.fields.join(', ');
  const reasons = (
    [
      ['ambiguous', matchKey.ambiguous],
      ['repeated', matchKey.repeated],
      ['empty', matchKey.empty],
      ['parentNotFound', matchKey.parentNotFound ?? 0],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([why, count]) => t(`sync.matchKey.${why}`, { count }));
  const counts = { fields, found: matchKey.found, notFound: matchKey.notFound };
  return (
    <div className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
      <p className="text-text-primary">
        {simulated ? t('sync.matchKey.wouldLine', counts) : t('sync.matchKey.line', counts)}
      </p>
      {reasons.length > 0 && (
        <p className="text-status-warning">
          {t('sync.matchKey.refused', { reasons: reasons.join(', ') })}
        </p>
      )}
      {matchKey.keptAsRead.length > 0 && (
        <p className="text-text-secondary">
          {t('sync.matchKey.keptAsRead', { fields: matchKey.keptAsRead.join(', ') })}
        </p>
      )}
    </div>
  );
};
