import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingHistoryObject, MaskingHistoryRunObject } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { historyUnreadWords } from './dataOpsRefusal';

/** Props for {@link RecordFeedNotice}. */
export interface RecordFeedNoticeProps {
  /** The feeds that hold a value of a field the act writes. */
  feeds: readonly MaskingHistoryObject[];
  testId: string;
}

/**
 * What the feed of the records an act writes over keeps of them: per object,
 * the fields whose change Salesforce made a post of, how many posts already
 * hold a value of them, those people commented on and those that say another
 * field too; and that the act asks for none, with what makes one all the
 * same. Read on an org whose contacts had
 * been masked, the feed of each said the real name beside the made-up one.
 */
export const RecordFeedNotice: React.FC<RecordFeedNoticeProps> = ({ feeds, testId }) => {
  const { t } = useTranslation();
  if (feeds.length === 0) return null;
  const counted = (key: 'rows' | 'commented' | 'otherFields', n: number, atLeast = false): string =>
    t(
      key === 'rows' && atLeast
        ? 'dataops.history.feed.rowsAtLeast'
        : (`dataops.history.feed.${key}` as const),
      { count: n, formatted: formatNumber(n) },
    );
  return (
    <>
      <span className="font-medium">{t('dataops.history.feed.title')}</span>
      <ul className="list-disc pl-4 text-text-secondary">
        {feeds.map((o) => (
          <li key={o.objectApiName} data-testid={`${testId}-${o.objectApiName}-feed`}>
            {t(
              o.trackedFields.length > 0
                ? 'dataops.history.feed.keeps'
                : 'dataops.history.feed.unknown',
              {
                object: o.objectApiName,
                feed: o.historyObject,
                fields: o.trackedFields.join(', '),
              },
            )}{' '}
            {(o.rows ?? 0) > 0 && `${counted('rows', o.rows ?? 0, o.atLeast)} `}
            {(o.commented ?? 0) > 0 && `${counted('commented', o.commented ?? 0)} `}
            {(o.withOtherFields ?? 0) > 0 && `${counted('otherFields', o.withOtherFields ?? 0)} `}
            {t('dataops.history.feed.noPost')}
            {o.unread !== undefined && (
              <span className="block">{historyUnreadWords(o.unread, t)}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
};

/** Props for {@link RecordFeedResult}. */
export interface RecordFeedResultProps {
  /** What the act did with the posts of each feed, or what it left there. */
  feeds: readonly MaskingHistoryRunObject[];
  testId: string;
}

/** What is said of the posts of one feed the act deleted from. */
const PostsDeleted: React.FC<{ feed: MaskingHistoryRunObject }> = ({ feed: o }) => {
  const { t } = useTranslation();
  const line = (key: 'keptCommented' | 'commentsDeleted' | 'notReached', n = 0) =>
    n > 0 && (
      <span className="block">
        {t(`dataops.history.feed.${key}`, { count: n, formatted: formatNumber(n) })}
      </span>
    );
  const done = {
    feed: o.historyObject,
    deleted: formatNumber(o.deleted ?? 0),
    refused: formatNumber(o.refused ?? 0),
  };
  return (
    <>
      {/* None left, of records whose posts were not read, would say more than is known. */}
      {o.left === undefined
        ? t('dataops.history.feed.resultNotCounted', done)
        : t('dataops.history.feed.result', { ...done, left: formatNumber(o.left) })}
      {line('commentsDeleted', o.commentsDeleted)}
      {line('keptCommented', o.commented)}
      {line('notReached', o.notReached)}
      {(o.refused ?? 0) > 0 && (
        <span className="block">{t('dataops.history.feed.notDeletable')}</span>
      )}
    </>
  );
};

/**
 * What is said of the posts an act that deleted none left in one feed: those
 * it made, and why, apart; and the box that deletes them, or what it takes
 * where the user may not.
 */
const PostsLeft: React.FC<{ feed: MaskingHistoryRunObject }> = ({ feed: o }) => {
  const { t } = useTranslation();
  const { left = 0, commented = 0, made = 0, madeBecause = [] } = o;
  const why = listWords(
    madeBecause.map((each) => t(`dataops.history.feed.madeBecause.${each}` as const)),
    t,
  );
  return (
    <>
      {t(o.atLeast ? 'dataops.history.feed.leftAtLeast' : 'dataops.history.feed.left', {
        count: left,
        formatted: formatNumber(left),
        feed: o.historyObject,
      })}
      {made > 0 && (
        <span className="block">
          {t('dataops.history.feed.made', { count: made, formatted: formatNumber(made), why })}
        </span>
      )}
      {left > made && (
        <span className="block">
          {t('dataops.history.feed.notMade', {
            count: left - made,
            formatted: formatNumber(left - made),
          })}
        </span>
      )}
      <span className="block">
        {o.notDeletable
          ? t('dataops.history.feed.notDeletable')
          : t('dataops.history.feed.leftBox', { count: left })}
        {commented > 0 &&
          ` ${t('dataops.history.feed.leftCommented', {
            count: commented,
            formatted: formatNumber(commented),
          })}`}
      </span>
    </>
  );
};

/**
 * What an act did with the posts of the feed that held a value it wrote over:
 * those deleted, refused by the org, kept because people commented on them and
 * left; or, of an act that deleted none, those that still hold one.
 */
export const RecordFeedResult: React.FC<RecordFeedResultProps> = ({ feeds, testId }) => {
  const { t } = useTranslation();
  if (feeds.length === 0) return null;
  const deleted = feeds.some((o) => o.deleted !== undefined);
  return (
    <>
      <span className="font-medium">
        {t(deleted ? 'dataops.history.feed.resultTitle' : 'dataops.history.feed.leftTitle')}
      </span>
      <ul className="list-disc pl-4">
        {feeds.map((o) => (
          <li key={o.objectApiName} data-testid={`${testId}-${o.objectApiName}-feed`}>
            {o.deleted !== undefined ? (
              <PostsDeleted feed={o} />
            ) : (o.left ?? 0) > 0 ? (
              <PostsLeft feed={o} />
            ) : (
              t('dataops.history.feed.leftUnknown', { feed: o.historyObject })
            )}
            {o.notRead !== undefined && (
              <span className="block">
                {t(
                  o.stopped
                    ? 'dataops.history.feed.leftStopped'
                    : 'dataops.history.feed.leftNotKnown',
                  { count: o.notRead, formatted: formatNumber(o.notRead) },
                )}
              </span>
            )}
            {o.unread !== undefined && (
              <span className="block text-text-secondary">{historyUnreadWords(o.unread, t)}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
};
