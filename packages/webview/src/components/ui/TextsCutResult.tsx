import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TextsCut } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** What {@link TextsCutResult} says. */
interface TextsCutProps {
  /** Per object and field, the records whose text lost its end. */
  cut: TextsCut;
}

/**
 * Among the results of a run that anonymizes, the texts it cut to the length
 * their field takes once the personal data they held was replaced: each field
 * with its records, and why. Names of fields and counts alone: no text.
 */
export const TextsCutResult: React.FC<TextsCutProps> = ({ cut }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const texts = Object.entries(cut).flatMap(([object, fields]) =>
    Object.entries(fields).map(([field, count]) => ({ object, field, count })),
  );
  if (texts.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="texts-cut"
      className="rounded-sm border border-status-warning/40 px-4 py-2 text-xs text-text-secondary"
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t('runResults.textsCut.title')}
      </h3>
      <div className="mt-0.5 flex flex-col gap-0.5">
        <ul className="flex flex-col gap-0.5" data-testid="texts-cut-fields">
          {texts.map(({ object, field, count }) => (
            <li key={`${object}.${field}`} className="wrap-anywhere">
              {t('runResults.textsCut.line', {
                object,
                field,
                count,
                formatted: formatNumber(count),
              })}
            </li>
          ))}
        </ul>
        <p>{t('runResults.textsCut.why')}</p>
      </div>
    </section>
  );
};
