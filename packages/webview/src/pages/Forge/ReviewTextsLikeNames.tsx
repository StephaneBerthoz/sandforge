import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import { formatNumber } from '../../utils/formatters';
import type { ForgeTextsLikeNamesState } from './useForgeTextsLikeNames';

/** Props of {@link ReviewTextsLikeNames}. */
export interface ReviewTextsLikeNamesProps {
  /** Review's read of those texts (`useForgeTextsLikeNames`). */
  read: ForgeTextsLikeNamesState;
}

/** The objects a read was refused, grouped by the org's answer: one line for each. */
function byMessage(
  refused: ReadonlyArray<{ objectApiName: string; message: string }>,
): Array<[message: string, objects: string[]]> {
  const grouped = new Map<string, string[]>();
  for (const { objectApiName, message } of refused) {
    grouped.set(message, [...(grouped.get(message) ?? []), objectApiName]);
  }
  return [...grouped];
}

/**
 * The texts no rule replaces whose values read as someone's first and last
 * name, each with how many of the rows read hold one, and the ways to cover
 * one. A run that anonymizes everything writes there the names of the people
 * it copies; anyone else's goes to the target, and nothing said where to look.
 */
export const ReviewTextsLikeNames: React.FC<ReviewTextsLikeNamesProps> = ({ read }) => {
  const { t } = useTranslation();
  const everything = useForgeStore((s) => s.config?.anonymizationMode === 'everything');
  const { pending, error, fields, rows, refused, notRead } = read;
  if (pending) {
    return (
      <p
        className="text-xs text-text-secondary"
        role="status"
        data-testid="texts-like-names-reading"
      >
        {t('forgeRun.review.textsLikeNames.reading')}
      </p>
    );
  }
  if (error) {
    return (
      <p className="text-xs text-status-warning" data-testid="texts-like-names-error">
        {t('forgeRun.review.textsLikeNames.error', { error })}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="texts-like-names">
      {fields.length > 0 && (
        <>
          <p className="text-status-warning" data-testid="texts-like-names-found">
            {t(
              everything
                ? 'forgeRun.review.textsLikeNames.foundEverything'
                : 'forgeRun.review.textsLikeNames.foundStandard',
              { count: fields.length, formatted: formatNumber(fields.length) },
            )}
          </p>
          <ul className="flex flex-col gap-0.5">
            {fields.map((field) => (
              <li
                key={`${field.objectApiName}.${field.fieldApiName}`}
                className="text-text-primary"
                data-testid={`texts-like-names-${field.objectApiName}.${field.fieldApiName}`}
              >
                <span className="font-mono">
                  {field.objectApiName}.{field.fieldApiName}
                </span>{' '}
                <span className="text-text-secondary">
                  {t('forgeRun.review.textsLikeNames.field', {
                    count: field.rows,
                    held: formatNumber(field.count),
                    formatted: formatNumber(field.rows),
                  })}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-text-secondary">{t('forgeRun.review.textsLikeNames.cover')}</p>
        </>
      )}
      {fields.length === 0 && rows > 0 && (
        <p className="text-text-secondary" data-testid="texts-like-names-none">
          {t('forgeRun.review.textsLikeNames.none', { count: rows, formatted: formatNumber(rows) })}
        </p>
      )}
      {byMessage(refused).map(([message, objects]) => (
        <p key={message} className="text-status-warning" data-testid="texts-like-names-refused">
          {t('forgeRun.review.textsLikeNames.refused', { objects: objects.join(', '), message })}
        </p>
      ))}
      {notRead.length > 0 && (
        <p className="text-status-warning" data-testid="texts-like-names-not-read">
          {t('forgeRun.review.textsLikeNames.notRead', {
            count: notRead.length,
            formatted: formatNumber(notRead.length),
            objects: notRead.join(', '),
          })}
        </p>
      )}
    </div>
  );
};
