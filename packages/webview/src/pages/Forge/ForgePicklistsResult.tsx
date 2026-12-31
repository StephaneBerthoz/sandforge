import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgePicklistRefusal, ForgePicklistValuesChanged } from '@sandforge/shared';

/** Why the target would have refused the values, in the user's words. */
const REASON_KEYS: Record<ForgePicklistRefusal, string> = {
  'not-in-target': 'runResults.picklists.notInTarget',
  'record-type': 'runResults.picklists.recordType',
  'controlling-value': 'runResults.picklists.controllingValue',
};

/** What stands in the place of a value, in the user's words. */
function outcomeKeyOf({
  replacedBy,
  replacement,
  recordType,
  firstOf,
  keptInTarget,
}: ForgePicklistValuesChanged): string {
  if (keptInTarget) return 'runResults.picklists.keptInTarget';
  if (replacedBy === undefined) return 'runResults.picklists.leftOut';
  if (replacement === 'decision') return 'runResults.picklists.replacedDecision';
  if (replacement !== 'first') return 'runResults.picklists.replacedDefault';
  if (firstOf === 'record-type') return 'runResults.picklists.replacedFirstOfItsType';
  return recordType && firstOf !== 'list'
    ? 'runResults.picklists.replacedFirst'
    : 'runResults.picklists.replacedFirstOfList';
}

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
      <p className="mt-0.5">
        {plannedInto === undefined
          ? t('runResults.picklists.hint')
          : t('runResults.picklists.plannedHint', { target: plannedInto })}
      </p>
      <ul className="mt-1 space-y-0.5">
        {changes.map((change) => {
          const recordType = change.recordType ?? '';
          return (
            <li
              key={[
                change.objectApiName,
                change.field,
                change.reason,
                recordType,
                change.controllingField ?? '',
                change.replacedBy ?? '',
                change.firstOf ?? '',
                change.keptInTarget ?? '',
              ].join('|')}
              data-testid="forge-results-picklists-row"
            >
              <span className="font-mono text-text-primary">{`${change.objectApiName}.${change.field}`}</span>
              {` — ${t('runResults.picklists.rows', { count: change.rows })}: `}
              {change.values.length > 0 ? (
                <span className="font-mono">{change.values.join(', ')}</span>
              ) : (
                t('runResults.picklists.notShown')
              )}
              {` — ${t(REASON_KEYS[change.reason], {
                recordType,
                field: change.controllingField ?? '',
              })}, `}
              {t(outcomeKeyOf(change), { value: change.replacedBy ?? '', recordType })}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
