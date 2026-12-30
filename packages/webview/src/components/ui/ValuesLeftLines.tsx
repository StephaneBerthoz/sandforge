import React from 'react';
import { useTranslation } from 'react-i18next';
import type { WrittenOverHistoryLeft } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link ValuesLeftLines}. */
export interface ValuesLeftLinesProps {
  /** What the history and the feed of the records written over hold, as the run counted them. */
  left: readonly WrittenOverHistoryLeft[] | undefined;
  /** Test id of the lines. */
  testId: string;
}

/**
 * What a run that wrote made-up values over the records of an org left beside
 * them, as its result says it: the lines of field history and the posts of the
 * feed that hold a value of a field it replaced, those not read, and the
 * masking that deletes them. Nothing for a run that left none. Counts and
 * names alone.
 */
export const ValuesLeftLines: React.FC<ValuesLeftLinesProps> = ({ left, testId }) => {
  const { t } = useTranslation();
  if (!left || left.length === 0) return null;
  const held = left.filter((each) => (each.left ?? 0) > 0);
  return (
    <div className="flex flex-col gap-0.5 text-status-warning" data-testid={testId}>
      {left.map((each) => {
        const of = { object: each.objectApiName };
        const key = `${each.objectApiName}-${each.feed ? 'feed' : 'history'}`;
        if (each.unread !== undefined) {
          const unread = { ...of, code: each.unread };
          return (
            <p key={key}>
              {each.feed
                ? t('valuesLeft.feedUnread', unread)
                : t('valuesLeft.historyUnread', unread)}
            </p>
          );
        }
        const count = each.left ?? 0;
        const shown = formatNumber(count);
        const formatted = each.atLeast ? t('valuesLeft.atLeast', { formatted: shown }) : shown;
        const commented = each.commented ?? 0;
        return (
          <p key={key}>
            {each.feed
              ? t('valuesLeft.feed', {
                  ...{ ...of, count, formatted },
                  feed: each.historyObject,
                })
              : t('valuesLeft.history', {
                  ...{ ...of, count, formatted },
                  history: each.historyObject,
                })}
            {commented > 0 &&
              ` ${t('valuesLeft.commented', {
                count: commented,
                formatted: formatNumber(commented),
              })}`}
          </p>
        );
      })}
      {held.length > 0 && (
        <p>
          {t('valuesLeft.wayOut', {
            objects: [...new Set(held.map((each) => each.objectApiName))].join(', '),
          })}
        </p>
      )}
    </div>
  );
};
