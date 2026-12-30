import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  MaskingHistoryObject,
  MaskingHistoryRun,
  MaskingHistoryRunObject,
} from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { historyUnreadWords } from './dataOpsRefusal';
import {
  historyDeletable,
  mayHoldCommentedPosts,
  NOTHING_DELETED,
  type FieldHistoryChoice,
} from './fieldHistoryChoice';
import { NamedElsewhereNotice, NamedElsewhereResult } from './NamedElsewhere';
import { RecordFeedNotice, RecordFeedResult } from './RecordFeed';

/** Props for {@link FieldHistoryNotice}. */
export interface FieldHistoryNoticeProps {
  /** What field history and the feed keep of the fields the act writes, per object; nothing shown without any. */
  history: readonly MaskingHistoryObject[] | undefined;
  /** What the act deletes of it once it has written: its boxes, when offered. */
  purge?: FieldHistoryChoice;
  /** Offers the boxes, ticked by nobody but the user; only where every line and post can be deleted. */
  onPurgeChange?: (purge: FieldHistoryChoice) => void;
  /** The act, as the box names it: a masking run, or an erasure in place. */
  act?: 'masking' | 'erasure';
  testId: string;
}

/**
 * What field history keeps of the fields a masking, or an erasure in place,
 * writes: per object, the fields its history tracks and the lines that
 * already hold their values for the records it is for, and that each record
 * written adds one per field, the original value with it. Asked live, a
 * masking of a tracked Email left the address it had overwritten in the
 * history, and said nothing.
 *
 * The posts Salesforce made of a change of those fields say the same in the
 * feed of the records ({@link RecordFeedNotice}): said beside it, and deleted
 * by the same box. So is what other records say of a person erased
 * ({@link NamedElsewhereNotice}).
 *
 * Where the user may delete every such line and post, the box that deletes
 * those of the records written, for good, once they are written, and under
 * it the one for the posts people commented on; where not, the two gestures in
 * Setup, or the permission, that let them.
 */
