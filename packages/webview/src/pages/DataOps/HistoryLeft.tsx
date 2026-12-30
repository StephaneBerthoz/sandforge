import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingHistoryLeft } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/**
 * What a verification read of the field history of one masked object, or of
 * its feed: the lines or the posts that still hold a value of a masked field,
 * those people commented on among the posts, none, or why it was not read.
 */
export const HistoryLeft: React.FC<{ history: MaskingHistoryLeft }> = ({ history }) => {
  const { t } = useTranslation();
  const left = history.left ?? 0;
  const commented = history.commented ?? 0;
  const about = { object: history.objectApiName, history: history.historyObject };
  const count = { count: left, formatted: formatNumber(left) };
  const line = left > 0 ? 'text-status-error' : 'text-text-secondary';
  if (history.feed) {
    const of = { object: history.objectApiName, feed: history.historyObject };
    return (
      <p className={line} data-testid={`masking-verify-history-${history.objectApiName}-feed`}>
        {history.unread !== undefined
          ? t('dataops.verify.history.feed.unread', { ...of, code: history.unread })
          : left > 0
            ? t('dataops.verify.history.feed.left', { ...of, ...count })
            : t('dataops.verify.history.feed.none', of)}
        {commented > 0 &&
          ` ${t('dataops.verify.history.feed.commented', {
            count: commented,
            formatted: formatNumber(commented),
          })}`}
      </p>
    );
  }
  return (
    <p className={line} data-testid={`masking-verify-history-${history.objectApiName}`}>
      {history.notTracked
        ? t('dataops.verify.history.notTracked', { object: history.objectApiName })
        : history.unread !== undefined
          ? t('dataops.verify.history.unread', {
              object: history.objectApiName,
              code: history.unread,
            })
          : left > 0
            ? t('dataops.verify.history.left', { ...about, ...count })
            : t('dataops.verify.history.none', about)}
    </p>
  );
};
