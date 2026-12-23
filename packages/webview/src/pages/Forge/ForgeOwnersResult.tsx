import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeOwnersReport } from '@sandforge/shared';

/** Props for {@link ForgeOwnersResult}. */
export interface ForgeOwnersResultProps {
  /** Whose the records the run wrote went in as. */
  report: ForgeOwnersReport;
  /** The run was a simulation: it wrote nothing, and says what a real run would do. */
  simulation?: boolean;
}

/**
 * Whose the records a run wrote went in as (`ForgeConfig.owners`): how many
 * kept their owner — the same user or queue the target holds, or the one a
 * mapping gives — and how many went to the user the run writes as, with why
 * when that was not the choice, and the owners mapped that no record had. A clone that gave every record that user
 * said nothing of it, and the sharing, assignment and reports tested on the
 * copy were one user's.
 */
export const ForgeOwnersResult: React.FC<ForgeOwnersResultProps> = ({
  report,
  simulation = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const reasons = (['notInTarget', 'inactive', 'queueMissing'] as const).filter(
    (reason) => report.reasons[reason] > 0,
  );
  const lookups = report.userLookups;
  const notMet = report.mappedNotMet ?? [];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-results-owners"
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t('runResults.owners.title')}
      </h3>
      <p className="mt-0.5" data-testid="forge-results-owners-summary">
        {t(simulation ? 'runResults.owners.keptSimulated' : 'runResults.owners.kept', {
          count: report.kept,
        })}
        {report.byUsername > 0 &&
          ` ${t('runResults.owners.byUsername', { count: report.byUsername })}`}
        {/* Each sentence its own text: a language orders its words as it does. */}
        {` ${t(
          simulation
            ? 'runResults.owners.toRunningUserSimulated'
            : 'runResults.owners.toRunningUser',
          { count: report.toRunningUser },
        )}`}
      </p>
      {reasons.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {reasons.map((reason) => (
            <li key={reason} data-testid={`forge-results-owners-${reason}`}>
              {t(`runResults.owners.reasons.${reason}`, { count: report.reasons[reason] })}
            </li>
          ))}
        </ul>
      )}
      {lookups !== undefined && lookups.kept + lookups.leftEmpty > 0 && (
        <p className="mt-1" data-testid="forge-results-owners-lookups">
          {t('runResults.owners.userLookups', { kept: lookups.kept, leftEmpty: lookups.leftEmpty })}
        </p>
      )}
      {notMet.length > 0 && (
        <p className="mt-1" data-testid="forge-results-owners-not-met">
          {t('runResults.owners.mappedNotMet', {
            count: notMet.length,
            ids: `${notMet.slice(0, 5).join(', ')}${notMet.length > 5 ? '…' : ''}`,
          })}
        </p>
      )}
      <p className="mt-1" data-testid="forge-results-owners-choice">
        {t(
          report.choice === 'same' ? 'runResults.owners.choiceSame' : 'runResults.owners.choiceMe',
        )}
      </p>
    </section>
  );
};
