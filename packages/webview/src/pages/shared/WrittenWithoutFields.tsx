import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeFieldRefusal, SyncWrittenWithoutFields } from '@sandforge/shared';
import { withoutItsStatement } from '../../utils/quotedStatement';

/**
 * What refused a field records went in again without, as the line says it:
 * in Forge's words, which say the same of a clone's records.
 */
const REFUSED_BY_KEYS: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'runResults.writtenWithoutFields.byValidationRule',
  'restricted-picklist': 'runResults.writtenWithoutFields.byRestrictedPicklist',
  'lookup-filter': 'runResults.writtenWithoutFields.byLookupFilter',
  'inactive-owner': 'runResults.writtenWithoutFields.byInactiveOwner',
  'invalid-email': 'runResults.writtenWithoutFields.byInvalidEmail',
};

/** Props for {@link WrittenWithoutFields}. */
export interface WrittenWithoutFieldsProps {
  /** The records written again without fields, and what refused each. */
  written: SyncWrittenWithoutFields;
  /** Test id of each field's line, the field after it. */
  testId: string;
}

/**
 * The records of an object the target refused on fields it named and took once
 * written again without them: how many, then each field with what refused it
 * and the target's words. Written, so said apart from the refusals.
 */
export const WrittenWithoutFields: React.FC<WrittenWithoutFieldsProps> = ({ written, testId }) => {
  const { t } = useTranslation();
  return (
    <>
      {t('runResults.writtenWithoutFields.rows', { count: written.rows })}
      <ul className="mt-0.5 flex flex-col gap-0.5 pl-3">
        {written.fields.map(
          ({ field, rows, refusedBy = 'validation-rule', reason, replacedWith, firstOf }) => (
            <li
              key={[field, reason, replacedWith, firstOf].join(':')}
              data-testid={`${testId}-${field}`}
            >
              {t(
                replacedWith === undefined
                  ? 'runResults.writtenWithoutFields.field'
                  : firstOf === 'record-type'
                    ? 'runResults.writtenWithoutFields.fieldFirstOfType'
                    : 'runResults.writtenWithoutFields.fieldFirstOfList',
                {
                  count: rows,
                  field,
                  refusedBy: t(REFUSED_BY_KEYS[refusedBy]),
                  value: replacedWith,
                },
              )}
              {` ${t('runResults.targetWords')} `}
              <span className="font-mono wrap-break-word">{withoutItsStatement(reason)}</span>
            </li>
          ),
        )}
      </ul>
    </>
  );
};
