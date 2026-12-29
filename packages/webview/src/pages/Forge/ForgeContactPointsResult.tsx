import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeContactPointsReport } from '@sandforge/shared';
import { cn } from '../../theme';

/** Props for {@link ForgeContactPointsResult}. */
export interface ForgeContactPointsResultProps {
  /** What the run did with the email addresses and phone numbers it wrote. */
  report: ForgeContactPointsReport;
  /**
   * The run was a simulation: it wrote nothing, and says what a real run
   * would do. Said in the past, it told of messages a run never sent.
   */
  simulation?: boolean;
}

/**
 * What is said of a run that changed no value: its records held none, or held
 * some that reached no one already, as an anonymization writes them. A run
 * kept from before these were counted is said the second way, true of both.
 */
function noneKey(report: ForgeContactPointsReport, simulation: boolean) {
  if (report.alreadyUnreachable === 0) {
    return simulation ? 'runResults.contactPoints.noneSimulated' : 'runResults.contactPoints.none';
  }
  return simulation
    ? 'runResults.contactPoints.noneReachableSimulated'
    : 'runResults.contactPoints.noneReachable';
}

/**
 * What a run did with the email addresses and phone numbers of the records it
 * wrote: neutralized them — every address under `.invalid`, every number a
 * fictional one — with how many values in how many fields, field by field; or
 * wrote them as the source holds them, as it was asked, which the target's
 * automation may have used to reach real people — but for the fields an
 * Autopilot run's framework replaced, named.
 */
export const ForgeContactPointsResult: React.FC<ForgeContactPointsResultProps> = ({
  report,
  simulation = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  // Each count is a phrase of its own, in the form its language gives it.
  const values = t('runResults.contactPoints.values', { count: report.values });
  const fields = t('common.fieldCount', { count: report.fields.length });
  const replaced = report.replacedByFramework ?? [];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-results-contact-points"
      className={cn(
        'rounded-sm border px-4 py-2 text-xs',
        report.neutralized
          ? 'border-subtle text-text-secondary'
          : 'border-status-warning/40 bg-status-warning/10 text-text-primary',
      )}
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t('runResults.contactPoints.title')}
      </h3>
      {!report.neutralized && replaced.length > 0 ? (
        <p className="mt-0.5" data-testid="forge-results-contact-points-replaced">
          {t('runResults.contactPoints.keptBesideFramework', {
            fields: replaced.map((r) => `${r.objectApiName}.${r.field}`).join(', '),
          })}
        </p>
      ) : !report.neutralized ? (
        <p className="mt-0.5" data-testid="forge-results-contact-points-kept">
          {t(
            simulation ? 'runResults.contactPoints.keptSimulated' : 'runResults.contactPoints.kept',
          )}
        </p>
      ) : report.values === 0 ? (
        <p className="mt-0.5" data-testid="forge-results-contact-points-summary">
          {t(noneKey(report, simulation))}
        </p>
      ) : (
        <>
          <p className="mt-0.5" data-testid="forge-results-contact-points-summary">
            {t(
              simulation
                ? 'runResults.contactPoints.neutralizedSimulated'
                : 'runResults.contactPoints.neutralized',
              { values, fields },
            )}
          </p>
          <ul className="mt-1 space-y-0.5">
            {report.fields.map(({ objectApiName, field, values }) => (
              <li key={`${objectApiName}.${field}`} data-testid="forge-results-contact-points-row">
                <span className="font-mono text-text-primary">{`${objectApiName}.${field}`}</span>
                {` — ${t('runResults.contactPoints.values', { count: values })}`}
              </li>
            ))}
          </ul>
          {report.numbersExhausted !== undefined && report.numbersExhausted > 0 && (
            // Past the range's ten thousand, a number is left out rather
            // than given one another number of the run already holds.
            <p className="mt-1" data-testid="forge-results-contact-points-exhausted">
              {t('runResults.contactPoints.numbersExhausted', { count: report.numbersExhausted })}
            </p>
          )}
        </>
      )}
      {report.neutralized && report.refusedForms && report.refusedForms.length > 0 && (
        // A rule of the target that refuses .invalid, or a phone's
        // layout: what went in under another form, or without the field,
        // which the sentence above would otherwise hide -- of a run that
        // had nothing to neutralize too, its addresses already unreachable.
        <div className="mt-1" data-testid="forge-results-contact-points-refused">
          <p>{t('runResults.contactPoints.refusedForms')}</p>
          <ul className="mt-0.5 space-y-0.5">
            {report.refusedForms.map(({ objectApiName, field, otherForm, withoutField }) => (
              <li
                key={`${objectApiName}.${field}`}
                data-testid="forge-results-contact-points-refused-row"
              >
                <span className="font-mono text-text-primary">{`${objectApiName}.${field}`}</span>
                {` — ${t('runResults.contactPoints.refusedOtherForm', { count: otherForm })}, ${t(
                  'runResults.contactPoints.refusedWithoutField',
                  { count: withoutField },
                )}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
