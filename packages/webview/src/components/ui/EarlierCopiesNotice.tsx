import React from 'react';
import { useTranslation } from 'react-i18next';
import type { EarlierCopies } from '@sandforge/shared';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** Props for {@link EarlierCopiesNotice}. */
export interface EarlierCopiesNoticeProps {
  copies: EarlierCopies;
  /** What is about to run, as its page names it. */
  run: 'autopilot' | 'clone';
  /** The target, as the user knows it. */
  target: string;
  testId: string;
}

/**
 * What the last run between the same two orgs left in the target of the
 * records this one is about to insert again: said on the plan of an Autopilot
 * run and on the results of a simulated clone, with what deletes them first.
 */
export const EarlierCopiesNotice: React.FC<EarlierCopiesNoticeProps> = ({
  copies,
  run,
  target,
  testId,
}) => {
  const { t } = useTranslation();
  const { objects, mayHold = [] } = copies;
  const words = (of: EarlierCopies['objects']) => ({
    date: formatStoredDate(copies.startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
    target,
    objects: listWords(
      of.map(({ objectApiName, count }) => `${objectApiName} (${formatNumber(count)})`),
      (key) => t(key),
    ),
  });
  return (
    <div className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
      {objects.length > 0 && (
        <p className="text-status-warning">
          {run === 'autopilot'
            ? t('runResults.earlierCopies.autopilot', words(objects))
            : t('runResults.earlierCopies.clone', words(objects))}
        </p>
      )}
      {mayHold.length > 0 && (
        <p className="text-status-warning">
          {t('runResults.earlierCopies.mayHold', words(mayHold))}
        </p>
      )}
      {copies.unread !== undefined && (
        <p className="text-text-secondary">
          {t('runResults.earlierCopies.unread', { target, reason: copies.unread })}
        </p>
      )}
      {copies.takeBack === undefined ? (
        <p className="text-text-secondary">
          {run === 'autopilot'
            ? t('runResults.earlierCopies.deleteFirstInOrg', { target })
            : mayHold.length > 0
              ? t('runResults.earlierCopies.sweepFirst')
              : t('runResults.earlierCopies.deleteFirst')}
        </p>
      ) : (
        <p className="text-text-secondary">
          {t('runResults.earlierCopies.deleteFirstFromTerminal')}{' '}
          <code className="wrap-anywhere select-text">{copies.takeBack}</code>
        </p>
      )}
    </div>
  );
};
