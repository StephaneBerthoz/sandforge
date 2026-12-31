import React from 'react';
import { useTranslation } from 'react-i18next';
import type { EarlierCopies, EarlierRunCopies } from '@sandforge/shared';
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

/** What one of those runs left, with what deletes it first. */
const RunCopies: React.FC<
  Pick<EarlierCopiesNoticeProps, 'run' | 'target'> & {
    copies: EarlierRunCopies;
    /** Whether it is the last run between the two orgs, and not one before it. */
    last: boolean;
  }
> = ({ copies, run, target, last }) => {
  const { t } = useTranslation();
  const { objects, mayHold = [] } = copies;
  const words = (of: EarlierRunCopies['objects']) => ({
    date: formatStoredDate(copies.startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
    target,
    objects: listWords(
      of.map(({ objectApiName, count }) => `${objectApiName} (${formatNumber(count)})`),
      (key) => t(key),
    ),
  });
  return (
    <>
      {objects.length > 0 && (
        <p className="text-status-warning">
          {!last
            ? t('runResults.earlierCopies.before', words(objects))
            : run === 'autopilot'
              ? t('runResults.earlierCopies.autopilot', words(objects))
              : t('runResults.earlierCopies.clone', words(objects))}
        </p>
      )}
      {mayHold.length > 0 && (
        <p className="text-status-warning">
          {last
            ? t('runResults.earlierCopies.mayHold', words(mayHold))
            : t('runResults.earlierCopies.mayHoldBefore', words(mayHold))}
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
    </>
  );
};

/**
 * What the last runs between the same two orgs left in the target of the
 * records this one is about to insert again: said on the plan of an Autopilot
 * run and on the results of a simulated clone, each run with what deletes its
 * records first.
 */
export const EarlierCopiesNotice: React.FC<EarlierCopiesNoticeProps> = ({
  copies,
  run,
  target,
  testId,
}) => (
  <div className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
    <RunCopies copies={copies} run={run} target={target} last />
    {copies.olderRuns?.map((older) => (
      <RunCopies key={older.startedAt} copies={older} run={run} target={target} last={false} />
    ))}
  </div>
);
