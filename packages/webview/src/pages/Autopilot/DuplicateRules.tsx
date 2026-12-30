import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotPlanDuplicateRules } from '@sandforge/shared';
import { withColon } from '../../i18n/typography';

/** DuplicateRules component props. */
export interface DuplicateRulesProps {
  /** The rules, on the objects the plan writes or the run wrote. */
  rules: AutopilotPlanDuplicateRules;
  /** The target, as the user knows it. */
  target: string;
  /** Said of the run's result: what it wrote, not what the plan would. */
  ofRun?: boolean;
  testId: string;
}

/**
 * The target's active duplicate rules on what a plan writes, or a run wrote:
 * their names per object, what each kind does, and the duplicate record sets
 * that stay, empty, once the records are deleted by hand. Nothing when no
 * rule watches those objects.
 */
export const DuplicateRules: React.FC<DuplicateRulesProps> = ({
  rules,
  target,
  ofRun = false,
  testId,
}) => {
  const { t } = useTranslation();
  if (rules.unread === undefined && rules.objects.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid={testId}>
      <span className="font-medium text-text-primary">
        {t(ofRun ? 'autopilot.duplicates.titleRun' : 'autopilot.duplicates.title', { target })}
      </span>
      {rules.unread !== undefined ? (
        <p className="text-status-warning">
          {t('autopilot.duplicates.unread', { target, reason: rules.unread })}
        </p>
      ) : (
        <>
          <ul className="list-disc pl-4 text-text-primary">
            {rules.objects.map(({ objectApiName, rules: names }) => (
              <li key={objectApiName} className="wrap-break-word">
                {`${withColon(objectApiName)} ${names.join(', ')}`}
              </li>
            ))}
          </ul>
          <p className="text-text-secondary">{t('autopilot.duplicates.effect', { target })}</p>
        </>
      )}
    </div>
  );
};
