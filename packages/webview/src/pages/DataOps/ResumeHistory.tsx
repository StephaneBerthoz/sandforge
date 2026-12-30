import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingResumeObject } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props of {@link ResumeHistory}. */
export interface ResumeHistoryProps {
  /** What the run a resume would carry on left, per object; none when it is not offered. */
  objects: ReadonlyArray<Partial<MaskingResumeObject>> | undefined;
  testId: string;
}

/**
 * What a resume deletes of the field history and of the feed: what the run it
 * carries on was asked to delete, and left, a stop having come first or the
 * org not having read it. Said where the resume is confirmed: nothing brings
 * a deleted line or post back.
 */
export const ResumeHistory: React.FC<ResumeHistoryProps> = ({ objects, testId }) => {
  const { t } = useTranslation();
  const records = (objects ?? []).reduce((sum, o) => sum + (o.historyOf ?? 0), 0);
  if (records === 0) return null;
  return (
    <p className="text-xs text-status-warning" data-testid={testId}>
      {t('dataops.resumeDeletesHistory', { count: records, formatted: formatNumber(records) })}
    </p>
  );
};
