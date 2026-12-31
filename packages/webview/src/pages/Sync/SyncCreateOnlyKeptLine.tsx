import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncCreateOnlyKept } from '@sandforge/shared';
import { withoutItsStatement } from '../../utils/quotedStatement';

/** Props for {@link SyncCreateOnlyKeptLine}. */
export interface SyncCreateOnlyKeptLineProps {
  /** The records that keep the target's own value, and in which fields. */
  kept: SyncCreateOnlyKept;
  /** Test id of the line. */
  testId: string;
}

/**
 * Of the records of an object a run updated, or its simulation would, those
 * that keep the target's own value in a field it takes only as a record is
 * created: a detail left under another parent than the source's. Nothing said
 * so, under a run that had succeeded.
 */
export const SyncCreateOnlyKeptLine: React.FC<SyncCreateOnlyKeptLineProps> = ({ kept, testId }) => {
  const { t } = useTranslation();
  const said = { count: kept.records, fields: kept.fields.join(', ') };
  return (
    <p className="text-xs text-status-warning" data-testid={testId}>
      {kept.unread === undefined
        ? t('sync.written.createOnlyKept', said)
        : t('sync.written.createOnlyKeptUnread', said)}
      {kept.unread !== undefined && (
        <>
          {` ${t('runResults.targetWords')} `}
          <span className="font-mono wrap-break-word">{withoutItsStatement(kept.unread)}</span>
        </>
      )}
    </p>
  );
};
