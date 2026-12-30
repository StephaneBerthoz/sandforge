import React from 'react';
import { useTranslation } from 'react-i18next';
import type { DataOpsAnonymizeCoverageResponse } from '@sandforge/shared';
import { objectReasonWords } from './dataOpsRefusal';

type Checkpoint = NonNullable<DataOpsAnonymizeCoverageResponse['payload']['checkpoint']>;

/** Props of {@link ResumeLeaves}. */
export interface ResumeLeavesProps {
  /** The run a resume would carry on, as the host offers it; none when it offers none. */
  checkpoint: Pick<Checkpoint, 'id' | 'recognizedSince' | 'recognizedSinceUnread'> | undefined;
  testId: string;
}

/**
 * What a resume of the automatic template leaves as it is: the fields personal
 * in the org since the run began, which its rules do not name. Said where
 * Resume is offered and where it is confirmed, before it is asked for.
 */
export const ResumeLeaves: React.FC<ResumeLeavesProps> = ({ checkpoint, testId }) => {
  const { t } = useTranslation();
  const fields = checkpoint?.recognizedSince ?? [];
  const unread = checkpoint?.recognizedSinceUnread;
  if (fields.length === 0 && unread === undefined) return null;
  return (
    <p className="text-xs text-status-warning" data-testid={testId}>
      {fields.length > 0 && t('dataops.resumeLeaves', { fields: fields.join(', ') })}
      {fields.length > 0 && unread !== undefined && ' '}
      {unread !== undefined &&
        t('dataops.resumeLeavesUnread', { reason: objectReasonWords(unread, t) })}
    </p>
  );
};
