import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncRunRemovalInfo } from '@sandforge/shared';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link SyncOpenCallLine}. */
export interface SyncOpenCallLineProps {
  /** The run or the session, as the list it is drawn in was read. */
  run: SyncRunRemovalInfo;
  testId: string;
}

/**
 * The call a run or a session left without its answer, over its removal. The
 * list it comes from is read once: the line stood on over a removal that had
 * swept what the call wrote and settled it, saying its rows were in the org.
 */
export const SyncOpenCallLine: React.FC<SyncOpenCallLineProps> = ({ run, testId }) => {
  const { t } = useTranslation();
  const settled = useRunDeletion(run.runId)?.callSettled === true;
  if (!run.inFlight || run.runningElsewhere || settled) return null;
  return (
    <p className="text-[11px] text-status-warning" data-testid={testId}>
      {t('runRemoval.sync.unfinishedInFlight', {
        count: run.inFlight.rows,
        formatted: formatNumber(run.inFlight.rows),
        object: run.inFlight.objectApiName,
      })}
    </p>
  );
};
