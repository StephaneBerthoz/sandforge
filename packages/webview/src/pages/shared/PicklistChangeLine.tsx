import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgePicklistChangeReason, ForgePicklistValuesChanged } from '@sandforge/shared';
import { withColon } from '../../i18n/typography';

/** Why the target would have refused the values, or what emptied the field, in the user's words. */
const REASON_KEYS: Record<ForgePicklistChangeReason, string> = {
  'not-in-target': 'runResults.picklists.notInTarget',
  'record-type': 'runResults.picklists.recordType',
  'controlling-value': 'runResults.picklists.controllingValue',
  anonymized: 'runResults.picklists.anonymized',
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

/** What tells an entry apart from the others of a run. */
export function picklistChangeKey(change: ForgePicklistValuesChanged): string {
  return [
    change.objectApiName,
    change.field,
    change.reason,
    change.recordType ?? '',
    change.controllingField ?? '',
    change.replacedBy ?? '',
    change.firstOf ?? '',
    change.keptInTarget ?? '',
  ].join('|');
}

/**
 * One picklist field a run did not write as it read it: on how many rows, the
 * values the target refuses there and why, or that the anonymization emptied
 * it, and what the rows went in with instead.
 */
export const PicklistChangeLine: React.FC<{ change: ForgePicklistValuesChanged }> = ({
  change,
}) => {
  const { t } = useTranslation();
  const recordType = change.recordType ?? '';
  return (
    <>
      <span className="font-mono text-text-primary">{`${change.objectApiName}.${change.field}`}</span>
      {` — ${withColon(t('runResults.picklists.rows', { count: change.rows }))} `}
      {change.values.length > 0 ? (
        <span className="font-mono">{change.values.join(', ')}</span>
      ) : (
        change.reason !== 'anonymized' && t('runResults.picklists.notShown')
      )}
      {change.reason !== 'anonymized' && ' — '}
      {`${t(REASON_KEYS[change.reason], {
        recordType,
        field: change.controllingField ?? '',
      })}, `}
      {t(outcomeKeyOf(change), { value: change.replacedBy ?? '', recordType })}
    </>
  );
};
