import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingHistoryObject, MaskingHistoryRunObject } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { historyUnreadWords } from './dataOpsRefusal';

/** What keeps its id apart from the history and the feed of the person's own object. */
const idOf = (testId: string, { objectApiName, feed }: { objectApiName: string; feed?: true }) =>
  `${testId}-elsewhere-${objectApiName}${feed ? '-feed' : ''}`;

/** What the org would not say of one object, or of all of them when it named none. */
const Unread: React.FC<{
  of: { objectApiName: string; historyObject: string };
  reason: string;
}> = ({ of, reason }) => {
  const { t } = useTranslation();
  return (
    <>
      {of.historyObject === ''
        ? t('dataops.history.elsewhere.unreadAll', { reason })
        : t('dataops.history.elsewhere.unread', { object: of.objectApiName, reason })}
    </>
  );
};

/** Props for {@link NamedElsewhereNotice}. */
export interface NamedElsewhereNoticeProps {
  /** What the records that point, or pointed, at the person keep of them. */
  objects: readonly MaskingHistoryObject[];
  testId: string;
}

/**
 * What an erasure leaves of the person on other records: per object, the lines
 * of field history and the posts that say one of them pointed at the person.
 * Nothing of the person's own leads to them once erased.
 */
export const NamedElsewhereNotice: React.FC<NamedElsewhereNoticeProps> = ({ objects, testId }) => {
  const { t } = useTranslation();
  if (objects.length === 0) return null;
  return (
    <>
      <span className="font-medium">{t('dataops.history.elsewhere.title')}</span>
      <ul className="list-disc pl-4 text-text-secondary">
        {objects.map((o) => (
          <li key={o.historyObject} data-testid={idOf(testId, o)}>
            {o.unread !== undefined ? (
              <Unread of={o} reason={historyUnreadWords(o.unread, t)} />
            ) : (
              <>
                {t(o.feed ? 'dataops.history.elsewhere.posts' : 'dataops.history.elsewhere.lines', {
                  object: o.objectApiName,
                  history: o.historyObject,
                  fields: o.trackedFields.join(', '),
                  count: o.rows ?? 0,
                  formatted: formatNumber(o.rows ?? 0),
                })}
                {(o.byNameAlone ?? 0) > 0 &&
                  ` ${t('dataops.history.elsewhere.byNameAlone', {
                    count: o.byNameAlone,
                    formatted: formatNumber(o.byNameAlone ?? 0),
                  })}`}
                {(o.commented ?? 0) > 0 &&
                  ` ${t('dataops.history.feed.commented', {
                    count: o.commented,
                    formatted: formatNumber(o.commented ?? 0),
                  })}`}
                {o.atLeast && ` ${t('dataops.history.elsewhere.lastOnly')}`}
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
};

/** Props for {@link NamedElsewhereResult}. */
export interface NamedElsewhereResultProps {
  /** What an erasure deleted of it, or what it left. */
  objects: readonly MaskingHistoryRunObject[];
  testId: string;
}

/** What an erasure did with what other records say of the person: deleted, refused by the org, and left. */
export const NamedElsewhereResult: React.FC<NamedElsewhereResultProps> = ({ objects, testId }) => {
  const { t } = useTranslation();
  if (objects.length === 0) return null;
  const comments = (key: 'keptCommented' | 'commentsDeleted', n = 0) =>
    n > 0 && (
      <span className="block">
        {t(`dataops.history.feed.${key}`, { count: n, formatted: formatNumber(n) })}
      </span>
    );
  return (
    <>
      <span className="font-medium">{t('dataops.history.elsewhere.title')}</span>
      <ul className="list-disc pl-4">
        {objects.map((o) => (
          <li key={o.historyObject} data-testid={idOf(testId, o)}>
            {o.deleted !== undefined ? (
              <>
                {t('dataops.history.result', {
                  history: o.historyObject,
                  deleted: formatNumber(o.deleted),
                  refused: formatNumber(o.refused ?? 0),
                  left: formatNumber(o.left ?? 0),
                })}
                {comments('commentsDeleted', o.commentsDeleted)}
                {comments('keptCommented', o.commented)}
                {o.unread !== undefined && (
                  <span className="block text-text-secondary">
                    {historyUnreadWords(o.unread, t)}
                  </span>
                )}
              </>
            ) : o.unread !== undefined ? (
              <Unread of={o} reason={historyUnreadWords(o.unread, t)} />
            ) : (
              <>
                {t('dataops.history.elsewhere.left', {
                  history: o.historyObject,
                  count: o.left ?? 0,
                  formatted: formatNumber(o.left ?? 0),
                })}
                {(o.commented ?? 0) > 0 &&
                  ` ${t('dataops.history.feed.commented', {
                    count: o.commented,
                    formatted: formatNumber(o.commented ?? 0),
                  })}`}
              </>
            )}
            {o.atLeast && ` ${t('dataops.history.elsewhere.lastOnly')}`}
          </li>
        ))}
      </ul>
    </>
  );
};
