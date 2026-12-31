import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeFieldRefusal, FrozenPerObjectLoadResult } from '@sandforge/shared';
import { withoutItsStatement } from '../../utils/quotedStatement';

/** Props for {@link ReplayWrittenWithoutFields}. */
export interface ReplayWrittenWithoutFieldsProps {
  /** What the replay did, object by object. */
  perObject: readonly Pick<FrozenPerObjectLoadResult, 'objectApiName' | 'writtenWithoutFields'>[];
}

/** What refused a field, in the words of a clone's results. */
const REFUSED_BY_KEYS: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'runResults.writtenWithoutFields.byValidationRule',
  'restricted-picklist': 'runResults.writtenWithoutFields.byRestrictedPicklist',
  'lookup-filter': 'runResults.writtenWithoutFields.byLookupFilter',
  'inactive-owner': 'runResults.writtenWithoutFields.byInactiveOwner',
  'invalid-email': 'runResults.writtenWithoutFields.byInvalidEmail',
};

/**
 * The records a replay wrote again without a field the other org refused, or
 * with another value: they count as created, so nothing else on the page says
 * what they lack. Per field, how many, what refused it, what stands there now
 * and the org's words.
 */
export const ReplayWrittenWithoutFields: React.FC<ReplayWrittenWithoutFieldsProps> = ({
  perObject,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const refused = perObject.flatMap(({ objectApiName, writtenWithoutFields }) =>
    (writtenWithoutFields?.fields ?? []).map((field) => ({ objectApiName, ...field })),
  );
  if (refused.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="text-[11px] text-text-secondary"
      data-testid="checkpoint-replay-result-written-without"
    >
      <h4 id={headingId} className="text-xs font-medium text-text-primary">
        {t('frozen.report.writtenWithoutFields.title')}
      </h4>
      <ul className="mt-0.5 flex flex-col gap-0.5">
        {refused.map(
          ({ objectApiName, field, rows, refusedBy, reason, replacedWith, firstOf, otherForm }) => (
            <li
              key={[objectApiName, field, reason, replacedWith, firstOf].join('|')}
              data-testid="checkpoint-replay-result-written-without-row"
            >
              <span className="font-mono text-text-primary">{`${objectApiName}.${field}`}</span>
              {` — ${t('common.recordCount', { count: rows })} — ${t(REFUSED_BY_KEYS[refusedBy])} — ${
                otherForm
                  ? t('frozen.report.writtenWithoutFields.otherForm')
                  : replacedWith === undefined
                    ? t('frozen.report.writtenWithoutFields.leftOut')
                    : t(
                        firstOf === undefined
                          ? 'frozen.report.writtenWithoutFields.replacedWith'
                          : firstOf === 'record-type'
                            ? 'runResults.writtenWithoutFields.withFirstOfType'
                            : 'runResults.writtenWithoutFields.withFirstOfList',
                        { value: replacedWith },
                      )
              } — ${withoutItsStatement(reason)}`}
            </li>
          ),
        )}
      </ul>
    </section>
  );
};
