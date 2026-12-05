import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { isCustomFieldName, type ForgeFieldNotWritten } from '@sandforge/shared';

/** Why the target took none of a field's values, and what has it copied where something does. */
function whyKey(entry: ForgeFieldNotWritten): string {
  switch (entry.reason) {
    // A standard field comes with a feature of the org, which no deploy brings.
    case 'absent':
      return isCustomFieldName(entry.field)
        ? 'forgeRun.fieldsNotWritten.why.absentCustom'
        : 'forgeRun.fieldsNotWritten.why.absentStandard';
    case 'hidden':
      return 'forgeRun.fieldsNotWritten.why.hidden';
    case 'not-creatable':
      return 'forgeRun.fieldsNotWritten.why.notCreatable';
    case 'unclassified':
      return entry.unclassifiedBecause !== undefined
        ? 'forgeRun.fieldsNotWritten.why.unclassifiedBecause'
        : 'forgeRun.fieldsNotWritten.why.unclassified';
  }
}

/** Props for {@link ForgeFieldsNotWrittenResult}. */
export interface ForgeFieldsNotWrittenResultProps {
  /** The fields the target took none of the values of (`ForgeExecutionResult.fieldsNotWritten`). */
  entries: readonly ForgeFieldNotWritten[];
  /** A simulation, which sent nothing: said as what a run would leave out. */
  simulated?: boolean;
}

/**
 * The fields of the source the target took none of the values of, each under
 * its object, with the rows sent that carried a value — written or refused
 * alike — and why: not in the target, hidden there by field-level security,
 * read only for the user the run writes as, or what the target's
 * `FieldDefinition` could not tell. As the command line says them: a field
 * deployed in a scratch org without the permission set that grants it was
 * left out of every record without a word, the run a success.
 */
export const ForgeFieldsNotWrittenResult: React.FC<ForgeFieldsNotWrittenResultProps> = ({
  entries,
  simulated = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  if (entries.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-results-fields-not-written"
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t(
          simulated
            ? 'forgeRun.fieldsNotWritten.titleSimulated'
            : 'forgeRun.fieldsNotWritten.title',
        )}
      </h3>
      <ul className="mt-1 space-y-0.5">
        {entries.map((entry) => (
          <li
            key={`${entry.objectApiName}.${entry.field}`}
            data-testid="forge-results-fields-not-written-row"
          >
            {t(
              simulated
                ? 'forgeRun.fieldsNotWritten.rowSimulated'
                : 'forgeRun.fieldsNotWritten.row',
              {
                object: entry.objectApiName,
                field: entry.field,
                count: entry.rows,
                why: t(whyKey(entry), { reason: entry.unclassifiedBecause ?? '' }),
              },
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};
