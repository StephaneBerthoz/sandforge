import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgePicklistValuesChanged } from '@sandforge/shared';
import { PicklistChangeLine, picklistChangeKey } from '../shared/PicklistChangeLine';

/** Props for {@link ForgePicklistsResult}. */
export interface ForgePicklistsResultProps {
  /** The picklist values the run did not write as it read them. */
  changes: readonly ForgePicklistValuesChanged[];
  /** The target of a plan under review, whose run will not write them: absent, it did not. */
  plannedInto?: string;
}

/**
 * The picklist values a run did not write as it read them, per object and
 * field: the target would have refused them — not a value of the field there,
 * or not one the record type the rows went in with allows — so each was
 * replaced by the record type's default or, for a required field it sets no
 * default for, by the one the user chose or by its first value, or left out,
 * the record an upsert found in the target keeping its own. Said with how many
 * rows, and why.
 * A value that holds an address or a phone number comes left out, and is said so.
 * So is a field the target requires and the run's own anonymization emptied, with
 * the value given there.
 */
export const ForgePicklistsResult: React.FC<ForgePicklistsResultProps> = ({
  changes,
  plannedInto,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-results-picklists"
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t(
          plannedInto === undefined
            ? 'runResults.picklists.title'
            : 'runResults.picklists.plannedTitle',
        )}
      </h3>
      {changes.some(({ reason }) => reason !== 'anonymized') && (
        <p className="mt-0.5">
          {plannedInto === undefined
            ? t('runResults.picklists.hint')
            : t('runResults.picklists.plannedHint', { target: plannedInto })}
        </p>
      )}
      <ul className="mt-1 space-y-0.5">
        {changes.map((change) => (
          <li key={picklistChangeKey(change)} data-testid="forge-results-picklists-row">
            <PicklistChangeLine change={change} />
          </li>
        ))}
      </ul>
    </section>
  );
};
