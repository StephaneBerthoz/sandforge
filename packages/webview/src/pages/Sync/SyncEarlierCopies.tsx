import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncEarlierCopies, SyncRunCopies } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** Props for {@link SyncEarlierCopiesNotice}. */
export interface SyncEarlierCopiesNoticeProps {
  sourceOrgId: string;
  targetOrgId: string;
  /** The objects the run inserts without a key: those it would write a second copy of. */
  objects: readonly string[];
  /** The configuration the run is of, when it may be saved: its runs leave what earlier ones copied. */
  configId?: string;
  /** Where it is said: before a Quick Sync, or before a history entry's Run again. */
  context: 'quickSync' | 'runAgain';
  /** When the run beside it was last deleted, an ISO date: a deletion made while it is shown is asked about again. */
  deletedAt?: string;
  testId?: string;
}

/** What one of those runs left, and where its records are deleted from. */
const RunCopies: React.FC<{
  copies: SyncRunCopies;
  /** Whether it is the last run between the orgs, and not one before it. */
  last: boolean;
  context: SyncEarlierCopiesNoticeProps['context'];
}> = ({ copies: { run, objects, mayHold = [], unread }, last, context }) => {
  const { t } = useTranslation();
  const wordsOf = (of: SyncRunCopies['objects']) => ({
    date: formatStoredDate(run.startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
    objects: listWords(
      of.map(({ objectApiName, count }) => `${objectApiName} (${formatNumber(count)})`),
      (key) => t(key),
    ),
  });
  /** A session of the Real-Time tab is removed on that tab, never from the history. */
  const createdWords = (): string => {
    const words = wordsOf(objects);
    if (!last) {
      return run.realtime
        ? t('sync.earlierCopies.sessionBefore', words)
        : t('sync.earlierCopies.before', words);
    }
    if (run.realtime) {
      return context === 'quickSync'
        ? t('sync.earlierCopies.quickSyncSession', words)
        : t('sync.earlierCopies.runAgainSession', words);
    }
    return context === 'quickSync'
      ? t('sync.earlierCopies.quickSync', words)
      : t('sync.earlierCopies.runAgain', words);
  };
  return (
    <>
      {objects.length > 0 && <p className="text-xs text-status-warning">{createdWords()}</p>}
      {mayHold.length > 0 && (
        <p className="text-xs text-status-warning">
          {last
            ? t('sync.earlierCopies.mayHold', wordsOf(mayHold))
            : t('sync.earlierCopies.mayHoldBefore', wordsOf(mayHold))}
        </p>
      )}
      {unread !== undefined && (
        <p className="text-[11px] text-text-secondary">
          {t('sync.earlierCopies.unread', { reason: unread })}
        </p>
      )}
    </>
  );
};

/**
 * What the last runs between the same orgs left in the target, said before a
 * run that inserts the same objects again: a Quick Sync, which keeps no
 * configuration, or a Run again of the history.
 *
 * Every re-run inserted every record again, and no screen said so: a Quick
 * Sync run each week to refresh a sandbox added a full copy of every record
 * each time. A run of a saved configuration leaves as they are the records
 * its earlier runs copied, and says so; any other is told how many the last
 * run created that the target still holds.
 */
export const SyncEarlierCopiesNotice: React.FC<SyncEarlierCopiesNoticeProps> = ({
  sourceOrgId,
  targetOrgId,
  objects,
  configId,
  context,
  deletedAt,
  testId,
}) => {
  const { t } = useTranslation();
  const shownSince = useRef(new Date().toISOString());
  const query = useBridgeQuery<{ copies: SyncEarlierCopies }>(
    'sync:earlier-copies',
    {
      sourceOrgId,
      targetOrgId,
      objects: [...objects],
      ...(configId !== undefined ? { configId } : {}),
    },
    {
      errorType: 'sync:remove:error',
      skip: objects.length === 0 || sourceOrgId === '' || targetOrgId === '',
    },
  );
  const { refetch } = query;
  const nothingToAsk = objects.length === 0;
  // The copies it counted are gone with that deletion: it went on saying that
  // a run would insert them a second time.
  useEffect(() => {
    if (nothingToAsk || deletedAt === undefined || deletedAt <= shownSince.current) return;
    shownSince.current = deletedAt;
    refetch();
  }, [deletedAt, nothingToAsk, refetch]);
  const copies = query.data?.copies;
  if (!copies) return null;
  if (copies.leftAsIs) {
    return context === 'runAgain' ? (
      <p className="text-xs text-text-secondary" data-testid={testId}>
        {t('sync.earlierCopies.leftAsIs')}
      </p>
    ) : null;
  }
  const { run, objects: left, mayHold = [], olderRuns = [], unread } = copies;
  if (!run || left.length + mayHold.length === 0) return null;
  const lastRun = { run, objects: left, mayHold, ...(unread !== undefined ? { unread } : {}) };
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <RunCopies copies={lastRun} last context={context} />
      {olderRuns.map((older) => (
        <RunCopies key={older.run.runId} copies={older} last={false} context={context} />
      ))}
    </div>
  );
};
