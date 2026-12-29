import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgePicklistValuesChanged } from '@sandforge/shared';
import { formatNumber } from '../../../utils/formatters';

/** Props for {@link ClonePicklistValues}. */
export interface ClonePicklistValuesProps {
  /** The picklist values the target's lists do not hold, per object and field. */
  changes: readonly ForgePicklistValuesChanged[];
  /** Said by a preview, of records the clone has yet to write. */
  planned?: boolean;
}

/**
 * The picklist values a clone from an org does not write as it read them, the
 * target's list of the field not holding them: per object and field, how many
 * records held one, and whether they go in without it or, in a field the
 * target requires, with the first value of its list. A value that holds an
 * address or a phone number is not shown.
 */
export const ClonePicklistValues: React.FC<ClonePicklistValuesProps> = ({
  changes,
  planned = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  if (changes.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="clone-picklist-values"
      className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
    >
      <h3 id={headingId} className="font-medium text-(--sf-text-primary)">
        {t(planned ? 'seed.clone.picklists.plannedTitle' : 'seed.clone.picklists.title')}
      </h3>
      <p className="mt-0.5">
        {t(planned ? 'seed.clone.picklists.plannedHint' : 'seed.clone.picklists.hint')}
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {changes.map(({ objectApiName, field, values, rows, replacedBy }) => {
          const said = {
            field: `${objectApiName}.${field}`,
            values: values.length > 0 ? values.join(', ') : t('seed.clone.picklists.notShown'),
            count: rows,
            formatted: formatNumber(rows),
          };
          return (
            <li
              key={`${objectApiName}.${field}|${replacedBy ?? ''}`}
              data-testid="clone-picklist-values-row"
            >
              {replacedBy === undefined
                ? t('seed.clone.picklists.leftOut', said)
                : t('seed.clone.picklists.replaced', { ...said, value: replacedBy })}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
