import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingHistoryObject, MaskingHistoryRun } from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import type { Translate } from '../../utils/refusalSentences';
import { dataOpsReasonWords } from './dataOpsRefusal';

/** What of a field history was not read, and why: in the words of the org where it gave them alone. */
const unreadWords = (said: string, t: Translate): string =>
  dataOpsReasonWords(said, t) ?? t('dataops.history.unread', { reason: said });

/** Props for {@link FieldHistoryNotice}. */
export interface FieldHistoryNoticeProps {
  /** What field history keeps of the fields the act writes, per object; nothing shown without any. */
  history: readonly MaskingHistoryObject[] | undefined;
  /** Whether the act deletes those lines once it has written: its box, when offered. */
  purge?: boolean;
  /** Offers the box, ticked by nobody but the user; only where every line can be deleted. */
  onPurgeChange?: (purge: boolean) => void;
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
 * Where the user may delete every such line, the box that deletes those of
 * the records written, for good, once they are written; where not, the two
 * gestures in Setup that let them.
 */
export const FieldHistoryNotice: React.FC<FieldHistoryNoticeProps> = ({
  history,
  purge = false,
  onPurgeChange,
  act = 'masking',
  testId,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  if (!history || history.length === 0) return null;
  // A field tracked without its value — a long text, a rich text — leaves no
  // line to delete: only the objects whose history holds values ask for it.
  const holding = history.filter(historyHoldsValues);
  const deletable = holding.every((o) => o.deletable);
  return (
    <div className="flex flex-col gap-1 text-xs text-text-primary" data-testid={testId}>
      <span className="font-medium">{t('dataops.history.title')}</span>
      <ul className="list-disc pl-4 text-text-secondary">
        {history.map((o) => (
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
            {o.unread !== undefined && <span className="block">{unreadWords(o.unread, t)}</span>}
          </li>
        ))}
      </ul>
      {!deletable && (
        <p className="text-text-primary" data-testid={`${testId}-not-deletable`}>
          {t('dataops.history.notDeletable')}
        </p>
      )}
      {deletable && holding.length > 0 && onPurgeChange && (
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-2 text-text-primary">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={purge}
              onChange={(e) => onPurgeChange(e.target.checked)}
              aria-describedby={hintId}
              data-testid={`${testId}-purge`}
            />
            <span>
              {t(act === 'erasure' ? 'dataops.history.purgeErasure' : 'dataops.history.purge')}
            </span>
          </label>
          <p id={hintId} className="text-text-secondary">
            {t('dataops.history.purgeHint')}
          </p>
        </div>
      )}
    </div>
  );
};

/** Props for {@link FieldHistoryResult}. */
export interface FieldHistoryResultProps {
  /** What the act did with the field history of what it wrote; nothing shown unless it deleted. */
  run: MaskingHistoryRun | null | undefined;
  testId: string;
}

/**
 * What an act that deleted field history did with it, per history object:
 * the lines deleted for good, refused by the org, and left holding a value of
 * a field it wrote; and the records whose history a stop came before, which
 * a resume deletes.
 */
export const FieldHistoryResult: React.FC<FieldHistoryResultProps> = ({ run, testId }) => {
  const { t } = useTranslation();
  if (!run?.purge || run.objects.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 text-xs text-text-primary"
      role="status"
      data-testid={testId}
    >
      <span className="font-medium">{t('dataops.history.resultTitle')}</span>
      <ul className="list-disc pl-4">
        {run.objects.map((o) => (
          <li key={o.objectApiName} data-testid={`${testId}-${o.objectApiName}`}>
            {t('dataops.history.result', {
              history: o.historyObject,
              deleted: formatNumber(o.deleted ?? 0),
              refused: formatNumber(o.refused ?? 0),
              left: formatNumber(o.left ?? 0),
            })}
            {(o.notReached ?? 0) > 0 && (
              <span className="block">
                {t('dataops.history.notReached', {
                  count: o.notReached,
                  formatted: formatNumber(o.notReached ?? 0),
                })}
              </span>
            )}
            {o.unread !== undefined && (
              <span className="block text-text-secondary">{unreadWords(o.unread, t)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
