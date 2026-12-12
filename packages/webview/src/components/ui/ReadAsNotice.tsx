import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ReadAs } from '@sandforge/shared';

/** Props for {@link ReadAsNotice}. */
export interface ReadAsNoticeProps {
  /** How the run read the org: nothing is said of a read nobody made. */
  readAs?: ReadAs;
  /** The org read, by the name the page shows it under. */
  org: string;
  testId: string;
  className?: string;
}

/**
 * What a backup, a sync or a frozen extraction says beside what it read of an
 * org, when the user SandForge reads it as has no View All Data, or when that
 * could not be read: what that user cannot see is neither counted nor copied.
 * Never a refusal — a read bounded to what one user sees is often the one
 * wanted — and nothing for a user who sees every record.
 */
export const ReadAsNotice: React.FC<ReadAsNoticeProps> = ({ readAs, org, testId, className }) => {
  const { t } = useTranslation();
  if (readAs === undefined || ('viewAllData' in readAs && readAs.viewAllData)) return null;
  return (
    <p
      className={`text-xs text-status-warning${className ? ` ${className}` : ''}`}
      role="note"
      data-testid={testId}
    >
      {'unread' in readAs
        ? t('readAs.unread', {
            org,
            // SandForge's own reason in the page's language; the org's in its words.
            reason:
              readAs.code === 'NO_ANSWER_WITHIN'
                ? t('readAs.noAnswerWithin', { limit: readAs.limit })
                : readAs.unread,
          })
        : t('readAs.bounded', { org })}
    </p>
  );
};