export const FieldHistoryNotice: React.FC<FieldHistoryNoticeProps> = ({
  history,
  purge = NOTHING_DELETED,
  onPurgeChange,
  act = 'masking',
  testId,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  const commentedHintId = useId();
  const own = (history ?? []).filter((o) => !o.elsewhere);
  const elsewhere = (history ?? []).filter((o) => o.elsewhere === true);
  const lines = own.filter((o) => !o.feed);
  // A feed that holds no value of what is written has nothing to say.
  const feeds = own.filter((o) => o.feed === true && historyHoldsValues(o));
  if (lines.length + feeds.length + elsewhere.length === 0) return null;
  // A field tracked without its value — a long text, a rich text — leaves no
  // line to delete: only the objects whose history holds values ask for it.
  const holding = [...lines, ...feeds, ...elsewhere].filter(historyHoldsValues);
  const deletable = historyDeletable(holding);
  const ownHolding = holding.some((o) => !o.elsewhere);
  /** What the box deletes of other records for the name of the person alone, which others may bear. */
  const byNameAlone = elsewhere.reduce((sum, o) => sum + (o.byNameAlone ?? 0), 0);
  const box = holding.some((o) => o.elsewhere)
    ? ownHolding
      ? 'dataops.history.elsewhere.purgeBoth'
      : 'dataops.history.elsewhere.purge'
    : act === 'erasure'
      ? feeds.length > 0
        ? 'dataops.history.feed.purgeErasure'
        : 'dataops.history.purgeErasure'
      : feeds.length > 0
        ? 'dataops.history.feed.purge'
        : 'dataops.history.purge';
  return (
    <div className="flex flex-col gap-1 text-xs text-text-primary" data-testid={testId}>
      {lines.length > 0 && <span className="font-medium">{t('dataops.history.title')}</span>}
      <ul className="list-disc pl-4 text-text-secondary empty:hidden">
        {lines.map((o) => (
          <li key={o.objectApiName} data-testid={`${testId}-${o.objectApiName}`}>
            {o.trackedFields.length > 0
              ? t('dataops.history.tracked', {
                  object: o.objectApiName,
                  history: o.historyObject,
                  fields: o.trackedFields.join(', '),
                })
              : o.withoutValue && o.withoutValue.length > 0
                ? t('dataops.history.withoutValueOnly', {
                    object: o.objectApiName,
                    history: o.historyObject,
                    fields: o.withoutValue.join(', '),
                  })
                : t('dataops.history.trackingUnknown', {
                    object: o.objectApiName,
                    history: o.historyObject,
                  })}{' '}
            {o.rows !== undefined &&
              t(o.atLeast ? 'dataops.history.rowsAtLeast' : 'dataops.history.rows', {
                count: o.rows,
                formatted: formatNumber(o.rows),
              })}
            {o.trackedFields.length > 0 && o.withoutValue && o.withoutValue.length > 0 && (
              <span className="block">
                {t('dataops.history.withoutValue', { fields: o.withoutValue.join(', ') })}
              </span>
            )}
            {o.unread !== undefined && (
              <span className="block">{historyUnreadWords(o.unread, t)}</span>
            )}
          </li>
        ))}
      </ul>
      <RecordFeedNotice feeds={feeds} testId={testId} />
      <NamedElsewhereNotice objects={elsewhere} testId={testId} />
      {!historyDeletable(holding.filter((o) => !o.feed)) && (
        <p className="text-text-primary" data-testid={`${testId}-not-deletable`}>
          {t('dataops.history.notDeletable')}
        </p>
      )}
      {!historyDeletable(holding.filter((o) => o.feed)) && (
        <p className="text-text-primary" data-testid={`${testId}-feed-not-deletable`}>
          {t('dataops.history.feed.notDeletable')}
        </p>
      )}
      {deletable && holding.length > 0 && onPurgeChange && (
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-2 text-text-primary">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={purge.history}
              // The posts people commented on go with the rest, never alone.
              onChange={(e) =>
                onPurgeChange(
                  e.target.checked ? { ...purge, history: true } : { ...NOTHING_DELETED },
                )
              }
              aria-describedby={hintId}
              data-testid={`${testId}-purge`}
            />
            <span>{t(box)}</span>
          </label>
          <p id={hintId} className="text-text-secondary">
            {lines.some(historyHoldsValues) && `${t('dataops.history.purgeHint')} `}
            {feeds.length > 0 && `${t('dataops.history.feed.purgeHint')} `}
            {holding.some((o) => o.elsewhere) && t('dataops.history.elsewhere.hint')}
            {byNameAlone > 0 &&
              ` ${t('dataops.history.elsewhere.byNameHint', {
                count: byNameAlone,
                formatted: formatNumber(byNameAlone),
              })}`}
          </p>
          {purge.history && mayHoldCommentedPosts(holding) && (
            <>
              <label className="flex items-start gap-2 text-text-primary">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={purge.commentedPosts}
                  onChange={(e) => onPurgeChange({ ...purge, commentedPosts: e.target.checked })}
                  aria-describedby={commentedHintId}
                  data-testid={`${testId}-purge-commented`}
                />
                <span>{t('dataops.history.feed.purgeCommented')}</span>
              </label>
              <p id={commentedHintId} className="text-text-secondary">
                {t('dataops.history.feed.purgeCommentedHint')}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
};

/** What is said of the lines of one history object an act deleted from. */
const LinesDeleted: React.FC<{ history: MaskingHistoryRunObject; testId: string }> = ({
  history: o,
  testId,
}) => {
  const { t } = useTranslation();
  const done = {
    history: o.historyObject,
    deleted: formatNumber(o.deleted ?? 0),
    refused: formatNumber(o.refused ?? 0),
  };
  const ofRecords = (key: 'notReached' | 'leftNotKnown', n = 0) =>
    n > 0 && (
      <span className="block">
        {t(`dataops.history.${key}`, { count: n, formatted: formatNumber(n) })}
      </span>
    );
  return (
    <li data-testid={`${testId}-${o.objectApiName}`}>
      {/* None left, of records whose lines were not read, would say more than is known. */}
      {o.left === undefined
        ? t('dataops.history.resultNotCounted', done)
        : t('dataops.history.result', { ...done, left: formatNumber(o.left) })}
      {ofRecords('notReached', o.notReached)}
      {ofRecords('leftNotKnown', o.notRead)}
      {o.unread !== undefined && (
        <span className="block text-text-secondary">{historyUnreadWords(o.unread, t)}</span>
      )}
    </li>
  );
};

/** Props for {@link FieldHistoryResult}. */
export interface FieldHistoryResultProps {
  /** What the act did with the field history of what it wrote, and with the posts of its feed. */
  run: MaskingHistoryRun | null | undefined;
  testId: string;
}

/**
 * What an act that deleted field history did with it, per history object:
 * the lines deleted for good, refused by the org, and left holding a value of
 * a field it wrote; and the records whose history a stop came before, which
 * a resume deletes. And the posts of the feed, those an act that deleted none
 * left there among them ({@link RecordFeedResult}); and that the archive of
 * those lines, where the org keeps one, was not read.
 */
export const FieldHistoryResult: React.FC<FieldHistoryResultProps> = ({ run, testId }) => {
  const { t } = useTranslation();
  const own = (run?.objects ?? []).filter((o) => !o.elsewhere);
  const elsewhere = (run?.objects ?? []).filter((o) => o.elsewhere === true);
  const feeds = own.filter((o) => o.feed === true);
  const lines = run?.purge ? own.filter((o) => !o.feed) : [];
  if (lines.length + feeds.length + elsewhere.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-text-primary"
      role="status"
      data-testid={testId}
    >
      {lines.length > 0 && <span className="font-medium">{t('dataops.history.resultTitle')}</span>}
      <ul className="list-disc pl-4 empty:hidden">
        {lines.map((o) => (
          <LinesDeleted key={o.objectApiName} history={o} testId={testId} />
        ))}
      </ul>
      <RecordFeedResult feeds={feeds} testId={testId} />
      <NamedElsewhereResult objects={elsewhere} testId={testId} />
      {[...lines, ...elsewhere].some((o) => !o.feed) && (
        <p className="text-text-secondary" data-testid={`${testId}-archive`}>
          {t('dataops.history.archive')}
        </p>
      )}
    </div>
  );
};
