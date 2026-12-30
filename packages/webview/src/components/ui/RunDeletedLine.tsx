import React from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { formatStoredDate } from '../../utils/formatters';

/** Props for {@link RunDeletedLine}. */
export interface RunDeletedLineProps {
  /** The run the results are of, by the id its removal goes by. */
  runId: string | undefined;
  testId: string;
}

/**
 * That a run's records were deleted since, at the head of its results: what
 * follows is what the run did, and no more what the org holds. Nothing for a
 * run no removal took records of.
 */
export const RunDeletedLine: React.FC<RunDeletedLineProps> = ({ runId, testId }) => {
  const { t } = useTranslation();
  const deletion = useRunDeletion(runId);
  if (!deletion) return null;
  const date = formatStoredDate(deletion.at, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
  return (
    <p
      className="flex items-start gap-2 rounded-sm border border-subtle bg-surface-1 px-3 py-2 text-xs text-text-primary"
      role="status"
      data-testid={testId}
    >
      <Trash2 size={14} className="mt-0.5 shrink-0 text-text-secondary" aria-hidden="true" />
      <span>
        {t(
          deletion.gaveBack
            ? deletion.whole
              ? 'runResults.deletedSince.undone'
              : 'runResults.deletedSince.undonePart'
            : deletion.whole
              ? 'runResults.deletedSince.whole'
              : 'runResults.deletedSince.part',
          { date },
        )}
      </span>
    </p>
  );
};
